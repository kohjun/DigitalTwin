/**
 * 공간 공기감 연출(고화질 모드 · 1·3인칭 전용, 돌하우스에서는 숨김):
 * 1. 실내 지수 안개(FogExp2): 25 m 홀의 원근 깊이감과 라운지 무드 강화
 * 2. 볼류메트릭 라이트 콘(단일 병합 메시): 실제 천장 펜던트·샹들리에·파란 LED·주요 스폿 아래로
 *    프레넬·수직 감쇠되는 은은한 빛기둥을 얹습니다(드로우콜 1, skipAO).
 * 3. 부유 미세 먼지 입자(Points): 조명 아래를 아주 천천히 떠다니는 라운지 공기 입자.
 */

import { useFrame } from '@react-three/fiber'
import { memo, useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

import { toThree, type Emitter, type ViewerConfig } from '../data.ts'
import { STATIC_LAYER } from './Venue.tsx'

interface AtmosphereProps {
  config: ViewerConfig
  enabled: boolean
  dollhouse: boolean
}

interface BeamSpec {
  pos: [number, number, number]
  topRadius: number
  bottomRadius: number
  height: number
  color: THREE.Color
  opacity: number
}

/** 실제 기구 위치에서 과하지 않은 대표 광원만 선별해 빛기둥을 구성합니다 */
function pickBeams(emitters: Emitter[]): BeamSpec[] {
  const out: BeamSpec[] = []
  const edisons = emitters.filter((e) => e.kind === 'edison')
  const globes = emitters.filter((e) => e.kind === 'globe')
  const chandeliers = emitters.filter((e) => e.kind === 'chandelier')
  const blueLeds = emitters.filter((e) => e.kind === 'led_blue')
  const spots = emitters.filter((e) => e.kind === 'spot')

  for (const e of chandeliers) {
    out.push({
      pos: toThree(e.pos[0], e.pos[1], e.pos[2]),
      topRadius: 0.22,
      bottomRadius: 1.45,
      height: Math.min(2.1, Math.max(1.1, e.pos[2] - 0.6)),
      color: new THREE.Color('#ffb86c'),
      opacity: 0.02,
    })
  }

  for (const e of globes) {
    out.push({
      pos: toThree(e.pos[0], e.pos[1], e.pos[2]),
      topRadius: 0.11,
      bottomRadius: 0.92,
      height: Math.min(1.9, Math.max(1.0, e.pos[2] - 0.7)),
      color: new THREE.Color('#ffcb91'),
      opacity: 0.015,
    })
  }

  // 바 상단 에디슨 펜던트는 2개마다 하나씩 부드럽게 겹쳐 과포화 방지
  edisons.forEach((e, idx) => {
    if (idx % 2 !== 0) return
    out.push({
      pos: toThree(e.pos[0], e.pos[1], e.pos[2]),
      topRadius: 0.08,
      bottomRadius: 0.72,
      height: Math.min(1.45, Math.max(0.85, e.pos[2] - 1.0)),
      color: new THREE.Color('#ffa64d'),
      opacity: 0.016,
    })
  })

  // 파란 LED 장식등은 간격을 두고 은은한 블루 헤이즈만 연출
  blueLeds.forEach((e, idx) => {
    if (idx % 3 !== 0) return
    out.push({
      pos: toThree(e.pos[0], e.pos[1], e.pos[2]),
      topRadius: 0.08,
      bottomRadius: 0.8,
      height: Math.min(1.9, Math.max(1.1, e.pos[2] - 0.6)),
      color: new THREE.Color('#3b5eff'),
      opacity: 0.014,
    })
  })

  // 트랙 스폿 중 대표 6개만 균등 간격으로 선별
  const step = Math.max(1, Math.floor(spots.length / 6))
  for (let i = 0; i < spots.length; i += step) {
    const e = spots[i]
    out.push({
      pos: toThree(e.pos[0], e.pos[1], e.pos[2]),
      topRadius: 0.1,
      bottomRadius: 1.05,
      height: Math.min(2.1, Math.max(1.2, e.pos[2] - 0.55)),
      color: new THREE.Color(e.color || '#ffb266'),
      opacity: 0.012,
    })
  }

  return out
}

function buildBeamsGeometry(specs: BeamSpec[]): THREE.BufferGeometry | null {
  if (!specs.length) return null
  const parts = specs.map((b) => {
    const geom = new THREE.CylinderGeometry(b.topRadius, b.bottomRadius, b.height, 20, 1, true)
    // 원기둥 상단이 기구 위치에 오도록 아래로 절반 이동
    geom.translate(b.pos[0], b.pos[1] - b.height / 2, b.pos[2])
    const count = geom.attributes.position.count
    const colors = new Float32Array(count * 3)
    const r = b.color.r * b.opacity
    const g = b.color.g * b.opacity
    const bl = b.color.b * b.opacity
    for (let i = 0; i < colors.length; i += 3) {
      colors[i] = r
      colors[i + 1] = g
      colors[i + 2] = bl
    }
    geom.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    return geom
  })
  const merged = mergeGeometries(parts, false)
  for (const p of parts) p.dispose()
  return merged
}

const VolumetricBeams = memo(function VolumetricBeams({ config }: { config: ViewerConfig }) {
  const geometry = useMemo(() => buildBeamsGeometry(pickBeams(config.env_emitters)), [config])
  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
        vertexShader: /* glsl */ `
          attribute vec3 color;
          varying vec2 vUv;
          varying vec3 vColor;
          varying vec3 vNormalView;
          varying vec3 vViewDir;
          void main() {
            vUv = uv;
            vColor = color;
            vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
            vNormalView = normalize(normalMatrix * normal);
            vViewDir = normalize(-mvPos.xyz);
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: /* glsl */ `
          varying vec2 vUv;
          varying vec3 vColor;
          varying vec3 vNormalView;
          varying vec3 vViewDir;
          void main() {
            // 상단(1.0) 기구 근처에서 부드럽게 시작해 하단(0.0)으로 갈수록 자연스럽게 사라짐
            float vertical = smoothstep(0.0, 0.72, vUv.y) * smoothstep(1.0, 0.86, vUv.y);
            // 실루엣 모서리에서 부드럽게 페이드(프레넬)
            float facing = abs(dot(normalize(vNormalView), normalize(vViewDir)));
            float edge = pow(facing, 1.7);
            // 아주 가까워지면 카메라 앞을 가리지 않게 감쇠
            vec3 col = vColor * vertical * edge;
            gl_FragColor = vec4(col, 1.0);
          }
        `,
      }),
    [],
  )

  useEffect(() => {
    return () => {
      geometry?.dispose()
      material.dispose()
    }
  }, [geometry, material])

  if (!geometry) return null
  return <mesh name="volumetric_beams" geometry={geometry} material={material} renderOrder={3} layers={STATIC_LAYER} userData={{ skipAO: true }} frustumCulled={false} />
})

const DUST_COUNT = 160

const DustMotes = memo(function DustMotes({ config }: { config: ViewerConfig }) {
  const matRef = useRef<THREE.ShaderMaterial>(null)
  const geometry = useMemo(() => {
    const [minX, minY] = config.bounds.min
    const [maxX, maxY] = config.bounds.max
    const positions = new Float32Array(DUST_COUNT * 3)
    const phases = new Float32Array(DUST_COUNT)
    const scales = new Float32Array(DUST_COUNT)
    const colors = new Float32Array(DUST_COUNT * 3)
    const warm = new THREE.Color('#ffcf99')
    const cool = new THREE.Color('#7a9bff')
    // 결정론적 의사 난수(재현성 유지)
    let seed = 4219
    const rand = () => {
      seed = (seed * 16807) % 2147483647
      return (seed - 1) / 2147483646
    }
    for (let i = 0; i < DUST_COUNT; i++) {
      const vx = minX + 1.0 + rand() * Math.max(1, maxX - minX - 2.0)
      const vy = minY + 1.0 + rand() * Math.max(1, maxY - minY - 2.0)
      const vh = 0.7 + rand() * 2.3
      const [tx, ty, tz] = toThree(vx, vy, vh)
      positions[i * 3] = tx
      positions[i * 3 + 1] = ty
      positions[i * 3 + 2] = tz
      phases[i] = rand() * Math.PI * 2
      scales[i] = 0.6 + rand() * 1.1
      const c = rand() > 0.22 ? warm : cool
      colors[i * 3] = c.r
      colors[i * 3 + 1] = c.g
      colors[i * 3 + 2] = c.b
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    g.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1))
    g.setAttribute('aScale', new THREE.BufferAttribute(scales, 1))
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    return g
  }, [config])

  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
        uniforms: { uTime: { value: 0 } },
        vertexShader: /* glsl */ `
          attribute float aPhase;
          attribute float aScale;
          attribute vec3 color;
          uniform float uTime;
          varying vec3 vColor;
          varying float vAlpha;
          void main() {
            vec3 pos = position;
            pos.x += sin(uTime * 0.22 + aPhase) * 0.18;
            pos.y += sin(uTime * 0.16 + aPhase * 1.7) * 0.12;
            pos.z += cos(uTime * 0.19 + aPhase * 0.8) * 0.18;
            vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
            float dist = max(0.8, -mvPos.z);
            gl_PointSize = clamp((18.0 * aScale) / dist, 1.5, 5.5);
            vColor = color;
            vAlpha = smoothstep(14.0, 2.5, dist) * smoothstep(0.6, 1.8, dist) * (0.14 + 0.1 * sin(uTime * 0.7 + aPhase * 3.0));
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: /* glsl */ `
          varying vec3 vColor;
          varying float vAlpha;
          void main() {
            float d = length(gl_PointCoord - 0.5);
            if (d > 0.5) discard;
            float soft = pow(1.0 - d * 2.0, 2.2);
            gl_FragColor = vec4(vColor * soft * vAlpha, 1.0);
          }
        `,
      }),
    [],
  )

  useEffect(() => {
    return () => {
      geometry.dispose()
      material.dispose()
    }
  }, [geometry, material])

  useFrame((_, delta) => {
    if (matRef.current) matRef.current.uniforms.uTime.value = (matRef.current.uniforms.uTime.value as number) + Math.min(delta, 0.1)
  })

  return <points name="dust_motes" geometry={geometry} material={material} ref={(p) => { if (p) matRef.current = p.material as THREE.ShaderMaterial }} renderOrder={4} layers={STATIC_LAYER} userData={{ skipAO: true }} />
})

export function Atmosphere({ config, enabled, dollhouse }: AtmosphereProps) {
  if (!enabled || dollhouse) return null
  return (
    <>
      <fogExp2 attach="fog" args={['#030202', 0.0055]} />
      <VolumetricBeams config={config} />
      <DustMotes config={config} />
    </>
  )
}
