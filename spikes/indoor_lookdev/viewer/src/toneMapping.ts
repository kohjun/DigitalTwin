/**
 * Blender "AgX - Medium High Contrast" 룩 근사.
 *
 * Blender 4.3 OCIO 설정에서 이 룩은 AgX Log(lg2 할당 -12.47393 ~ +12.526, 25스톱) 공간의
 * GradingPrimaryTransform(log, contrast 1.2, pivot -0.2)입니다. pivot -0.2는 정규화 값 0.4이고
 * 0.4 × 25 - 12.47 = -2.47 = log2(0.18)이므로, 결국 "중간 회색(0.18) 기준으로 스톱 간격을 1.2배"입니다.
 * three.js AgXToneMapping을 그대로 복사해 log2 직후에 이 대비만 넣고 CustomToneMapping으로 등록합니다.
 * (기본 곡선은 three 쪽 다항식 근사라 Blender LUT와 완전히 같지는 않습니다.)
 */

import * as THREE from 'three'

export type AgxLook = 'mhc' | 'base'

export const MHC_CONTRAST = 1.2
const STUB = 'vec3 CustomToneMapping( vec3 color ) { return color; }'
const HEAD = 'vec3 AgXToneMapping( vec3 color ) {'
const LOG = 'color = log2( color );'

let installed: boolean | null = null

/** 한 번만 설치합니다. 셰이더 청크 모양이 달라 설치하지 못하면 false(그때는 기본 AgX를 씁니다). */
export function installAgxMediumHighContrast(): boolean {
  if (installed !== null) return installed
  const chunk = THREE.ShaderChunk.tonemapping_pars_fragment
  const start = chunk.indexOf(HEAD)
  const end = start >= 0 ? chunk.indexOf('\n}\n', start) : -1
  if (!chunk.includes(STUB) || start < 0 || end < 0) {
    console.warn('[viewer] three AgX 셰이더 청크가 예상과 달라 Medium High Contrast 룩을 설치하지 못했습니다')
    installed = false
    return installed
  }
  const agx = chunk.slice(start, end + 3)
  const custom = agx
    .replace('vec3 AgXToneMapping( vec3 color )', 'vec3 CustomToneMapping( vec3 color )')
    .replace(LOG, `${LOG}\n\tcolor = ( color - log2( 0.18 ) ) * ${MHC_CONTRAST.toFixed(3)} + log2( 0.18 ); // Blender AgX Medium High Contrast`)
  if (custom === agx || !custom.includes('CustomToneMapping')) {
    installed = false
    return installed
  }
  THREE.ShaderChunk.tonemapping_pars_fragment = `${chunk.replace(STUB, '')}\n${custom}`
  installed = true
  return installed
}

export function toneMappingFor(look: AgxLook): THREE.ToneMapping {
  return look === 'mhc' && installAgxMediumHighContrast() ? THREE.CustomToneMapping : THREE.AgXToneMapping
}
