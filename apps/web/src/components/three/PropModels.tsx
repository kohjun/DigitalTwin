"use client";

/**
 * 배치 편집기(LayoutScene)와 1·3인칭 둘러보기(LayoutObjects)가 함께 쓰는 3D 가구·소품 렌더러.
 * - 내장 가구·소품 프리셋을 실제 3D 형상(본체 + 프레임/다리 + 발광 포인트)으로 생성합니다.
 * - 사용자가 업로드한 커스텀 .glb 모델(`model_asset_id`)은 GLTFLoader + isolate()로 캐시 오염 없이
 *   객체 크기(footprint.size × height_m)에 맞춰 바닥(y=0)에 정확히 올려 렌더합니다.
 */

import type { ThreeEvent } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import type { ReactNode } from "react";
import * as THREE from "three";
import { api } from "@/lib/api";
import type { LayoutObject, RectFootprint } from "@/lib/api";
import { CatalogGlbProp } from "./CatalogGlbProp";
import { matchCatalogProp, usePropCatalog } from "@/lib/propCatalog";
import { findCatalogItem } from "@/lib/catalog";
import { patchWatercolorMaterial } from "@/lib/watercolorMaterial";
import { decorGeometry, decorShape, isDecor } from "./decorGeometry";
import { lampTint } from "./decorLighting";
import { bouncedColor, isRoomLamp, lampWhite, type RoomDesign, type Theme } from "./roomDesign";
import { furnitureGeometry, furnitureLook, mergeParts } from "./furnitureGeometry";
import { plantGeometry } from "./plantGeometry";
import { interiorSurface, projectedSurface, surfaceMaps, type Surface } from "./interiorSurface";

export interface PropStyle {
  theme?: Theme;
  surface?: Surface;
  frame?: {roughness:number;metalness:number};
  body: string;
  accent: string;
  roughness: number;
  metalness: number;
  glowColor?: string;
  glowIntensity?: number;
}

const PRESET_STYLES: Record<string, PropStyle> = {
  // seating
  chair_wood: { body: "#9b6b43", accent: "#3b2c22", roughness: 0.56, metalness: 0.06 },
  bar_stool: { body: "#7a4d32", accent: "#252629", roughness: 0.5, metalness: 0.25 },
  armchair: { body: "#52665a", accent: "#4c3627", roughness: 0.78, metalness: 0.04 },
  sofa_3seat: { body: "#435061", accent: "#2c2825", roughness: 0.82, metalness: 0.04 },
  beanbag: { body: "#b86446", accent: "#8c4a33", roughness: 0.88, metalness: 0.02 },
  chair_row: { body: "#5c4a3e", accent: "#272422", roughness: 0.68, metalness: 0.1 },
  // tables
  table: { body: "#9c6d45", accent: "#2a2725", roughness: 0.52, metalness: 0.08 },
  table_party: { body: "#9c6d45", accent: "#2a2725", roughness: 0.5, metalness: 0.08 },
  table_round: { body: "#a8764b", accent: "#2c2a28", roughness: 0.48, metalness: 0.12 },
  table_high_round: { body: "#8f6240", accent: "#26282c", roughness: 0.46, metalness: 0.22 },
  table_buffet: { body: "#d6cdc0", accent: "#a8aeb5", roughness: 0.75, metalness: 0.08 },
  table_poker: { body: "#1f6347", accent: "#2b2019", roughness: 0.78, metalness: 0.05 },
  table_billiard: { body: "#1f5878", accent: "#4e3321", roughness: 0.72, metalness: 0.06 },
  // program
  booth: { body: "#b57c47", accent: "#312924", roughness: 0.52, metalness: 0.12 },
  stage: { body: "#3d332d", accent: "#d99b52", roughness: 0.58, metalness: 0.12 },
  dj_booth: { body: "#282e3b", accent: "#4c566a", roughness: 0.38, metalness: 0.28, glowColor: "#63b3ed", glowIntensity: 1.4 },
  photo_zone: { body: "#8c4e6b", accent: "#e8be7d", roughness: 0.48, metalness: 0.14, glowColor: "#ffd4a3", glowIntensity: 1.1 },
  food: { body: "#4f725c", accent: "#c79a63", roughness: 0.48, metalness: 0.12 },
  bar_counter_oak: { body: "#986e50", accent: "#dabb8f", roughness: .62, metalness: .03 },
  arcade_machine: { body: "#313b59", accent: "#1e222b", roughness: 0.42, metalness: 0.2, glowColor: "#6ec3ff", glowIntensity: 1.6 },
  // entry
  reception: { body: "#3c5068", accent: "#d9a462", roughness: 0.45, metalness: 0.15, glowColor: "#f0c27b", glowIntensity: 0.7 },
  gate: { body: "#455a75", accent: "#d6a45c", roughness: 0.42, metalness: 0.3, glowColor: "#58d68d", glowIntensity: 0.8 },
  queue_area: { body: "#c28d40", accent: "#e5b869", roughness: 0.85, metalness: 0 },
  rest_area: { body: "#486b5c", accent: "#8cb8a2", roughness: 0.85, metalness: 0 },
  hq: { body: "#4a535e", accent: "#c29258", roughness: 0.55, metalness: 0.15 },
  // decor
  flush_light: { body: "#e7dccb", accent: "#ad9168", roughness: .44, metalness: .22, glowColor: "#ffe7c1", glowIntensity: 1.28 },
  cove_light: { body: "#e5d7bc", accent: "#967649", roughness: .58, metalness: .17, glowColor: "#ffc579", glowIntensity: 1.7 },
  pendant_lamp: { body: "#305953", accent: "#ae7943", roughness: .32, metalness: .31, glowColor: "#ffd391", glowIntensity: 1.55 },
  wall_sconce: { body: "#514238", accent: "#bb884e", roughness: .42, metalness: .27, glowColor: "#ffcf8c", glowIntensity: 1.15 },
  framed_art: { body: "#c56543", accent: "#293f3b", roughness: .87, metalness: 0, glowColor: "#f8e8c9", glowIntensity: 0 },
  linen_curtain: { body: "#e4cfaf", accent: "#564031", roughness: .98, metalness: 0, glowColor: "#a47442", glowIntensity: 0 },
  woven_rug: { body: "#b86146", accent: "#503d42", roughness: .98, metalness: 0, glowColor: "#f3ddac", glowIntensity: 0 },
  bookcase: { body: "#996238", accent: "#364955", roughness: .74, metalness: .02, glowColor: "#e5c698", glowIntensity: 0 },
  plant_tall: { body: "#3f704d", accent: "#b89e82", roughness: 0.78, metalness: 0.02 },
  plant_indoor: { body: "#3f704d", accent: "#b89e82", roughness: 0.78, metalness: 0.02 },
  floor_lamp: { body: "#2c2e33", accent: "#b89660", roughness: 0.38, metalness: 0.45, glowColor: "#ffcf8c", glowIntensity: 1.8 },
  screen: { body: "#1d222b", accent: "#434c5e", roughness: 0.28, metalness: 0.28, glowColor: "#5c8be6", glowIntensity: 1.1 },
  speaker: { body: "#262930", accent: "#4a4e57", roughness: 0.55, metalness: 0.22 },
  signage: { body: "#d6b07a", accent: "#2b2826", roughness: 0.45, metalness: 0.2 },
  partition_wall: { body: "#b89f82", accent: "#3d332a", roughness: 0.62, metalness: 0.06 },
  prop: { body: "#8c7d6b", accent: "#322e2b", roughness: 0.6, metalness: 0.1 },
};

