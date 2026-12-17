"use client";

/**
 * 외부 정규화 GLB(TurboSquid 무료 모델 / Blender 직접 제작) 에셋 카탈로그 로더.
 *
 * - `apps/web/public/assets/props/catalog.json`을 1회 로드해 프리셋(`table_party`, `chair_wood`, `food`, `dj_booth` 등)
 *   또는 개별 오브젝트 ID에 연결된 정규화 GLB 경로를 조회합니다.
 * - GLB가 등록(`enabled: true`)되고 파일이 존재하면 시뮬레이터와 둘러보기 뷰어 모두 자동으로 해당 GLB를 불러와
 *   건축 수채화 셰이더 + 펜 윤곽선(또는 둘러보기 재질)을 입혀 배치합니다.
 * - 파일이 아직 없거나 `enabled: false`이면 기존 프로시저럴 3D 메시로 100% 안전하게 폴백합니다.
 */

import { useEffect, useState } from "react";

export const PROP_CATALOG_URL = "/assets/props/catalog.json";
export const PROP_ASSETS_BASE = "/assets/props/";

export interface PropCatalogEntry {
  /** 고유 카탈로그 ID (예: "cafe_chair_wood") */
  id: string;
  /** 표시 이름 */
  label: string;
  /** 카테고리 (seating | tables | bar | stage | decor | game) */
  category?: string;
  /** 매칭할 프리셋 목록 (예: ["chair_wood", "bar_stool"]) */
  presets?: string[];
  /** 특정 오브젝트 ID에만 강제 적용할 때 사용 (예: ["food_bar", "table_1"]) */
  objectIds?: string[];
  /** `/assets/props/` 기준 GLB 파일명 또는 절대 URL (예: "cafe_chair_wood.glb") */
  glb: string;
  /** true이고 실제 .glb 파일이 존재할 때만 자동 로드 (false면 프로시저럴 폴백) */
  enabled?: boolean;
  /** 정규화 당시 목표 크기 [가로, 깊이, 높이] (m, 참고 메타데이터) */
  targetSizeM?: [number, number, number];
  /** 추가 Y축 회전 보정(도) */
  rotationDeg?: number;
  /** 수채화 모드에서 살짝 덮을 안료 틴트(선택) */
  washTint?: string | null;
  /** 펜화 윤곽선 임계각(기본 30°) */
  edgeThresholdDeg?: number;
  /** 출처/라이선스 메모 (예: "TurboSquid Royalty Free" / "Custom Blender") */
  source?: string;
}

export interface PropCatalogDoc {
  version: number;
  entries: PropCatalogEntry[];
}

export interface PropCatalogIndex {
  entries: PropCatalogEntry[];
  byPreset: Map<string, PropCatalogEntry>;
  byObjectId: Map<string, PropCatalogEntry>;
}

const EMPTY_INDEX: PropCatalogIndex = {
  entries: [],
  byPreset: new Map(),
  byObjectId: new Map(),
};

let cachedPromise: Promise<PropCatalogIndex> | null = null;

export function resolveCatalogGlbUrl(entry: PropCatalogEntry): string {
  if (/^(https?:)?\//.test(entry.glb)) return entry.glb;
  return `${PROP_ASSETS_BASE}${entry.glb}`;
}

export function buildCatalogIndex(doc: PropCatalogDoc | null): PropCatalogIndex {
  if (!doc || !Array.isArray(doc.entries)) return EMPTY_INDEX;
  const byPreset = new Map<string, PropCatalogEntry>();
  const byObjectId = new Map<string, PropCatalogEntry>();
  const activeEntries = doc.entries.filter((e) => e && e.enabled !== false && Boolean(e.glb));

  for (const entry of activeEntries) {
    for (const preset of entry.presets ?? []) {
      byPreset.set(preset, entry);
    }
    for (const oid of entry.objectIds ?? []) {
      byObjectId.set(oid, entry);
    }
  }
  return { entries: activeEntries, byPreset, byObjectId };
}

export async function loadPropCatalog(forceReload = false): Promise<PropCatalogIndex> {
  if (!forceReload && cachedPromise) return cachedPromise;
  cachedPromise = fetch(PROP_CATALOG_URL, { cache: "no-store" })
    .then((res) => (res.ok ? (res.json() as Promise<PropCatalogDoc>) : null))
    .then((doc) => {
      // Cloud checkouts may have only part of the private GLB catalog.
      const missing = process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_EDT_MISSING_PROPS;
      if (doc && missing) {
        const ids = new Set(missing.split(","));
        return buildCatalogIndex({ ...doc, entries: doc.entries.filter(entry => !ids.has(entry.id)) });
      }
      return buildCatalogIndex(doc);
    })
    .catch(() => EMPTY_INDEX);
  return cachedPromise;
}

/** React 훅: 시뮬레이터·둘러보기 뷰어 어디서나 외부 정규화 GLB 카탈로그를 공유 조회합니다. */
export function usePropCatalog(pinned?: PropCatalogIndex): PropCatalogIndex {
  const [catalog, setCatalog] = useState<PropCatalogIndex>(EMPTY_INDEX);
  useEffect(() => {
    if (pinned) return;
    let alive = true;
    void loadPropCatalog().then((idx) => {
      if (alive) setCatalog(idx);
    });
    return () => {
      alive = false;
    };
  }, [pinned]);
  return pinned ?? catalog;
}

/** 특정 오브젝트(objectId / model_preset / type)에 등록된 정규화 GLB 항목을 찾습니다. */
export function matchCatalogProp(
  catalog: PropCatalogIndex,
  query: { objectId?: string | null; sourceId?: string | null; preset?: string | null; type?: string | null },
): PropCatalogEntry | null {
  if (query.objectId) {
    const byObj = catalog.byObjectId.get(query.objectId);
    if (byObj) return byObj;
  }
  if (query.sourceId) {
    const entry = catalog.byObjectId.get(query.sourceId);
    if (entry) return entry;
  }
  if (query.preset) {
    const byPreset = catalog.byPreset.get(query.preset);
    if (byPreset) return byPreset;
  }
  if (query.type) {
    const byType = catalog.byPreset.get(query.type);
    if (byType) return byType;
  }
  return null;
}
