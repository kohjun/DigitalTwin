/**
 * 둘러보기 입력 형식과 공통 상수. 좌표 규칙: venue (x, y, 높이) → Three.js (x, 높이, -y).
 * 방위(heading)는 venue +x에서 반시계 라디안이고, Three.js 카메라 yaw = heading - π/2입니다.
 */

import type { components } from "@edt/api-types";
import type { BuildingTour, LayoutDoc } from "@/lib/api";
import type { PropCatalogIndex } from "@/lib/propCatalog";

export type WalkthroughDoc = components["schemas"]["WalkthroughDoc"];
export type Mode = "fp" | "tp" | "dollhouse";
export type DollView = "orbit" | "top";
export type Vec3 = [number, number, number];

/** 정적 메시는 레이어 1에 둡니다(가구 접촉 그림자는 레이어 0인 가구만 찍음). 카메라는 0·1을 모두 봅니다. */
export const STATIC_LAYER = 1;
export const EYE_HEIGHT_M = 1.65;
export const AVATAR_HEIGHT_M = 1.75;

export interface LightmapEntry {
  file: string;
  size_px: number;
  scale: number;
  three: { channel: number; flipY: boolean; colorSpace: string; lightMapIntensity: number };
}

/** 고화질 번들의 lightmap_manifest.json(Blender export_glb.py가 씀). */
export interface LightmapManifest {
  glb: { static: string; props: string };
  collision: string;
  lightmaps: Record<string, LightmapEntry>;
  meshes: Record<string, string>;
  unbaked: string[];
  hide_in_dollhouse: string[];
  three: { toneMapping: string; toneMappingExposure: number };
}

export type EmitterKind = "spot" | "globe" | "edison" | "chandelier" | "led_blue" | "panel" | "fill" | "led_strip" | "screen";

export interface Emitter {
  name: string;
  kind: EmitterKind;
  pos: Vec3;
  size: [number, number];
  color: string;
  power_w: number | null;
}

export interface PropLight {
  space_id: string;
  pos: Vec3;
  power_w: number;
  color: string;
}

export interface Viewpoint {
  id: string;
  label: string;
  pos: Vec3;
  target: Vec3;
  lens_mm: number;
}

/** 고화질 번들의 viewer_config.json(p3_viewer_config.py가 씀). 없어도 동작합니다. */
export interface ViewerConfig {
  viewpoints: Viewpoint[];
  env_emitters: Emitter[];
  prop_lights: PropLight[];
}

/**
 * 둘러보기 한 번에 필요한 모든 입력.
 * - manifest가 있으면 고화질(라이트맵) 방식, 없으면 화이트박스(도메인 mesh.py GLB, 기존 조명) 방식입니다.
 * - layout이 있으면 "현재 배치 그대로" 진입: 번들의 기본 가구는 숨긴 채 시작하고 HUD 토글로만 켭니다.
 */
export interface WalkSource {
  building?: BuildingTour;
  initialFloor?: string;
  pinnedCatalog?: PropCatalogIndex;
  floorCatalogs?: Map<string, PropCatalogIndex>;
  glb: { static: string; props?: string | null };
  /** 라이트맵 파일 기준 URL(끝에 /). manifest.lightmaps[*].file을 여기에 붙입니다. */
  assetBase?: string;
  manifest?: LightmapManifest | null;
  config?: ViewerConfig | null;
  walk: WalkthroughDoc;
  layout?: LayoutDoc | null;
  /** HUD 제목 */
  title?: string;
}

export function buildingSource(tour: BuildingTour, glb: string, title: string, floorId?: string | null): WalkSource {
  const floor = floorId ? tour.floors.find(f => f.id === floorId) : tour.floors[0];
  if (!floor) throw new Error("선택한 층에 연결된 보행 통로가 없습니다.");
  return { title, building: tour, initialFloor: floor.id, walk: floor.walk, layout: floor.layout, glb: { static: glb } };
}

/** venue (x, y, 높이) → Three.js [x, 높이, -y] */
export function toThree(x: number, y: number, h = 0): Vec3 {
  return [x, h, -y];
}

export function headingToYaw(heading: number): number {
  return heading - Math.PI / 2;
}

export function boundsCenter(walk: WalkthroughDoc): { center: [number, number]; size: [number, number] } {
  const [x0, y0] = walk.bounds.min;
  const [x1, y1] = walk.bounds.max;
  return { center: [(x0 + x1) / 2, (y0 + y1) / 2], size: [x1 - x0, y1 - y0] };
}
