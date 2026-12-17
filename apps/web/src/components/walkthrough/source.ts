/**
 * 고화질 정적 번들(`apps/web/public/walkthrough/<slug>/`, gitignore)을 WalkSource로 읽습니다.
 * 번들은 스파이크 `spikes/indoor_lookdev/output/web`과 같은 구성입니다:
 * room_static.glb, room_props.glb, lightmap_*.webp, lightmap_manifest.json, viewer_config.json, collision.json.
 *
 * - `/walkthrough?bundle=<slug>`: 개발용 정적 번들 단독 열기(collision.json + viewer_config.json)
 * - `resolveVenueBundle(versionId, geometrySha256)`: 본체 API 둘러보기(4-5)에서 `index.json`의
 *   `venue_version_id → slug`를 찾고, `bundle.json`의 `geometry_digest`가 API `walkthrough.geometry_sha256`과
 *   정확히 일치할 때만 고화질 번들을 얹습니다(다르면 경고 후 화이트박스 폴백).
 */

import type { CollisionDoc } from "./collision";
import type { LightmapManifest, ViewerConfig, WalkSource, WalkthroughDoc } from "./types";

export const BUNDLE_ROOT = "/walkthrough/";
const SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;

interface BundleCollision extends CollisionDoc {
  area_m2?: number;
  walkable_area_m2?: number;
  walk_levels?: WalkthroughDoc["walk_levels"];
  closed_doors?: WalkthroughDoc["closed_doors"];
}

interface BundleViewerConfig extends ViewerConfig {
  bounds?: { min: [number, number]; max: [number, number] };
  spawn?: { label: string; pos: [number, number]; heading_deg: number };
}

interface BundleIndexEntry {
  slug: string;
  venue_version_id?: string | null;
  title?: string | null;
  thumb?: string | null;
  hero?: string | null;
}

export interface BundleSummary {
  slug: string;
  venueVersionId: string | null;
  title: string | null;
  thumbUrl: string | null;
  heroUrl: string | null;
}

interface BundleMeta {
  slug?: string;
  venue_version_id?: string | null;
  geometry_digest?: string;
  title?: string | null;
}

export interface ResolvedVenueBundle {
  slug: string;
  title: string | null;
  glb: { static: string; props: string | null };
  assetBase: string;
  manifest: LightmapManifest;
  config: ViewerConfig | null;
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
  const [collision, config, summaries] = await Promise.all([
    getJson<BundleCollision>(`${base}${manifest.collision}`),
    getJson<BundleViewerConfig>(`${base}viewer_config.json`).catch(() => null),
    listBundleSummaries(),
  ]);
  const title = summaries.find(entry => entry.slug === slug)?.title ?? slug;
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
    walk_levels: collision.walk_levels ?? [],
    closed_doors: collision.closed_doors ?? [],
    object_bases_m: {},
  };
  if (options.whitebox) {
    return { glb: { static: `${base}whitebox.glb`, props: null }, assetBase: base, manifest: null, config, walk, title };
  }
  return {
    glb: { static: `${base}${manifest.glb.static}`, props: manifest.glb.props ? `${base}${manifest.glb.props}` : null },
    assetBase: base,
    manifest,
    config,
    walk,
    title,
  };
}

/**
 * 4-5 고화질 정적 번들 조회: `index.json`에서 `venue_version_id`에 연결된 번들을 찾고,
 * `bundle.json`의 `geometry_digest`가 API `walkthrough.geometry_sha256`과 같을 때만 반환합니다.
 * 번들이 없거나 해시가 다르면 null을 돌려주어 화이트박스로 안전하게 내려갑니다.
 */
