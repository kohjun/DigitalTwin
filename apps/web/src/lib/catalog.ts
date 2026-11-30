import type { AssetOut, LayoutObject, Point } from "@/lib/api";
import { newId } from "@/lib/plan-geometry";

export type CatalogGroupId = "seating" | "tables" | "program" | "entry" | "decor";

export type CatalogItem = {
  /** 카탈로그 고유 ID(3D 모델 프리셋 키로도 사용) */
  id: string;
  /** 도메인·시뮬레이션 유형(table, chair_row, booth, prop 등) */
  type: string;
  /** 3D 형상 프리셋 키 */
  modelPreset: string;
  label: string;
  size: Point;
  height: number;
  blocks: boolean;
  color: string;
  group: CatalogGroupId;
  /** 한글·영문 검색 별칭 */
  keywords: string[];
  /** 사용자 업로드 커스텀 GLB 자산 ID */
  modelAssetId?: string;
};

export const CATALOG_GROUPS: { id: CatalogGroupId; label: string }[] = [
  { id: "seating", label: "의자 · 좌석" },
  { id: "tables", label: "테이블" },
  { id: "program", label: "무대 · 부스 · 파티" },
  { id: "entry", label: "접수 · 운영" },
  { id: "decor", label: "소품 · 조명 · 장비" },
];

export const COLOR_SWATCHES: { hex: string; name: string }[] = [
  { hex: "#9b6b43", name: "웜 오크" },
  { hex: "#5c3d28", name: "월넛 우드" },
  { hex: "#2d3138", name: "차콜 블랙" },
  { hex: "#ded5c7", name: "크림 아이보리" },
  { hex: "#3f6a52", name: "포레스트 그린" },
  { hex: "#1f6347", name: "에메랄드 펠트" },
  { hex: "#354b66", name: "딥 네이비" },
  { hex: "#85445c", name: "와인 버건디" },
  { hex: "#b86446", name: "테라코타" },
  { hex: "#d9a45b", name: "브라스 골드" },
];

