import type { LayoutObject, Point } from "@/lib/api";
import { newId } from "@/lib/plan-geometry";

export type CatalogItem = {
  type: string;
  label: string;
  size: Point;
  height: number;
  blocks: boolean;
  group: "entry" | "program" | "amenity" | "equipment";
};

export const CATALOG_GROUPS: { id: CatalogItem["group"]; label: string }[] = [
  { id: "entry", label: "접수·입장" },
  { id: "program", label: "부스·프로그램" },
  { id: "amenity", label: "편의·운영" },
  { id: "equipment", label: "안내·장비" },
];

export const CATALOG: CatalogItem[] = [
  { type: "reception", label: "접수대", size: [2.4, 0.7], height: 1.0, blocks: true, group: "entry" },
  { type: "gate", label: "입장 게이트", size: [1.2, 0.4], height: 1.1, blocks: true, group: "entry" },
  { type: "queue_area", label: "대기 구역", size: [4, 1.5], height: 0.02, blocks: false, group: "entry" },
  { type: "booth", label: "부스", size: [3, 2], height: 2.4, blocks: true, group: "program" },
  { type: "stage", label: "무대", size: [6, 3], height: 0.6, blocks: true, group: "program" },
  { type: "photo_zone", label: "포토존", size: [2.5, 2.5], height: 2.2, blocks: true, group: "program" },
  { type: "food", label: "음식 배부대", size: [3, 1], height: 1.1, blocks: true, group: "program" },
  { type: "rest_area", label: "휴게 공간", size: [4, 3], height: 0.02, blocks: false, group: "amenity" },
  { type: "table", label: "테이블", size: [1.8, 0.75], height: 0.75, blocks: true, group: "amenity" },
  { type: "chair_row", label: "의자 열", size: [3, 0.5], height: 0.9, blocks: true, group: "amenity" },
  { type: "hq", label: "운영본부", size: [3, 2], height: 1.1, blocks: true, group: "amenity" },
  { type: "screen", label: "스크린", size: [3, 0.3], height: 2.5, blocks: true, group: "equipment" },
  { type: "signage", label: "안내판", size: [0.6, 0.1], height: 1.8, blocks: true, group: "equipment" },
];

/** 참가자가 찾아가는 시설 유형입니다. 나머지는 장애물로만 동작합니다. */
export const DESTINATION_TYPES = new Set(["booth", "stage", "food", "photo_zone", "reception", "rest_area"]);

export const labelOf = (type: string) => CATALOG.find((item) => item.type === type)?.label ?? type;

export function makeObject(item: CatalogItem, center: Point, sameTypeCount: number): LayoutObject {
  return {
    id: newId(item.type),
    type: item.type,
    label: `${item.label} ${sameTypeCount + 1}`,
    footprint: { shape: "rect", center, size: item.size, rotation_deg: 0 },
    height_m: item.height,
    blocks_walking: item.blocks,
    tags: [],
  };
}
