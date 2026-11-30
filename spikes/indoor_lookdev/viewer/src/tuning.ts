/** 브라우저에서 톤·렌더링 품질을 눈으로 맞추기 위한 조절값. localStorage에 저장하고, 복사 버튼으로 JSON을 넘길 수 있습니다. */

import type { AgxLook } from './toneMapping.ts'

export type QualityPreset = 'high' | 'standard'

export interface Tuning {
  /** 'high' = HDR Bloom + GTAO + 비네팅 + 볼류메트릭 분위기 + 고해상도 IBL, 'standard' = 경량 60fps 모드 */
  quality: QualityPreset
  /** renderer.toneMappingExposure (AgX). 기본값은 manifest.three.toneMappingExposure */
  exposure: number
  /** 'mhc' = AgX + Blender Medium High Contrast 대비(LookDev와 같은 룩), 'base' = THREE.AgXToneMapping 그대로 */
  agxLook: AgxLook
  /** manifest lightMapIntensity(= π / scale)에 곱하는 배율 */
  lightmapScale: number
  /** 정적 바닥(floor_*) 반사 세기. 구운 메시는 환경광 난반사를 끄고 반사(스페큘러)만 받습니다 */
  envFloor: number
  /** 바닥 광택 보정(0 = 원본 거칠기, 1 = 고급 라운지 반사 강조) */
  floorGloss: number
  /** 벽·천장(wall_*, ceiling_*) 반사 세기: 구운 명암을 지키려고 낮게 둡니다 */
  envShell: number
  /** 기둥·고정 시설(col_*, fix_*) 반사 세기 */
  envFixture: number
  /** 가구·조명 기구(prop_*, lamp_*) 환경광(난반사+반사) 세기 */
  envProps: number
  /** 가구 핵심 스폿 3개 배율(정적 메시는 스폿 난반사를 받지 않음) */
  propLights: number
  /** 가구 채움 반구광(HemisphereLight) 세기. 구운 메시에는 닿지 않습니다 */
  propFill: number
  /** 바닥·시설이 받는 스폿 반사 하이라이트 배율(난반사 없음, 구운 명암 유지) */
  highlights: number
  /** 환경광 Lightformer 밝기 배율(바꾸면 PMREM을 다시 굽습니다) */
  emitterGain: number
  /** 가구 발광 재질(네온·화면·다트) 세기 배율. 1 = GLB(Blender) 값 그대로 */
  propEmissive: number
  /** 가구 발광면이 바닥·주변 벽에 남기는 가산 글로우 세기. 베이크에 없는 빛이라 이중 조명이 아닙니다 */
  emitterSpill: number
  /** HDR 발광 빛 번짐(UnrealBloom) 세기 */
  bloomStrength: number
  /** HDR 발광 빛 번짐 임계값(낮을수록 더 많은 하이라이트가 번짐) */
  bloomThreshold: number
  /** 실시간 앰비언트 오클루전(GTAO) 강도 */
  aoIntensity: number
  /** 시네마틱 가장자리 비네팅 강도 */
  vignette: number
  /** 실내 공기감(조명 빛기둥 · 거리 안개 · 미세 먼지) */
  atmosphere: boolean
  /** 마우스 시점 회전 감도 배율(포인터 락·드래그 공통) */
  mouseSensitivity: number
  lightmaps: boolean
  contactShadows: boolean
}

export function defaultTuning(exposure: number): Tuning {
  return {
    quality: 'high',
    exposure,
    agxLook: 'mhc',
    lightmapScale: 1,
    envFloor: 1.25,
    floorGloss: 0.42,
    envShell: 0.12,
    envFixture: 0.65,
    envProps: 0.68,
    propLights: 1.0,
    propFill: 0.44,
    highlights: 1.15,
    emitterGain: 1.0,
    propEmissive: 0.72,
    emitterSpill: 0.55,
    bloomStrength: 0.06,
    bloomThreshold: 1.35,
    aoIntensity: 0,
    vignette: 0.22,
    atmosphere: true,
    mouseSensitivity: 1,
    lightmaps: true,
    contactShadows: true,
  }
}

const KEY = 'indoor-lookdev-viewer:tuning:v6'

export function loadTuning(fallback: Tuning): Tuning {
  try {
    const raw = window.localStorage.getItem(KEY)
    if (!raw) return fallback
    return { ...fallback, ...(JSON.parse(raw) as Partial<Tuning>) }
  } catch {
    return fallback
  }
}

export function saveTuning(value: Tuning): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(value))
  } catch {
    // 저장소를 못 쓰는 환경(사생활 보호 창 등)에서는 저장하지 않습니다
  }
}