export const CATALOG: CatalogItem[] = [
  // 의자 · 좌석
  {
    id: "chair_wood",
    type: "chair_row",
    modelPreset: "chair_wood",
    label: "우드 다이닝 체어",
    size: [0.5, 0.5],
    height: 0.84,
    blocks: true,
    color: "#9b6b43",
    group: "seating",
    keywords: ["의자", "체어", "식탁의자", "다이닝", "원목의자", "좌석", "chair"],
  },
  {
    id: "bar_stool",
    type: "chair_row",
    modelPreset: "bar_stool",
    label: "하이 바 스툴",
    size: [0.42, 0.42],
    height: 0.96,
    blocks: true,
    color: "#7a4d32",
    group: "seating",
    keywords: ["의자", "스툴", "바스툴", "바의자", "바체어", "높은의자", "bar", "stool", "chair"],
  },
  {
    id: "armchair",
    type: "chair_row",
    modelPreset: "armchair",
    label: "라운지 암체어",
    size: [0.82, 0.82],
    height: 0.82,
    blocks: true,
    color: "#52665a",
    group: "seating",
    keywords: ["의자", "암체어", "1인소파", "안락의자", "라운지체어", "chair", "armchair"],
  },
  {
    id: "sofa_3seat",
    type: "chair_row",
    modelPreset: "sofa_3seat",
    label: "3인용 라운지 소파",
    size: [2.1, 0.88],
    height: 0.82,
    blocks: true,
    color: "#435061",
    group: "seating",
    keywords: ["소파", "쇼파", "의자", "라운지", "3인소파", "좌석", "sofa"],
  },
  {
    id: "beanbag",
    type: "prop",
    modelPreset: "beanbag",
    label: "라운지 빈백 쿠션",
    size: [0.9, 0.9],
    height: 0.56,
    blocks: true,
    color: "#b86446",
    group: "seating",
    keywords: ["빈백", "쿠션", "의자", "좌식", "라운지", "beanbag"],
  },
  {
    id: "chair_row",
    type: "chair_row",
    modelPreset: "chair_row",
    label: "연회·세미나 의자 열",
    size: [3.0, 0.55],
    height: 0.88,
    blocks: true,
    color: "#5c4a3e",
    group: "seating",
    keywords: ["의자", "의자열", "객석", "세미나", "강연", "행사장", "chair"],
  },

  // 테이블
  {
    id: "table_party",
    type: "table",
    modelPreset: "table_party",
    label: "파티 다이닝 테이블",
    size: [1.8, 0.8],
    height: 0.75,
    blocks: true,
    color: "#9c6d45",
    group: "tables",
    keywords: ["테이블", "식탁", "다이닝", "파티테이블", "책상", "탁자", "table"],
  },
  {
    id: "table_round",
    type: "table",
    modelPreset: "table_round",
    label: "원형 라운지 테이블",
    size: [1.1, 1.1],
    height: 0.74,
    blocks: true,
    color: "#a8764b",
    group: "tables",
    keywords: ["테이블", "원형테이블", "라운드", "카페테이블", "원탁", "table", "round"],
  },
  {
    id: "table_high_round",
    type: "table",
    modelPreset: "table_high_round",
    label: "스탠딩 칵테일 테이블",
    size: [0.7, 0.7],
    height: 1.08,
    blocks: true,
    color: "#8f6240",
    group: "tables",
    keywords: ["테이블", "하이테이블", "칵테일", "스탠딩", "바테이블", "파티", "table"],
  },
  {
    id: "table_buffet",
    type: "table",
    modelPreset: "table_buffet",
    label: "케이터링·뷔페 테이블",
    size: [2.4, 0.85],
    height: 0.85,
    blocks: true,
    color: "#d6cdc0",
    group: "tables",
    keywords: ["테이블", "뷔페", "케이터링", "음식테이블", "다과", "table"],
  },
  {
    id: "table_poker",
    type: "table",
    modelPreset: "table_poker",
    label: "홀덤·포커 테이블",
    size: [2.2, 1.15],
    height: 0.78,
    blocks: true,
    color: "#1f6347",
    group: "tables",
    keywords: ["테이블", "포커", "홀덤", "보드게임", "게임테이블", "파티", "poker"],
  },
  {
    id: "table_billiard",
    type: "table",
    modelPreset: "table_billiard",
    label: "포켓볼·당구대",
    size: [2.5, 1.4],
    height: 0.82,
    blocks: true,
    color: "#1f5878",
    group: "tables",
    keywords: ["테이블", "당구대", "포켓볼", "빌리어드", "게임", "파티", "billiard", "pool"],
  },

  // 무대 · 부스 · 파티
  {
    id: "booth",
    type: "booth",
    modelPreset: "booth",
    label: "체험·전시 부스",
    size: [3.0, 2.0],
    height: 2.4,
    blocks: true,
    color: "#b57c47",
    group: "program",
    keywords: ["부스", "전시부스", "체험부스", "판매부스", "행사", "booth"],
  },
  {
    id: "stage",
    type: "stage",
    modelPreset: "stage",
    label: "미니 무대·단상",
    size: [4.5, 2.5],
    height: 0.55,
    blocks: true,
    color: "#3d332d",
    group: "program",
    keywords: ["무대", "스테이지", "단상", "공연", "발표", "stage"],
  },
  {
    id: "dj_booth",
    type: "booth",
    modelPreset: "dj_booth",
    label: "DJ·MC 부스 데스크",
    size: [1.8, 0.8],
    height: 1.15,
    blocks: true,
    color: "#282e3b",
    group: "program",
    keywords: ["dj", "디제이", "mc", "사회자", "부스", "음향", "파티", "무대"],
  },
  {
    id: "photo_zone",
    type: "photo_zone",
    modelPreset: "photo_zone",
    label: "아치 포토월·포토존",
    size: [2.4, 1.6],
    height: 2.3,
    blocks: true,
    color: "#8c4e6b",
    group: "program",
    keywords: ["포토존", "포토월", "사진", "아치", "배경월", "포토부스", "photo"],
  },
  {
    id: "food",
    type: "food",
    modelPreset: "food",
    label: "바·음료 배부대",
    size: [2.6, 0.9],
    height: 1.08,
    blocks: true,
    color: "#4f725c",
    group: "program",
    keywords: ["바", "음료", "음식", "배부대", "케이터링", "주류", "칵테일바", "bar", "food"],
  },
  {
    id: "arcade_machine",
    type: "booth",
    modelPreset: "arcade_machine",
    label: "아케이드·다트 머신",
    size: [0.75, 0.72],
    height: 1.88,
    blocks: true,
    color: "#313b59",
    group: "program",
    keywords: ["아케이드", "게임기", "다트", "오락기", "파티게임", "arcade", "dart"],
  },

  // 접수 · 운영
  {
    id: "reception",
    type: "reception",
    modelPreset: "reception",
    label: "리셉션·접수대",
    size: [2.2, 0.7],
    height: 1.02,
    blocks: true,
    color: "#3c5068",
    group: "entry",
    keywords: ["접수대", "리셉션", "안내데스크", "등록", "체크인", "reception"],
  },
  {
    id: "gate",
    type: "gate",
    modelPreset: "gate",
    label: "입장 게이트",
    size: [1.2, 0.4],
    height: 1.15,
    blocks: true,
    color: "#455a75",
    group: "entry",
    keywords: ["게이트", "입장", "출입구", "검표", "gate"],
  },
  {
    id: "queue_area",
    type: "queue_area",
    modelPreset: "queue_area",
    label: "대기 구역",
    size: [3.5, 1.4],
    height: 0.02,
    blocks: false,
    color: "#c28d40",
    group: "entry",
    keywords: ["대기구역", "대기열", "줄서기", "큐", "queue"],
  },
  {
    id: "rest_area",
    type: "rest_area",
    modelPreset: "rest_area",
    label: "라운지·휴게 구역",
    size: [3.5, 2.5],
    height: 0.02,
    blocks: false,
    color: "#486b5c",
    group: "entry",
    keywords: ["휴게공간", "휴게구역", "라운지존", "휴식", "rest"],
  },
  {
    id: "hq",
    type: "hq",
    modelPreset: "hq",
    label: "운영본부 데스크",
    size: [2.6, 1.4],
    height: 1.05,
    blocks: true,
    color: "#4a535e",
    group: "entry",
    keywords: ["운영본부", "스태프", "본부", "관리데스크", "hq"],
  },

  // 소품 · 조명 · 장비
  {
    id: "plant_tall",
    type: "prop",
    modelPreset: "plant_tall",
    label: "대형 플랜테리어 화분",
    size: [0.55, 0.55],
    height: 1.55,
    blocks: true,
    color: "#3f704d",
    group: "decor",
    keywords: ["화분", "식물", "플랜트", "나무", "인테리어", "소품", "장식", "plant"],
  },
  {
    id: "floor_lamp",
    type: "prop",
    modelPreset: "floor_lamp",
    label: "플로어 스탠드 조명",
    size: [0.45, 0.45],
    height: 1.75,
    blocks: true,
    color: "#e6b977",
    group: "decor",
    keywords: ["조명", "스탠드", "램프", "무드등", "플로어램프", "소품", "lamp", "light"],
  },
  {
    id: "screen",
    type: "screen",
    modelPreset: "screen",
    label: "대형 스크린·스탠드 TV",
    size: [2.2, 0.45],
    height: 2.1,
    blocks: true,
    color: "#222936",
    group: "decor",
    keywords: ["스크린", "tv", "모니터", "프로젝터", "화면", "영상", "장비", "screen"],
  },
  {
    id: "speaker",
    type: "prop",
    modelPreset: "speaker",
    label: "스탠딩 PA 스피커",
    size: [0.5, 0.5],
    height: 1.55,
    blocks: true,
    color: "#262930",
    group: "decor",
    keywords: ["스피커", "음향", "오디오", "장비", "파티", "speaker"],
  },
  {
    id: "signage",
    type: "signage",
    modelPreset: "signage",
    label: "웰컴 배너·안내판",
    size: [0.65, 0.35],
    height: 1.8,
    blocks: true,
    color: "#d6b07a",
    group: "decor",
    keywords: ["배너", "안내판", "표지판", "사인", "엑스배너", "웰컴보드", "signage"],
  },
  {
    id: "partition_wall",
    type: "prop",
    modelPreset: "partition_wall",
    label: "가벽·우드 파티션",
    size: [2.0, 0.22],
    height: 2.1,
    blocks: true,
    color: "#b89f82",
    group: "decor",
    keywords: ["파티션", "가벽", "칸막이", "벽", "장식", "소품", "partition"],
  },
];

