/** 브라우저에서 톤을 눈으로 맞추기 위한 조절값. localStorage에 저장하고, 복사 버튼으로 JSON을 넘길 수 있습니다. */

import type { AgxLook } from './toneMapping.ts'

export interface Tuning {
  /** renderer.toneMappingExposure (AgX). 기본값은 manifest.three.toneMappingExposure */
  exposure: number
  /** 'mhc' = AgX + Blender Medium High Contrast 대비(LookDev와 같은 룩), 'base' = THREE.AgXToneMapping 그대로 */
  agxLook: AgxLook
  /** manifest lightMapIntensity(= π / scale)에 곱하는 배율 */
  lightmapScale: number
  /** 정적 바닥(floor_*) 반사 세기. 구운 메시는 환경광 난반사를 끄고 반사(스페큘러)만 받습니다 */
  envFloor: number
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
  /** 마우스 시점 회전 감도 배율(포인터 락·드래그 공통) */
  mouseSensitivity: number
  lightmaps: boolean
  contactShadows: boolean
}

export function defaultTuning(exposure: number): Tuning {
  return {
    exposure,
    agxLook: 'mhc',
    lightmapScale: 1,
    envFloor: 0.8,
    envShell: 0.12,
    envFixture: 0.5,
    envProps: 0.6,
    propLights: 1,
    propFill: 0.5,
    highlights: 0.7,
    emitterGain: 1,
    propEmissive: 1,
    emitterSpill: 1,
    mouseSensitivity: 1,
    lightmaps: true,
    contactShadows: true,
  }
}

const KEY = 'indoor-lookdev-viewer:tuning:v2'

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