const DEFAULT_STYLE: PropStyle = { body: "#8c7d6b", accent: "#322e2b", roughness: 0.6, metalness: 0.08 };

export function presetOf(item: Pick<LayoutObject, "type" | "model_preset">): string {
  return item.model_preset || item.type;
}

export function styleOfItem(item: Pick<LayoutObject, "type" | "model_preset" | "color" | "model_asset_id" | "furniture_design"> & { id?:string }, design?: RoomDesign): PropStyle {
  const key = presetOf(item);
  const base = PRESET_STYLES[key] ?? PRESET_STYLES[item.type] ?? DEFAULT_STYLE;
  const look = item.model_asset_id ? undefined : furnitureLook(key,design?.style,item.furniture_design);
  if (look) return { ...look, body:bouncedColor(look.body,design), accent:bouncedColor(look.accent,design) };
  const catalogDefault = findCatalogItem(key)?.color;
  // The bar's green catalog swatch denotes its program in the plan, not the oak stain.
  const body = item.color || (key==="bar_counter_oak" ? base.body : catalogDefault || base.body);
  if (design && isRoomLamp(item)) return { ...base, body,
    glowColor:design.brightness_pct ? lampWhite(design) : "#b8af9f",
    glowIntensity:(base.glowIntensity ?? 1)*design.brightness_pct/100 };
  const tint = base.glowIntensity ? lampTint(item.id) : undefined;
  return { ...base, body, glowColor:tint ?? base.glowColor };
}

function box(w: number, h: number, d: number, x: number, y: number, z: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(Math.max(w, 0.015), Math.max(h, 0.015), Math.max(d, 0.015));
  g.translate(x, y, z);
  return g;
}

function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, seg = 20): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(Math.max(rt, 0.01), Math.max(rb, 0.01), Math.max(h, 0.015), seg);
  g.translate(x, y, z);
  return g;
}

function sphere(r: number, x: number, y: number, z: number, sx = 1, sy = 1, sz = 1): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(Math.max(r, 0.015), 14, 10);
  g.scale(sx, sy, sz);
  g.translate(x, y, z);
  return g;
}

export { mergeParts };

/** 화면 발광면과 재생용 HTML이 동일한 실측 좌표를 사용한다. */
export function screenPanel(w: number, d: number, h: number) {
  const H = Math.max(h, 0.02);
  const standH = Math.min(0.65, H * 0.28);
  const panelH = Math.max(0.3, H - standH);
  return {
    standH, panelH, y: standH + panelH / 2, z: Math.max(0.03, d * 0.14),
    width: Math.max(0.1, w) * 0.92, height: panelH * 0.86,
  };
}

export interface PropParts {
  body: THREE.BufferGeometry;
  accent: THREE.BufferGeometry | null;
  glow: THREE.BufferGeometry | null;
}

/**
 * 로컬 좌표(바닥 y=0, 중심 x=0/z=0)에서 프리셋별 3D 가구·소품 형상을 만듭니다.
 */
