/**
 * 고화질 정적 번들(`apps/web/public/walkthrough/<slug>/`, gitignore)을 WalkSource로 읽습니다.
 * 번들은 스파이크 `spikes/indoor_lookdev/output/web`과 같은 구성입니다:
 * room_static.glb, room_props.glb, lightmap_*.webp, lightmap_manifest.json, viewer_config.json, collision.json.
 *
 * 1단계(정적 번들)에서는 collision.json + viewer_config.json으로 WalkthroughDoc을 만듭니다. 4-5에서 bundle.json의
 * 지오메트리 해시를 API `walkthrough.geometry_sha256`과 비교해 맞을 때만 API 충돌 경계와 함께 씁니다.
 */

import type { CollisionDoc } from "./collision";
import type { LightmapManifest, ViewerConfig, WalkSource, WalkthroughDoc } from "./types";

export const BUNDLE_ROOT = "/walkthrough/";
const SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;

interface BundleCollision extends CollisionDoc {
  area_m2?: number;
  walkable_area_m2?: number;
}

interface BundleViewerConfig extends ViewerConfig {
  bounds?: { min: [number, number]; max: [number, number] };
  spawn?: { label: string; pos: [number, number]; heading_deg: number };
}

export function isBundleSlug(value: string | null | undefined): value is string {
  return !!value && SLUG.test(value);
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

function boundsOf(collision: BundleCollision): { min: [number, number]; max: [number, number] } {
  const points = collision.polygons.flatMap((p) => p.outer);
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return { min: [Math.min(...xs), Math.min(...ys)], max: [Math.max(...xs), Math.max(...ys)] };
}

/**
 * whitebox: true면 같은 번들의 whitebox.glb(도메인 mesh.py 출력, 있으면)를 라이트맵 없이 엽니다. 화이트박스 폴백
 * 확인용이며 충돌 경계·시점은 번들 것을 그대로 씁니다(같은 venue 지오메트리에서 만든 것이어야 합니다).
 */
export async function loadBundleSource(slug: string, options: { whitebox?: boolean } = {}): Promise<WalkSource> {
  if (!isBundleSlug(slug)) throw new Error(`번들 이름이 올바르지 않습니다: ${slug}`);
  const base = `${BUNDLE_ROOT}${slug}/`;
  const manifest = await getJson<LightmapManifest>(`${base}lightmap_manifest.json`);
  const [collision, config] = await Promise.all([
    getJson<BundleCollision>(`${base}${manifest.collision}`),
    getJson<BundleViewerConfig>(`${base}viewer_config.json`).catch(() => null),
  ]);
  const polygons = collision.polygons.map((p) => ({ outer: p.outer, holes: p.holes ?? [] }));
  const walk: WalkthroughDoc = {
    schema_version: "1.0",
    polygons,
    segment_count: collision.segment_count ?? polygons.reduce((n, p) => n + p.outer.length + p.holes.reduce((m, h) => m + h.length, 0), 0),
    area_m2: collision.area_m2 ?? 0,
    walkable_area_m2: collision.walkable_area_m2 ?? 0,
    spawn: config?.spawn ? { pos: config.spawn.pos, heading_deg: config.spawn.heading_deg, space_id: "", via: [], label: config.spawn.label, mean_view_m: 0 } : null,
    bounds: config?.bounds ?? boundsOf(collision),
    geometry_sha256: "",
  };
  if (options.whitebox) {
    return { glb: { static: `${base}whitebox.glb`, props: null }, assetBase: base, manifest: null, config, walk, title: `정적 번들 ${slug} · 화이트박스` };
  }
  return {
    glb: { static: `${base}${manifest.glb.static}`, props: manifest.glb.props ? `${base}${manifest.glb.props}` : null },
    assetBase: base,
    manifest,
    config,
    walk,
    title: `정적 번들 ${slug}`,
  };
}

/** public/walkthrough/index.json(있으면)의 번들 목록. 4-5에서 만듭니다. */
export async function listBundles(): Promise<string[]> {
  try {
    const index = await getJson<{ bundles?: { slug: string }[] }>(`${BUNDLE_ROOT}index.json`);
    return (index.bundles ?? []).map((b) => b.slug).filter(isBundleSlug);
  } catch {
    return [];
  }
}
