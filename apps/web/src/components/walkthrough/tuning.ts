/**
 * 고화질 프로필의 톤·광원 조절값. 기본값은 스파이크 Phase 3에서 브라우저로 맞춘 값입니다.
 * 디버그 패널(개발 모드 전용)에서 바꾼 값은 이 브라우저의 localStorage에만 저장합니다.
 */

import type { AgxLook } from "./profiles/toneMapping";

export interface Tuning {
  /** renderer.toneMappingExposure. 기본값은 manifest.three.toneMappingExposure */
  exposure: number;
  /** 'mhc' = AgX + Blender Medium High Contrast 대비, 'base' = THREE.AgXToneMapping 그대로 */
  agxLook: AgxLook;
  /** manifest lightMapIntensity(= π / scale)에 곱하는 배율 */
  lightmapScale: number;
  /** 바닥 반사 세기(구운 메시는 환경광 난반사를 끄고 반사만 받음) */
  envFloor: number;
  /** 벽·천장 반사 세기 */
  envShell: number;
  /** 기둥·고정 시설 반사 세기 */
  envFixture: number;
  /** 가구·조명 기구 환경광(난반사+반사) */
  envProps: number;
  /** 가구 핵심 스폿 3개 배율 */
  propLights: number;
  /** 가구 채움 반구광(구운 메시에는 닿지 않음) */
  propFill: number;
  /** 바닥·시설이 받는 스폿 반사 하이라이트 배율 */
  highlights: number;
  /** 환경광 Lightformer 밝기 배율(바꾸면 PMREM을 다시 굽습니다) */
  emitterGain: number;
  /** 가구 발광 재질 세기 배율 */
  propEmissive: number;
  /** 가구 발광면 번짐 글로우 세기 */
  emitterSpill: number;
  /** 마우스 시점 회전 감도 배율 */
  mouseSensitivity: number;
  lightmaps: boolean;
  contactShadows: boolean;
}

export function defaultTuning(exposure: number): Tuning {
  return {
    exposure,
    agxLook: "mhc",
    lightmapScale: 1,
    envFloor: 1.0,
    envShell: 0.12,
    envFixture: 0.55,
    envProps: 0.65,
    propLights: 1,
    propFill: 0.46,
    highlights: 0.9,
    emitterGain: 1,
    propEmissive: 0.78,
    emitterSpill: 0.62,
    mouseSensitivity: 1,
    lightmaps: true,
    contactShadows: true,
  };
}

const KEY = "edt:walkthrough:tuning:v2";

export function loadTuning(fallback: Tuning): Tuning {
  try {
    const raw = window.localStorage.getItem(KEY);
    return raw ? { ...fallback, ...(JSON.parse(raw) as Partial<Tuning>) } : fallback;
  } catch {
    return fallback;
  }
}

export function saveTuning(value: Tuning): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(value));
  } catch {
    // 저장소를 못 쓰는 환경에서는 저장하지 않습니다
  }
}