export function buildPropParts(preset: string, w: number, d: number, h: number): PropParts {
  const decor = decorGeometry(preset, w, d, h);
  if (decor) return { body: mergeParts(decor.body), accent: mergeParts(decor.accent), glow: mergeParts(decor.glow) };
  if (preset === "dimension_block") {
    return { body: new THREE.BoxGeometry(w, h, d).translate(0, h / 2, 0), accent: null, glow: null };
  }
  const W = Math.max(w, 0.1);
  const D = Math.max(d, 0.1);
  const H = Math.max(h, 0.02);

  switch (preset) {
    case "bookcase": {
      // Merge the frame and two sets of book spines into three reusable geometries.
      const boards = [box(W, H, .07 * D, 0, H / 2, -.465 * D)];
      const books: THREE.BufferGeometry[] = [], light: THREE.BufferGeometry[] = [];
      const levels = Math.min(10, Math.max(2, Math.round(H / .35)));
      const perRow = Math.min(27, Math.max(4, Math.round(W / .075)));
      const dy = H / levels, dx = W * .94 / perRow;
      for (const x of [-.485, .485]) boards.push(box(.03 * W, H, D, W * x, H / 2, 0));
      for (let r = 0; r <= levels; r++) {
        boards.push(box(W, dy * .09, D, 0, dy * (.045 + r * (1 - .09 / levels)), 0));
        if (r === levels) break;
        for (let i = 0; i < perRow; i++) {
          const n = i * 11 + r * 7;
          if (n % 17 === 0) continue;
          const height = dy * (.52 + (n % 6) * .06);
          (n % 5 < 2 ? light : books).push(box(dx * .9, height, D * .63,
            -.47 * W + dx * (i + .5), dy * (r + .08) + height / 2, D * (.08 + (n % 3) * .025)));
        }
      }
      return { body: mergeParts(boards), accent: mergeParts(books), glow: mergeParts(light) };
    }
    case "chair_wood": {
      const seatH = H * 0.53;
      const seatT = Math.min(0.055, H * 0.07);
      const leg = Math.min(0.045, W * 0.09, D * 0.09);
      const ox = W / 2 - leg * 1.1;
      const oz = D / 2 - leg * 1.1;
      const backH = H - seatH;
      const body = mergeParts([
        box(W * 0.94, seatT, D * 0.92, 0, seatH, D * 0.02), // 좌판
        box(W * 0.92, backH * 0.34, leg * 1.1, 0, H - backH * 0.2, -oz), // 상단 등받이
        box(W * 0.84, backH * 0.22, leg * 0.9, 0, seatH + backH * 0.42, -oz), // 중간 살
      ]);
      const accent = mergeParts([
        box(leg, seatH, leg, -ox, seatH / 2, oz),
        box(leg, seatH, leg, ox, seatH / 2, oz),
        box(leg, H, leg, -ox, H / 2, -oz),
        box(leg, H, leg, ox, H / 2, -oz),
        box(W * 0.85, leg * 0.8, leg * 0.7, 0, seatH * 0.35, -oz),
      ]);
      return { body, accent, glow: null };
    }

    case "bar_stool": {
      const seatH = H * 0.78;
      const seatR = Math.min(W, D) * 0.46;
      const legR = Math.min(0.022, seatR * 0.12);
      const ringY = seatH * 0.36;
      const footR = seatR * 0.85;
      const body = mergeParts([
        cyl(seatR, seatR * 0.96, Math.min(0.07, H * 0.08), 0, seatH, 0, 20),
        box(seatR * 1.5, H - seatH, Math.min(0.05, D * 0.14), 0, seatH + (H - seatH) / 2, -seatR * 0.82),
      ]);
      const legs: THREE.BufferGeometry[] = [];
      for (let i = 0; i < 4; i++) {
        const a = (i * Math.PI) / 2 + Math.PI / 4;
        legs.push(cyl(legR, legR * 1.15, seatH, Math.cos(a) * footR * 0.8, seatH / 2, Math.sin(a) * footR * 0.8, 10));
      }
      legs.push(box(footR * 1.25, legR * 1.4, legR * 1.4, 0, ringY, footR * 0.56));
      legs.push(box(footR * 1.25, legR * 1.4, legR * 1.4, 0, ringY, -footR * 0.56));
      legs.push(box(legR * 1.4, legR * 1.4, footR * 1.25, footR * 0.56, ringY, 0));
      legs.push(box(legR * 1.4, legR * 1.4, footR * 1.25, -footR * 0.56, ringY, 0));
      return { body, accent: mergeParts(legs), glow: null };
    }

    case "armchair": {
      const legH = Math.min(0.18, H * 0.22);
      const baseH = H * 0.26;
      const seatY = legH + baseH / 2;
      const armW = Math.min(0.14, W * 0.18);
      const armH = H * 0.48;
      const backT = Math.min(0.18, D * 0.24);
      const body = mergeParts([
        box(W - armW * 1.6, baseH, D * 0.84, 0, seatY, D * 0.06), // 좌석 쿠션
        box(W, H - legH, backT, 0, legH + (H - legH) / 2, -D / 2 + backT / 2), // 등받이
        box(armW, armH, D * 0.94, -W / 2 + armW / 2, legH + armH / 2, 0), // 좌 팔걸이
        box(armW, armH, D * 0.94, W / 2 - armW / 2, legH + armH / 2, 0), // 우 팔걸이
      ]);
      const l = Math.min(0.055, W * 0.08);
      const ox = W / 2 - l * 1.4;
      const oz = D / 2 - l * 1.4;
      const accent = mergeParts([
        cyl(l * 0.55, l * 0.38, legH, -ox, legH / 2, -oz, 10),
        cyl(l * 0.55, l * 0.38, legH, ox, legH / 2, -oz, 10),
        cyl(l * 0.55, l * 0.38, legH, -ox, legH / 2, oz, 10),
        cyl(l * 0.55, l * 0.38, legH, ox, legH / 2, oz, 10),
      ]);
      return { body, accent, glow: null };
    }

    case "sofa_3seat": {
      const legH = Math.min(0.14, H * 0.18);
      const frameH = H * 0.2;
      const cushionH = H * 0.18;
      const armW = Math.min(0.16, W * 0.1);
      const armH = H * 0.56;
      const backT = Math.min(0.2, D * 0.24);
      const innerW = Math.max(0.2, W - armW * 2);
      const seats = Math.max(2, Math.min(4, Math.round(innerW / 0.62)));
      const gap = 0.025;
      const cw = (innerW - gap * (seats + 1)) / seats;
      const parts: THREE.BufferGeometry[] = [
        box(W, H - legH, backT, 0, legH + (H - legH) / 2, -D / 2 + backT / 2), // 등 프레임
        box(armW, armH, D, -W / 2 + armW / 2, legH + armH / 2, 0),
        box(armW, armH, D, W / 2 - armW / 2, legH + armH / 2, 0),
      ];
      for (let i = 0; i < seats; i++) {
        const x = -innerW / 2 + gap + cw / 2 + i * (cw + gap);
        parts.push(box(cw, cushionH, D - backT - 0.03, x, legH + frameH + cushionH / 2, backT / 2)); // 좌석 쿠션
        parts.push(box(cw * 0.96, (H - legH - frameH) * 0.85, backT * 0.72, x, legH + frameH + (H - legH - frameH) * 0.48, -D / 2 + backT + backT * 0.3)); // 등 쿠션
      }
      const ox = W / 2 - 0.1;
      const oz = D / 2 - 0.1;
      const accent = mergeParts([
        box(W - 0.04, frameH, D - 0.04, 0, legH + frameH / 2, 0),
        cyl(0.03, 0.022, legH, -ox, legH / 2, -oz, 10),
        cyl(0.03, 0.022, legH, ox, legH / 2, -oz, 10),
        cyl(0.03, 0.022, legH, -ox, legH / 2, oz, 10),
        cyl(0.03, 0.022, legH, ox, legH / 2, oz, 10),
      ]);
      return { body: mergeParts(parts), accent, glow: null };
    }

    case "beanbag": {
      const r = Math.min(W, D) * 0.48;
      const body = mergeParts([
        sphere(r, 0, H * 0.42, 0, W / (r * 2), (H * 0.48) / r, D / (r * 2)),
        sphere(r * 0.65, 0, H * 0.72, -D * 0.1, (W * 0.7) / (r * 1.3), (H * 0.32) / (r * 0.65), (D * 0.6) / (r * 1.3)),
      ]);
      const accent = cyl(r * 0.75, r * 0.82, H * 0.12, 0, H * 0.06, 0, 18);
      return { body, accent, glow: null };
    }

    case "chair_row": {
      const count = Math.max(1, Math.min(12, Math.round(W / 0.56)));
      const gap = 0.04;
      const cw = Math.max(0.24, (W - gap * (count - 1)) / count);
      const seatH = Math.min(0.46, H * 0.52);
      const backH = Math.max(0.12, H - seatH);
      const bodyParts: THREE.BufferGeometry[] = [];
      const accentParts: THREE.BufferGeometry[] = [];
      for (let i = 0; i < count; i++) {
        const x = -W / 2 + cw / 2 + i * (cw + gap);
        bodyParts.push(box(cw * 0.92, 0.06, D * 0.82, x, seatH, D * 0.06));
        bodyParts.push(box(cw * 0.88, backH * 0.82, Math.min(0.07, D * 0.16), x, seatH + backH * 0.52, -D / 2 + 0.05));
        accentParts.push(box(0.035, seatH, 0.035, x - cw * 0.4, seatH / 2, D * 0.34));
        accentParts.push(box(0.035, seatH, 0.035, x + cw * 0.4, seatH / 2, D * 0.34));
        accentParts.push(box(0.035, H * 0.88, 0.035, x - cw * 0.4, H * 0.44, -D * 0.38));
        accentParts.push(box(0.035, H * 0.88, 0.035, x + cw * 0.4, H * 0.44, -D * 0.38));
      }
      accentParts.push(box(W * 0.96, 0.035, 0.035, 0, seatH * 0.45, -D * 0.1));
      return { body: mergeParts(bodyParts), accent: mergeParts(accentParts), glow: null };
    }

    case "table":
    case "table_party": {
      const topT = Math.min(0.055, H * 0.12);
      const apronH = Math.min(0.06, H * 0.1);
      const legH = Math.max(0.05, H - topT);
      const leg = Math.min(0.058, W * 0.07, D * 0.1);
      const ox = Math.max(0.04, W / 2 - leg * 1.4);
      const oz = Math.max(0.04, D / 2 - leg * 1.4);
      const body = box(W, topT, D, 0, H - topT / 2, 0);
      const accent = mergeParts([
        box(W - leg * 2.4, apronH, D - leg * 2.4, 0, H - topT - apronH / 2, 0),
        box(leg, legH, leg, -ox, legH / 2, -oz),
        box(leg, legH, leg, ox, legH / 2, -oz),
        box(leg, legH, leg, -ox, legH / 2, oz),
        box(leg, legH, leg, ox, legH / 2, oz),
      ]);
      return { body, accent, glow: null };
    }

    case "table_round":
    case "table_high_round": {
      const r = Math.min(W, D) / 2;
      const topT = Math.min(0.05, H * 0.08);
      const baseH = Math.min(0.04, H * 0.05);
      const colH = Math.max(0.05, H - topT - baseH);
      const body = cyl(r, r * 0.98, topT, 0, H - topT / 2, 0, 28);
      const accent = mergeParts([
        cyl(Math.min(0.055, r * 0.14), Math.min(0.065, r * 0.16), colH, 0, baseH + colH / 2, 0, 16),
        cyl(r * 0.56, r * 0.62, baseH, 0, baseH / 2, 0, 24),
      ]);
      return { body, accent, glow: null };
    }

    case "table_buffet": {
      const topT = Math.min(0.05, H * 0.08);
      const body = box(W, H - topT, D, 0, (H - topT) / 2, 0);
      const trayCount = Math.max(1, Math.min(4, Math.floor(W / 0.68)));
      const accents: THREE.BufferGeometry[] = [box(W + 0.02, topT, D + 0.02, 0, H - topT / 2, 0)];
      const span = W * 0.78;
      for (let i = 0; i < trayCount; i++) {
        const x = trayCount === 1 ? 0 : -span / 2 + (span * i) / (trayCount - 1);
        accents.push(box(0.42, 0.12, Math.min(0.34, D * 0.48), x, H + 0.06, 0));
      }
      return { body, accent: mergeParts(accents), glow: null };
    }

    case "table_poker": {
      const railH = Math.min(0.11, H * 0.16);
      const rim = Math.min(0.13, D * 0.14);
      const pedH = Math.max(0.1, H - railH);
      const rOuter = D / 2;
      const straight = Math.max(0.05, W - D);
      // 펠트 플레이 면(본체)
      const body = mergeParts([
        box(straight, railH * 0.75, D - rim * 2, 0, H - railH * 0.65, 0),
        cyl(rOuter - rim, rOuter - rim, railH * 0.75, -straight / 2, H - railH * 0.65, 0, 20),
        cyl(rOuter - rim, rOuter - rim, railH * 0.75, straight / 2, H - railH * 0.65, 0, 20),
      ]);
      // 패딩 레일 + 트윈 받침(강조)
      const pedX = Math.max(0.2, W * 0.25);
      const accent = mergeParts([
        box(straight, railH, rim, 0, H - railH / 2, D / 2 - rim / 2),
        box(straight, railH, rim, 0, H - railH / 2, -D / 2 + rim / 2),
        cyl(rOuter, rOuter, railH * 0.92, -straight / 2, H - railH * 0.54, 0, 20),
        cyl(rOuter, rOuter, railH * 0.92, straight / 2, H - railH * 0.54, 0, 20),
        cyl(0.13, 0.24, pedH, -pedX, pedH / 2, 0, 14),
        cyl(0.13, 0.24, pedH, pedX, pedH / 2, 0, 14),
        box(pedX * 2, 0.06, 0.18, 0, 0.08, 0),
      ]);
      return { body, accent, glow: null };
    }

    case "table_billiard": {
      const apronH = Math.min(0.24, H * 0.3);
      const legH = Math.max(0.1, H - apronH);
      const rim = Math.min(0.12, W * 0.06, D * 0.09);
      const leg = Math.min(0.11, W * 0.06);
      const ox = W / 2 - leg * 1.1;
      const oz = D / 2 - leg * 1.1;
      // 녹색/청색 당구 펠트
      const body = box(W - rim * 2, 0.05, D - rim * 2, 0, H - 0.04, 0);
      // 원목 프레임 + 쿠션 레일 + 4다리
      const accent = mergeParts([
        box(W, apronH - 0.04, D, 0, legH + (apronH - 0.04) / 2, 0),
        box(W, 0.07, rim, 0, H - 0.035, D / 2 - rim / 2),
        box(W, 0.07, rim, 0, H - 0.035, -D / 2 + rim / 2),
        box(rim, 0.07, D, -W / 2 + rim / 2, H - 0.035, 0),
        box(rim, 0.07, D, W / 2 - rim / 2, H - 0.035, 0),
        box(leg, legH, leg, -ox, legH / 2, -oz),
        box(leg, legH, leg, ox, legH / 2, -oz),
        box(leg, legH, leg, -ox, legH / 2, oz),
        box(leg, legH, leg, ox, legH / 2, oz),
      ]);
      return { body, accent, glow: null };
    }

    case "dj_booth": {
      const deckH = H * 0.84;
      const body = mergeParts([
        box(W, deckH, D * 0.85, 0, deckH / 2, 0),
        box(W, H - deckH, 0.08, 0, deckH + (H - deckH) / 2, D * 0.42),
      ]);
      const accent = mergeParts([
        box(W * 0.96, 0.05, D * 0.92, 0, deckH + 0.025, 0),
        cyl(Math.min(0.16, W * 0.1), Math.min(0.16, W * 0.1), 0.04, -W * 0.24, deckH + 0.07, 0, 16),
        cyl(Math.min(0.16, W * 0.1), Math.min(0.16, W * 0.1), 0.04, W * 0.24, deckH + 0.07, 0, 16),
        box(W * 0.22, 0.06, D * 0.42, 0, deckH + 0.08, 0),
      ]);
      const glow = box(W * 0.82, 0.06, 0.04, 0, deckH * 0.55, D * 0.45);
      return { body, accent, glow };
    }

    case "arcade_machine": {
      const lowerH = H * 0.48;
      const midH = H * 0.34;
      const topH = H - lowerH - midH;
      const body = mergeParts([
        box(W, lowerH, D * 0.88, 0, lowerH / 2, 0),
        box(W, midH, D * 0.68, 0, lowerH + midH / 2, -D * 0.1),
        box(W, topH, D * 0.9, 0, lowerH + midH + topH / 2, 0),
      ]);
      const accent = mergeParts([
        box(W * 0.96, 0.08, D * 0.46, 0, lowerH + 0.04, D * 0.28), // 컨트롤 데크
        cyl(0.025, 0.025, 0.08, -W * 0.22, lowerH + 0.11, D * 0.34, 10), // 조이스틱
        cyl(0.025, 0.025, 0.08, W * 0.18, lowerH + 0.11, D * 0.34, 10),
      ]);
      const glow = mergeParts([
        box(W * 0.78, midH * 0.78, 0.04, 0, lowerH + midH * 0.52, D * 0.25), // 스크린
        box(W * 0.86, topH * 0.62, 0.04, 0, lowerH + midH + topH * 0.5, D * 0.46), // 상단 마키
      ]);
      return { body, accent, glow };
    }

    case "plant_indoor":
    case "plant_tall": {
      const { foliage, pot } = plantGeometry(W, D, H);
      return { body: mergeParts([foliage]), accent: mergeParts([pot]), glow: null };
    }

    case "floor_lamp": {
      const r = Math.min(W, D) * 0.46;
      const shadeH = Math.min(0.36, H * 0.22);
      const poleH = Math.max(0.2, H - shadeH);
      const body = mergeParts([
        cyl(r * 0.72, r * 0.78, 0.04, 0, 0.02, 0, 20),
        cyl(0.022, 0.028, poleH, 0, poleH / 2, 0, 12),
      ]);
      const accent = cyl(r * 0.72, r * 0.96, 0.03, 0, poleH, 0, 20);
      const glow = cyl(r * 0.65, r * 0.96, shadeH, 0, H - shadeH / 2, 0, 22);
      return { body, accent, glow };
    }

    case "speaker": {
      const standH = H * 0.46;
      const cabH = H - standH;
      const body = box(W * 0.82, cabH, D * 0.76, 0, standH + cabH / 2, 0);
      const grille = mergeParts([
        cyl(0.03, 0.035, standH, 0, standH / 2, 0, 12),
        cyl(Math.min(W, D) * 0.44, Math.min(W, D) * 0.48, 0.04, 0, 0.02, 0, 18),
        box(W * 0.7, cabH * 0.84, 0.03, 0, standH + cabH / 2, D * 0.39),
      ]);
      return { body, accent: grille, glow: null };
    }

    case "partition_wall": {
      const slats = Math.max(3, Math.min(18, Math.round(W / 0.14)));
      const slatW = (W * 0.88) / slats * 0.62;
      const bodyParts: THREE.BufferGeometry[] = [];
      for (let i = 0; i < slats; i++) {
        const x = -W * 0.44 + (W * 0.88 * (i + 0.5)) / slats;
        bodyParts.push(box(slatW, H - 0.14, D * 0.55, x, H / 2, 0));
      }
      const accent = mergeParts([
        box(W, 0.07, D * 0.75, 0, H - 0.035, 0),
        box(W, 0.07, D * 0.75, 0, 0.07, 0),
        box(0.07, H, D * 0.75, -W / 2 + 0.035, H / 2, 0),
        box(0.07, H, D * 0.75, W / 2 - 0.035, H / 2, 0),
        box(0.12, 0.04, Math.max(0.42, D * 2.2), -W * 0.36, 0.02, 0),
        box(0.12, 0.04, Math.max(0.42, D * 2.2), W * 0.36, 0.02, 0),
      ]);
      return { body: mergeParts(bodyParts), accent, glow: null };
    }

    case "reception":
    case "food":
    case "hq": {
      const counterTop = Math.min(0.065, H * 0.09);
      const baseH = Math.max(0.1, H - counterTop);
      const body = box(W * 0.96, baseH, D * 0.9, 0, baseH / 2, 0);
      const accent = mergeParts([
        box(W, counterTop, D, 0, H - counterTop / 2, 0),
        box(W * 0.98, 0.08, D * 0.94, 0, 0.04, 0),
      ]);
      const glow = preset === "reception" ? box(W * 0.6, 0.045, 0.03, 0, H - counterTop - 0.08, D * 0.46) : null;
      return { body, accent, glow };
    }

    case "booth": {
      const wallT = Math.min(0.12, W * 0.08, D * 0.08);
      const counterH = Math.min(0.95, H * 0.45);
      const body = mergeParts([
        box(W, H, wallT, 0, H / 2, -D / 2 + wallT / 2),
        box(wallT, H, D, -W / 2 + wallT / 2, H / 2, 0),
        box(wallT, H, D, W / 2 - wallT / 2, H / 2, 0),
      ]);
      const accent = mergeParts([
        box(W, Math.min(0.22, H * 0.12), D * 0.18, 0, H - Math.min(0.11, H * 0.06), D / 2 - D * 0.09),
        box(W * 0.72, counterH, Math.min(0.55, D * 0.35), 0, counterH / 2, D * 0.18),
      ]);
      return { body, accent, glow: null };
    }

    case "photo_zone": {
      const wallT = Math.min(0.16, D * 0.15);
      const frameW = Math.min(0.16, W * 0.1);
      const body = box(W, H, wallT, 0, H / 2, -D / 2 + wallT / 2);
      const accent = mergeParts([
        box(W, 0.03, D, 0, 0.015, 0),
        box(frameW, H, wallT + 0.06, -W / 2 + frameW / 2, H / 2, -D / 2 + wallT / 2),
        box(frameW, H, wallT + 0.06, W / 2 - frameW / 2, H / 2, -D / 2 + wallT / 2),
        box(W, frameW, wallT + 0.06, 0, H - frameW / 2, -D / 2 + wallT / 2),
      ]);
      const glow = box(W * 0.76, 0.06, 0.05, 0, H - frameW - 0.12, -D / 2 + wallT + 0.03);
      return { body, accent, glow };
    }

    case "screen": {
      const { standH, panelH, y, z, width, height } = screenPanel(W, D, H);
      const body = box(W, panelH, Math.max(0.05, D * 0.25), 0, y, -0.02);
      const accent = mergeParts([
        box(Math.min(0.55, W * 0.42), 0.04, Math.max(0.35, D), 0, 0.02, 0),
        box(0.08, standH, 0.08, 0, standH / 2, 0),
      ]);
      const glow = box(width, height, 0.02, 0, y, z);
      return { body, accent, glow };
    }

    case "signage": {
      const postH = Math.max(0.2, H * 0.42);
      const boardH = Math.max(0.2, H - postH);
      const body = box(W, boardH, Math.max(0.04, D * 0.22), 0, postH + boardH / 2, 0);
      const accent = mergeParts([
        box(Math.max(0.3, W * 0.72), 0.03, Math.max(0.3, D), 0, 0.015, 0),
        box(0.045, postH, 0.045, 0, postH / 2, 0),
      ]);
      return { body, accent, glow: null };
    }

    case "stage": {
      const trim = Math.min(0.06, H * 0.2);
      const body = box(W, Math.max(0.05, H - trim), D, 0, (H - trim) / 2, 0);
      const accent = box(W + 0.04, trim, D + 0.04, 0, H - trim / 2, 0);
      return { body, accent, glow: null };
    }

    case "gate": {
      const postW = Math.min(0.18, W * 0.22);
      const body = mergeParts([
        box(postW, H, D, -W / 2 + postW / 2, H / 2, 0),
        box(postW, H, D, W / 2 - postW / 2, H / 2, 0),
      ]);
      const accent = box(W - postW * 2, 0.05, 0.05, 0, H * 0.72, 0);
      const glow = mergeParts([
        box(postW * 0.8, 0.04, D * 0.8, -W / 2 + postW / 2, H + 0.02, 0),
        box(postW * 0.8, 0.04, D * 0.8, W / 2 - postW / 2, H + 0.02, 0),
      ]);
      return { body, accent, glow };
    }

    default:
      return { body: box(W, H, D, 0, H / 2, 0), accent: null, glow: null };
  }
}