/** 참가자가 찾아가는 시설 유형입니다. 나머지는 장애물·소품으로 동작합니다. */
export const DESTINATION_TYPES = new Set(["booth", "stage", "food", "photo_zone", "reception", "rest_area"]);

export function findCatalogItem(key: string | null | undefined): CatalogItem | undefined {
  if (!key) return undefined;
  return (
    CATALOG.find((item) => item.id === key || item.modelPreset === key) ??
    CATALOG.find((item) => item.type === key)
  );
}

export const labelOf = (typeOrPreset: string | null | undefined) => findCatalogItem(typeOrPreset)?.label ?? (typeOrPreset || "소품");

export function matchesCatalog(item: CatalogItem, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  if (item.label.toLowerCase().includes(q)) return true;
  if (item.id.toLowerCase().includes(q) || item.type.toLowerCase().includes(q)) return true;
  return item.keywords.some((kw) => kw.toLowerCase().includes(q));
}

export function propAssetToCatalogItem(asset: AssetOut): CatalogItem {
  const rawName = typeof asset.meta?.filename === "string" ? asset.meta.filename : "3D 모델";
  const label = rawName.replace(/\.glb$/i, "");
  return {
    id: `glb_${asset.id}`,
    type: "prop",
    modelPreset: "custom_glb",
    label,
    size: [1.0, 1.0],
    height: 1.0,
    blocks: true,
    color: "#9b8c7c",
    group: "decor",
    keywords: ["glb", "3d", "커스텀", "내모델", "업로드", label],
    modelAssetId: asset.id,
  };
}

export function makeObject(item: CatalogItem, center: Point, sameCount: number, rotationDeg = 0): LayoutObject {
  return {
    id: newId(item.modelAssetId ? "glb" : item.id),
    type: item.type,
    label: `${item.label} ${sameCount + 1}`,
    footprint: { shape: "rect", center, size: item.size, rotation_deg: rotationDeg },
    height_m: item.height,
    blocks_walking: item.blocks,
    tags: [],
    model_preset: item.modelAssetId ? null : item.modelPreset,
    color: item.modelAssetId ? null : item.color,
    model_asset_id: item.modelAssetId ?? null,
  };
}
