// Local housekeeping only. Never accept a target path from the command line.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = realpathSync(fileURLToPath(new URL("../../../", import.meta.url)));
const next = "apps/web/.next";
const qa = "var/groundplan-qa";
const gs = "var/gs11";
const day = 86400000;
const mb = n => (n / 1e6).toFixed(1) + " MB";

function inspect(relative) {
  let path = root;
  let stat;
  for (const name of relative.split("/")) {
    if (!name || name === "." || name === ".." || name.includes(sep)) throw Error(relative);
    path = join(path, name);
    stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return;
    if (stat.isSymbolicLink()) throw Error("Link skipped: " + relative);
  }
  if (realpathSync(path) !== path || !path.startsWith(root + sep)) throw Error("Unsafe path: " + path);
  return { path, stat };
}

function treeSize(path) {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) throw Error("Link in cache: " + path);
  if (stat.isFile()) return stat.size;
  if (!stat.isDirectory()) throw Error("Unexpected cache entry: " + path);
  return readdirSync(path).reduce((sum, name) => sum + treeSize(join(path, name)), 0);
}

function run(args) {
  const auto = args[0] === "--auto";
  const apply = auto || args.includes("--apply");
  if (auto ? args.length !== 2 || !["dev", "build"].includes(args[1])
    : args.some(x => !["--apply", "--now", "--reset-build"].includes(x))) {
    throw Error("Usage: cleanup.mjs [--apply] [--now] [--reset-build] | --auto dev|build");
  }
  if (auto && (process.env.CI || process.env.EDT_SKIP_CLEANUP === "1" || !existsSync(join(root, ".git")))) return;
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  if (realpathSync(git("rev-parse", "--show-toplevel").trim()) !== root) throw Error("Unexpected project root");
  const tracked = git("ls-files", "-z", "--", next, gs, qa).split("\0").filter(Boolean);
  const cutoff = args.includes("--now") ? Infinity : Date.now() - 14 * day;
  const plan = [];
  function add(relative, size) {
    if (tracked.some(p => p === relative || p.startsWith(relative + "/"))) throw Error("Tracked: " + relative);
    plan.push({ relative, size });
  }
  function cache(relative, lock, reset = false) {
    const folder = inspect(relative);
    if (!folder) return;
    if (existsSync(join(root, lock)) || (reset && existsSync(join(root, next, "dev/lock")))) {
      if (!auto) console.log("Locked, skipped:", relative);
      return;
    }
    const size = treeSize(folder.path);
    if (!auto || size > 512 * 1024 ** 2) add(relative, size);
  }
  if (args.includes("--reset-build")) cache(next, next + "/lock", true);
  else {
    if (!auto || args[1] === "dev") cache(next + "/dev/cache", next + "/dev/lock");
    if (!auto || args[1] === "build") cache(next + "/cache", next + "/lock");
  }

  const file = p => {
    const entry = inspect(p);
    return entry?.stat.isFile() && entry.stat.size > 0 ? entry : undefined;
  };
  function oldFile(p) {
    const f = file(p);
    if (f && f.stat.mtimeMs < cutoff) add(p, f.stat.size);
  }

  // Only the verified archive for the installed Brush release is disposable.
  const zip = gs + "/brush/brush-app-x86_64-pc-windows-msvc.zip";
  const archive = file(zip);
  const exe = file(gs + "/brush/brush_app.exe");
  const sha = f => createHash("sha256").update(readFileSync(f.path)).digest("hex");
  if (archive && exe && archive.stat.mtimeMs < cutoff &&
      sha(archive) === "b68e3e9cf052d51bf3ee30776fa5a364de7f2ba13b58443128ff797bb7bcfcd6" &&
      sha(exe) === "37e46cbf808b9983dd15a5f9a25328dbe43e7e06d53c4f59fbeaeb10e3a5b34a") {
    add(zip, archive.stat.size);
  }

  // Scope these names to the completed Joinus run. Preserve both required checkpoints.
  const scene = file(gs + "/joinus.gscene");
  const last = file(gs + "/trained/export_5000.ply");
  const first = file(gs + "/trained/export_0500.ply");
  if (scene && last && first && scene.stat.size > 1e6 && last.stat.size > 1e6 &&
      readFileSync(scene.path).subarray(0, 4).toString() === "GSC1" &&
      inspect(gs + "/dataset/sparse/0")?.stat.isDirectory()) {
    for (let step = 1000; step < 5000; step += 500) {
      const p = gs + "/trained/export_" + step + ".ply";
      if ((file(p)?.stat.mtimeMs ?? Infinity) <= last.stat.mtimeMs) oldFile(p);
    }
    for (const name of ["mid", "review", "final", "lod0500", "lod1000"]) {
      const p = gs + "/" + name + ".gscene";
      if ((file(p)?.stat.mtimeMs ?? Infinity) <= scene.stat.mtimeMs) oldFile(p);
    }
  }

  // Only screenshots explicitly named by a local Playwright script. Keep finals and recent evidence.
  const dir = inspect(qa);
  if (dir) {
    const names = readdirSync(dir.path);
    const scripts = names.filter(n => n.endsWith(".txt")).map(n => file(qa + "/" + n))
      .filter(f => f && f.stat.size < 512000).map(f => readFileSync(f.path, "utf8"))
      .filter(s => s.includes(".screenshot(")).join("\n");
    const outputs = new Set();
    for (const m of scripts.matchAll(/\.screenshot\(\s*\{[^}]*?\bpath\s*:[^,}]*?["'](?:[^"'\n]*\/)?([\w-]+\.png)["']/g)) {
      outputs.add(m[1]);
    }
    for (const m of scripts.matchAll(/\bsnap\(\s*["']([\w-]+)["']\s*\)/g)) outputs.add(m[1] + ".png");
    const shots = names.filter(n => outputs.has(n) && !/final|reference|original|source/i.test(n))
      .map(n => qa + "/" + n).map(p => ({ p, time: file(p)?.stat.mtimeMs ?? 0 }))
      .sort((a, b) => b.time - a.time);
    for (const { p } of shots.slice(10)) oldFile(p);
  }

  let bytes = 0;
  for (const { relative, size } of plan) {
    if (!auto) console.log(apply ? "Remove" : "Preview", relative, size);
    if (apply) {
      const target = inspect(relative);
      const directory = relative === next || relative === next + "/dev/cache" || relative === next + "/cache";
      if (!target || target.stat.isDirectory() !== directory ||
          (directory ? treeSize(target.path) : target.stat.size) !== size) {
        throw Error("Changed since scan: " + relative);
      }
      if (directory && (existsSync(join(root, next, "lock")) ||
          (relative !== next + "/cache" && existsSync(join(root, next, "dev/lock"))))) {
        throw Error("Next.js started during cleanup");
      }
      rmSync(target.path, { recursive: directory });
    }
    bytes += size;
  }
  if (!auto || bytes) console.log("Cleanup", apply ? "removed" : "preview", plan.length, mb(bytes));
}

const args = process.argv.slice(2);
try { run(args); }
catch (error) {
  console.error("Cleanup stopped:", error.message);
  if (args[0] !== "--auto") process.exitCode = 1;
}