/** Only the studio and walkthrough render these maps. Simulation batches retain their original vertex format. */
export function designSurface(preset:string,style:PropStyle) {
  return style.surface ?? interiorSurface(preset);
}

export function buildInteriorParts(preset:string, w:number, d:number, h:number, id?:string, theme?:Theme,
  surface=furnitureLook(preset,theme)?.surface ?? interiorSurface(preset)): PropParts {
  const parts: PropParts = furnitureGeometry(preset, w, d, h, theme) ?? buildPropParts(decorShape(preset,id), w, d, h);
  if (surface) {
    const project = (part: THREE.BufferGeometry) => {
      const result = projectedSurface(part, surface, undefined, preset === "linen_curtain");
      part.dispose();
      return result;
    };
    parts.body = project(parts.body);
    if (preset === "woven_rug") {
      if (parts.accent) parts.accent = project(parts.accent);
      if (parts.glow) parts.glow = project(parts.glow);
    }
  }
  return parts;
}

function paintDecor(material: THREE.MeshStandardMaterial | null) {
  if (material) patchWatercolorMaterial(material, { inkRim: .21, washNoise: .08 });
}

export function CustomGlbProp({
  assetId,
  size,
  height,
  tint,
  opacity,
  layer,
  onMeshes,
  fallback,
}: {
  assetId: string;
  size: [number, number];
  height: number;
  tint?: string | null;
  opacity?: number;
  layer?: number;
  onMeshes?: (meshes: THREE.Mesh[]) => void;
  fallback?: ReactNode;
}) {
  const entry = useMemo(() => ({ id: assetId, label: "업로드한 모델", glb: api.assetUrl(assetId) }), [assetId]);
  const placeholder = fallback ?? (
    <mesh position={[0, height / 2, 0]}>
      <boxGeometry args={[size[0], height, size[1]]} />
      <meshStandardMaterial color={tint || "#9c8a74"} transparent={opacity !== undefined && opacity < 1} opacity={opacity ?? 1} />
    </mesh>
  );
  return (
    <CatalogGlbProp entry={entry} size={size} height={height} tint={tint} opacity={opacity}
      layer={layer} onMeshes={onMeshes} fallback={placeholder} />
  );
}

