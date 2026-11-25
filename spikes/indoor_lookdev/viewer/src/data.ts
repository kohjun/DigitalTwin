/** output/web 산출물 형식과 불러오기. 좌표 규칙: venue (x, y, 높이) → Three.js (x, 높이, -y). */

import type { CollisionDoc } from './collision.ts'

export interface LightmapEntry {
  file: string
  size_px: number
  scale: number
  three: { channel: number; flipY: boolean; colorSpace: string; lightMapIntensity: number }
  uv_usage?: number
  texel_cm?: number
}

export interface Manifest {
  glb: { static: string; props: string }
  collision: string
  lightmaps: Record<string, LightmapEntry>
  meshes: Record<string, string>
  unbaked: string[]
  hide_in_dollhouse: string[]
  three: { toneMapping: string; toneMappingExposure: number }
}

export type EmitterKind = 'spot' | 'globe' | 'edison' | 'chandelier' | 'led_blue' | 'panel' | 'fill' | 'led_strip' | 'screen'

export interface Emitter {
  name: string
  kind: EmitterKind
  pos: [number, number, number]
  size: [number, number]
  color: string
  power_w: number | null
}

export interface PropLight {
  space_id: string
  pos: [number, number, number]
  power_w: number
  color: string
}

export interface Viewpoint {
  id: string
  label: string
  pos: [number, number, number]
  target: [number, number, number]
  lens_mm: number
}

export interface ViewerConfig {
  bounds: { min: [number, number]; max: [number, number] }
  dollhouse: { center: [number, number]; size: [number, number] }
  spawn: { label: string; pos: [number, number]; heading_deg: number }
  viewpoints: Viewpoint[]
  env_emitters: Emitter[]
  prop_lights: PropLight[]
}

export interface SiteData {
  base: string
  manifest: Manifest
  config: ViewerConfig
  collision: CollisionDoc
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
  return (await res.json()) as T
}

export async function loadSiteData(base = import.meta.env.BASE_URL): Promise<SiteData> {
  const [manifest, config] = await Promise.all([getJson<Manifest>(`${base}lightmap_manifest.json`), getJson<ViewerConfig>(`${base}viewer_config.json`)])
  const collision = await getJson<CollisionDoc>(`${base}${manifest.collision}`)
  return { base, manifest, config, collision }
}

/** venue (x, y, 높이) → Three.js [x, 높이, -y] */
export function toThree(x: number, y: number, h = 0): [number, number, number] {
  return [x, h, -y]
}

/** venue 방위(+x에서 반시계, 라디안)를 Three.js 카메라 yaw(rotation.y)로. 카메라는 기본적으로 -Z(= venue +y)를 봅니다. */
export function headingToYaw(heading: number): number {
  return heading - Math.PI / 2
}
