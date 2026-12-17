import { isDefault, parseLook } from "../look";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import { after } from "next/server";
import { createWorld } from "@/components/walkthrough/collision";
import { catalog } from "../catalog";
import { photoViews as photos, renderViews as views } from "../renderState";
import { changes, readFurniture, restore, validateLayout } from "../studioLayout";

// The development workstation owns the Blender source and all client renders.
// Never ask the production file tracer to copy that tree into a deployment.
const root = resolve(/* turbopackIgnore: true */ process.cwd(), "../..");
const studio = join(root, "var/joinus-studio");
const gallery = join(studio, "gallery-v2");
const jobs = join(studio, "jobs");
const lock = join(jobs, "active");
// Budget five minutes per still and eight per 6K panorama, including scene setup.
const timeout = (photos.length * 5 + (views.length - photos.length) * 8) * 60_000;
const jobId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const headers = { "Cache-Control": "private, no-store", "Cross-Origin-Resource-Policy": "same-origin" };

function local(request: Request) {
  const host = request.headers.get("host") ?? "";
  const origin = request.headers.get("origin");
  return process.env.NODE_ENV === "development" && /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) &&
    request.headers.get("sec-fetch-site") === "same-origin" &&
    (request.method !== "POST" || origin === `http://${host}` || origin === `https://${host}`);
}

function failure(error: string, status: number, job = "") {
  return Response.json({ job, status: "error", views: [], error }, { status, headers });
}

function missing(error: unknown) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  return null;
}

async function available(folder: string, requested: string[]) {
  if (!(await lstat(folder).catch(missing))?.isDirectory()) return [];
  const files = await Promise.all(requested.map(view => lstat(join(folder, view + ".jpg")).catch(missing)));
  return requested.filter((_, i) => files[i]?.isFile() && files[i].size >= 1024);
}

async function active() {
  const info = await stat(lock).catch(missing);
  if (!info || Date.now() - info.mtimeMs > timeout + 60_000) return null;
  return readFile(lock, "utf8").catch(missing);
}

export async function GET(request: Request) {
  if (process.env.NODE_ENV !== "development") return new Response(null, { status: 404 });
  if (!local(request)) return new Response(null, { status: 404 });
  const params = new URL(request.url).searchParams;
  const job = params.get("job") ?? "base";
  const view = params.get("view");
  if ((job !== "base" && !jobId.test(job)) || (view !== null && !views.includes(view))) {
    return failure("올바른 렌더링 결과를 선택해 주세요.", 400);
  }
  // A single image request needs only that file and the two gallery-selection markers.
  const requested = view ? [view] : views;
  const baseFiles = job === "base"
    ? await available(gallery, view ? [...new Set([...photos, view])] : views)
    : [];
  const folder = job === "base"
    ? (photos.every(name=>baseFiles.includes(name)) ? gallery : studio)
    : join(jobs, job);
  const running = job !== "base" && await active() === job;
  // Blender publishes each completed JPEG atomically, before finishing the next one.
  if (!running && job !== "base" && !(await lstat(join(folder, "done")).catch(missing))?.isFile()) {
    if (view) return new Response(null, { status: 404 });
    return failure("렌더링이 중단되었거나 보관 기간이 지났어요. 다시 만들어 주세요.", 200, job);
  }
  const ready = folder === gallery ? baseFiles : await available(folder, requested);
  if (view) {
    if (!ready.includes(view)) return new Response(null, { status: 404 });
    const bytes = await readFile(join(folder, view + ".jpg"));
    return new Response(new Uint8Array(bytes), { headers: { ...headers, "Content-Type": "image/jpeg" } });
  }
  if (running) return Response.json({job,status:"running",views:ready,total:views.length},{headers});
  if (!ready.length) return failure("이 기기에 준비된 렌더 이미지가 없어요.", 200, job);
  // Completed jobs keep their original photo and panorama counts across tour upgrades.
  return Response.json({ job, status: "ready", views: ready, total: ready.length }, { headers });
}