/**
 * 배치 편집기(LayoutScene)용 3D 가구·소품 메쉬.
 * 2D 평면에서는 깔끔한 박스/프리셋 탑뷰, 3D 도면/3D 렌더에서는 실제 3D 가구 형상으로 렌더합니다.
 */
export function Prop3DObject({
  design,
  item,
  footprint,
  selected,
  invalid,
  ghost = false,
  onDown,
  selectedColor,
  invalidColor,
}: {
  design?: RoomDesign;
  item: Pick<LayoutObject, "type" | "height_m" | "blocks_walking" | "model_preset" | "color" | "model_asset_id" | "repeat_position" | "furniture_design"> & { id?: string };
  footprint: RectFootprint;
  selected?: boolean;
  invalid?: boolean;
  ghost?: boolean;
  onDown?: (event: ThreeEvent<PointerEvent>) => void;
  selectedColor: string;
  invalidColor: string;
}) {
  const [w, d] = footprint.size as [number, number];
  const preset = presetOf(item);
  const h = preset === "woven_rug" ? item.height_m : Math.max(item.height_m, 0.02);
  const catalog = usePropCatalog();
  const style = styleOfItem(item,design);
  const {theme,frame=style}=style;
  const entry = theme || (design && isRoomLamp(item)) ? undefined : matchCatalogProp(catalog, { objectId: item.id, sourceId: item.repeat_position?.source_id, preset: item.model_preset, type: item.type });
  const surface = designSurface(preset,style);
  const maps = surface ? surfaceMaps(surface) : undefined;
  const weave = preset === "woven_rug" ? maps : undefined;
  const paint = theme || isDecor(preset) || preset === "plant_indoor" ? paintDecor : undefined;
  const isFloorZone = item.blocks_walking === false && h <= 0.05 && !paint;

  const parts = useMemo(
    () => (item.model_asset_id ? null : buildInteriorParts(preset, w, d, h, item.id, theme, surface)),
    [item.model_asset_id, item.id, preset, w, d, h, theme, surface],
  );

  useEffect(() => {
    return () => {
      parts?.body.dispose();
      parts?.accent?.dispose();
      parts?.glow?.dispose();
    };
  }, [parts]);

  const opacity = ghost ? 0.62 : isFloorZone ? 0.36 : 1;
  const transparent = ghost || isFloorZone;
  const bodyColor = invalid ? invalidColor : style.body;
  const emissive = invalid ? invalidColor : selected ? selectedColor : "#000000";
  const emissiveIntensity = invalid ? 0.35 : selected ? 0.16 : 0;

  const fallback = item.model_asset_id ? (
        <CustomGlbProp
          assetId={item.model_asset_id}
          size={[w, d]}
          height={h}
          tint={invalid ? invalidColor : item.color}
          opacity={opacity}
        />
      ) : parts ? (
        <>
          <mesh geometry={parts.body} castShadow={!isFloorZone && !ghost} receiveShadow>
            <meshStandardMaterial
              color={bodyColor}
              {...maps}
              ref={maps ? paintDecor : paint}
              side={preset === "linen_curtain" ? THREE.DoubleSide : THREE.FrontSide}
              roughness={style.roughness}
              metalness={style.metalness}
              emissive={emissive}
              emissiveIntensity={emissiveIntensity}
              transparent={transparent}
              opacity={opacity}
            />
          </mesh>
          {parts.accent && (
            <mesh geometry={parts.accent} castShadow={!isFloorZone && !ghost} receiveShadow>
              <meshStandardMaterial
                color={invalid ? invalidColor : style.accent}
                {...weave}
                ref={maps ? paintDecor : paint}
                roughness={Math.max(0.25, frame.roughness - 0.1)}
                metalness={Math.min(0.65, frame.metalness + 0.15)}
                emissive={selected ? selectedColor : "#000000"}
                emissiveIntensity={selected ? 0.12 : 0}
                transparent={transparent}
                opacity={opacity}
              />
            </mesh>
          )}
          {parts.glow && (
            <mesh geometry={parts.glow}>
              <meshStandardMaterial
                color={style.glowColor ?? "#ffe0b2"}
                {...weave}
                ref={paint}
                emissive={style.glowColor ?? "#ffe0b2"}
                emissiveIntensity={ghost ? Math.min(.5, style.glowIntensity ?? 1.2) : (style.glowIntensity ?? 1.2)}
                roughness={style.glowIntensity === 0 ? .9 : .25}
                transparent={transparent}
                opacity={opacity}
              />
            </mesh>
          )}
        </>
      ) : null;

  return (
    <group onPointerDown={ghost ? undefined : onDown} onClick={ghost || !onDown ? undefined : (event) => event.stopPropagation()}>
      {entry && !item.model_asset_id ? (
        <CatalogGlbProp entry={entry} size={[w, d]} height={item.height_m} tint={invalid ? invalidColor : item.color} opacity={ghost ? 0.62 : 1} fallback={fallback} />
      ) : fallback}
    </group>
  );
}