export async function resolveVenueBundle(versionId: string | undefined, digest: string | (() => Promise<string>)): Promise<ResolvedVenueBundle | null> {
  if (process.env.NODE_ENV === "production" || !versionId || !digest) return null;
  try {
    const index = await getJson<{ bundles?: BundleIndexEntry[] }>(`${BUNDLE_ROOT}index.json`);
    const entry = (index.bundles ?? []).find((b) => b.venue_version_id === versionId && isBundleSlug(b.slug));
    if (!entry) return null;
    const base = `${BUNDLE_ROOT}${entry.slug}/`;
    const [meta, geometrySha256] = await Promise.all([
      getJson<BundleMeta>(`${base}bundle.json`),
      typeof digest === "string" ? digest : digest(),
    ]);
    if (!meta.geometry_digest || meta.geometry_digest !== geometrySha256) {
      console.warn(
        `[walkthrough] 고화질 번들(${entry.slug})의 지오메트리 해시가 현재 공간 버전과 다릅니다` +
          `(bundle=${meta.geometry_digest?.slice(0, 12) ?? "none"}, api=${geometrySha256.slice(0, 12)}). 화이트박스로 표시합니다.`,
      );
      return null;
    }
    const [manifest, config] = await Promise.all([
      getJson<LightmapManifest>(`${base}lightmap_manifest.json`),
      getJson<BundleViewerConfig>(`${base}viewer_config.json`).catch(() => null),
    ]);
    return {
      slug: entry.slug,
      title: meta.title ?? entry.title ?? null,
      glb: {
        static: `${base}${manifest.glb.static}`,
        props: manifest.glb.props ? `${base}${manifest.glb.props}` : null,
      },
      assetBase: base,
      manifest,
      config,
    };
  } catch {
    return null;
  }
}

/** public/walkthrough/index.json(있으면)의 번들 목록. */
export async function listBundles(): Promise<string[]> {
  if (process.env.NODE_ENV === "production") return [];
  try {
    const index = await getJson<{ bundles?: BundleIndexEntry[] }>(`${BUNDLE_ROOT}index.json`);
    return (index.bundles ?? []).map((b) => b.slug).filter(isBundleSlug);
  } catch {
    return [];
  }
}

/** 슬러그 이름만으로 고화질 베이크 번들(room_static + lightmaps + viewer_config)을 직접 불러옵니다. */
export async function loadBundleBySlug(slug: string): Promise<ResolvedVenueBundle | null> {
  if (!isBundleSlug(slug)) return null;
  try {
    const base = `${BUNDLE_ROOT}${slug}/`;
    const [manifest, config, meta] = await Promise.all([
      getJson<LightmapManifest>(`${base}lightmap_manifest.json`),
      getJson<BundleViewerConfig>(`${base}viewer_config.json`).catch(() => null),
      getJson<BundleMeta>(`${base}bundle.json`).catch(() => null),
    ]);
    return {
      slug,
      title: meta?.title ?? slug,
      glb: {
        static: `${base}${manifest.glb.static}`,
        props: manifest.glb.props ? `${base}${manifest.glb.props}` : null,
      },
      assetBase: base,
      manifest,
      config,
    };
  } catch {
    return null;
  }
}

/** 공간 목록·행사 카드에서 고화질 3D 번들 여부와 썸네일 URL을 빠르게 조회합니다. */
export async function listBundleSummaries(): Promise<BundleSummary[]> {
  if (process.env.NODE_ENV === "production") return [];
  try {
    const index = await getJson<{ bundles?: BundleIndexEntry[] }>(`${BUNDLE_ROOT}index.json`);
    return (index.bundles ?? [])
      .filter((b) => isBundleSlug(b.slug))
      .map((b) => ({
        slug: b.slug,
        venueVersionId: b.venue_version_id ?? null,
        title: b.title ?? null,
        thumbUrl: b.thumb ? `${BUNDLE_ROOT}${b.slug}/${b.thumb}` : null,
        heroUrl: b.hero ? `${BUNDLE_ROOT}${b.slug}/${b.hero}` : null,
      }));
  } catch {
    return [];
  }
}