async function parseLayout(data: unknown) {
  if (!data || typeof data !== "object" || !("version" in data) || data.version !== 1 ||
      !("items" in data) || !Array.isArray(data.items)) return null;
  // Rebuild dimensions and model IDs from the same trusted sources as the editor.
  const dir = join(root, "apps/web/public/walkthrough/joinus");
  const [file, floor] = await Promise.all([
    readFile(join(dir, "room_props.glb")), readFile(join(dir, "collision.json"), "utf8"),
  ]);
  const original = readFurniture(JSON.parse(file.toString("utf8", 20, 20 + file.readUInt32LE(12))));
  let restored;
  try { restored = restore(original, data.items); } catch { return null; }
  if (validateLayout(restored, original, createWorld(JSON.parse(floor))).invalid.size) return null;
  const models = new Set(restored.map(item => item.catalogId).filter(Boolean));
  for (const id of models) {
    const entry = catalog.find(item => item.id === id);
    if (!entry || !/^[a-zA-Z0-9_-]+\.glb$/.test(entry.glb)) return null;
    const source = join(root, "apps/web/public/assets/props", entry.glb);
    if (!(await stat(source).catch(missing))?.isFile()) {
      return failure(entry.label + " 모델을 찾지 못했어요. 카탈로그 파일을 확인해 주세요.", 503);
    }
  }
  const items = changes(restored, original);
  if ("look" in data) {
    try {
      const look = parseLook(data.look,restored);
      if (!isDefault(look)) return {version:1,items,look};
    } catch { return null; }
  }
  return items.length ? { version: 1, items } : null;
}

// Keep two earlier previews. Only remove known files in server-created job directories.
async function prune() {
  const entries = (await readdir(jobs, { withFileTypes: true })).filter(e => e.isDirectory() && jobId.test(e.name));
  const previous = await Promise.all(entries.map(async e => ({
    folder: join(jobs, e.name), time: (await stat(join(jobs, e.name))).mtimeMs,
  })));
  for (const { folder } of previous.sort((a, b) => b.time - a.time).slice(2)) {
    for (const name of [...views.flatMap(view=>[view+".jpg",view+".pending.jpg"]), "layout.json", "done"]) {
      await unlink(join(/* turbopackIgnore: true */ folder, name)).catch(missing);
    }
    // Preserve unrelated files without blocking future jobs.
    if (!(await readdir(folder)).length) await rmdir(folder);
  }
}

export async function POST(request: Request) {
  if (process.env.NODE_ENV !== "development") return new Response(null, { status: 404 });
  if (!local(request)) return new Response(null, { status: 404 });
  const length = Number(request.headers.get("content-length"));
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json" || !(length > 0 && length <= 32_768)) {
    return failure("배치 데이터의 형식이나 크기를 확인해 주세요.", 400);
  }
  const layout = await parseLayout(await request.json().catch(() => null));
  if (layout instanceof Response) return layout;
  if (!layout) return failure("가구 종류와 배치, 겹치는 위치를 확인해 주세요.", 400);
  const binary = process.env.EDT_BLENDER_PATH || "C:/tools/blender-4.3.2/blender.exe";
  if (!isAbsolute(binary) || !(await stat(binary).catch(missing))?.isFile()) {
    return failure("Blender 실행 파일을 찾지 못했어요. EDT_BLENDER_PATH를 확인해 주세요.", 503);
  }
  const job = randomUUID();
  const folder = join(jobs, job);
  await mkdir(jobs, { recursive: true });
  const slot = await stat(lock).catch(missing);
  if (slot && Date.now() - slot.mtimeMs > timeout + 60_000) await unlink(lock).catch(missing);
  try {
    await writeFile(lock, job, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return failure("다른 배치를 렌더링하고 있어요. 완료 후 다시 시도해 주세요.", 409);
  }
  after(async () => {
    try {
      await prune();
      await mkdir(folder);
      const input = join(folder, "layout.json");
      await writeFile(input, JSON.stringify(layout), { flag: "wx" });
      await promisify(execFile)(binary, [
        "--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1",
        "--python", join(root, "tools/render_joinus.py"), "--", "--layout", input, "--output", folder,
        "--width", "3200", "--samples", "144", "--format", "all", "--pano-width", "6144",
      ], { cwd: root, windowsHide: true, timeout, maxBuffer: 8 * 1024 * 1024,
        env: { ...process.env, PYTHONUTF8: "1" } });
      const ready = await available(folder, views);
      const missingViews = views.filter(view => !ready.includes(view));
      if (missingViews.length) throw new Error("Missing Joinus images: " + missingViews.join(", "));
      await writeFile(join(folder, "done"), job, { flag: "wx" });
    } catch (error) {
      console.error("Joinus render failed", job, error);
    } finally {
      if (await readFile(lock, "utf8").catch(missing) === job) await unlink(lock);
    }
  });
  return Response.json({ job, status: "running", views: [], total: views.length }, { status: 202, headers });
}
