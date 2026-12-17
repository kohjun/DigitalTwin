import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "groundplan-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q"], { cwd: root });
  const script = join(root, "apps/web/scripts/cleanup.mjs");
  mkdirSync(dirname(script), { recursive: true });
  copyFileSync(new URL("./cleanup.mjs", import.meta.url), script);
  function put(name, data = "x", old = false) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
    if (old) utimesSync(path, 100, 100);
    return path;
  }
  function run(...args) {
    return spawnSync(process.execPath, [script, ...args], {
      cwd: root, encoding: "utf8", env: { ...process.env, CI: "", EDT_SKIP_CLEANUP: "" },
    });
  }
  return { root, put, run };
}

test("dry run, active server protection, reset and idempotency", t => {
  const { put, run } = fixture(t);
  const cache = put("apps/web/.next/dev/cache/test");
  const lock = put("apps/web/.next/dev/lock");
  const other = put("apps/web/public/runs/keep");
  assert.match(run("--apply", "--reset-build").stdout, /Locked/);
  rmSync(lock);
  assert.match(run("--reset-build").stdout, /preview 1/);
  assert.ok(existsSync(cache));
  assert.equal(run("--apply", "--reset-build").status, 0);
  assert.ok(!existsSync(cache) && existsSync(other));
  assert.match(run("--apply").stdout, /removed 0/);
});

test("scheduled checks retain recent evidence, source inputs, finals and both required checkpoints", t => {
  const { put, run } = fixture(t);
  const qa = "var/groundplan-qa/";
  const gs = "var/gs11/";
  const keep = [put(qa + "original.png", "img", true), put(qa + "final.png", "img", true),
    put(qa + "input.png", "raw", true), put(qa + "sub/raw.png", "raw", true),
    put(gs + "trained/export_0500.ply"), put(gs + "trained/export_5000.ply", Buffer.alloc(1100000)),
    put(gs + "dataset/sparse/0/images.bin"), put(gs + "joinus.gscene", "GSC1" + "x".repeat(1100000)),
    put(gs + "review.gscene"), put(gs + "trained/export_4500.ply")];
  const old = put(gs + "trained/export_1000.ply", "old", true);
  const stale = put(qa + "old.png", "img", true);
  const names = Array.from({ length: 10 }, (_, i) => "shot" + i);
  for (const n of names) keep.push(put(qa + n + ".png"));
  put(qa + "run.txt", "read('input.png');" + [...names,"original","final","old"].map(n =>
    "page.screenshot({path:dir+'" + n + ".png'});").join("\n"));
  assert.equal(run("--auto", "dev").status, 0);
  assert.ok(!existsSync(stale) && !existsSync(old));
  assert.ok(keep.every(p => existsSync(p)));
});

test("directory junctions cannot redirect cleanup", t => {
  const { root, put, run } = fixture(t);
  const keep = put("outside/cache/keep");
  mkdirSync(join(root, "apps/web/.next"));
  symlinkSync(join(root, "outside"), join(root, "apps/web/.next/dev"), "junction");
  assert.equal(run("--apply").status, 1);
  assert.ok(existsSync(keep));
});
