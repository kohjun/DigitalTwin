/**
 * 최적화된 고화질 시네마틱 후처리 파이프라인(Three.js 내장 EffectComposer).
 *
 * 성능 최적화 포인트:
 * - 기본 고화질은 1× 씬 지오메트리 패스만 수행(Cycles 라이트맵 + 1회 베이크 ContactShadows로 접지 음영 확보).
 * - UnrealBloomPass는 1/2 해상도로 실행해 필레이트 75% 절감(블러 특성상 화질 손실 없음).
 * - HalfFloat MSAA를 2x로 제한해 노트북·내장 GPU 메모리 대역폭 부담 대폭 완화.
 * - 실시간 GTAOPass는 기본 꺼짐(aoIntensity = 0)이며, 설정에서 켰을 때만 1/2 해상도·경량 샘플로 지연 생성.
 */

import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'

interface PostProcessingProps {
  bloomStrength: number
  bloomThreshold: number
  aoIntensity: number
  vignette: number
  isTopView: boolean
}

const CinematicGradeShader = {
  name: 'CinematicGradeShader',
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uVignette: { value: 0.22 },
    uGrain: { value: 0.01 },
    uTime: { value: 0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uVignette;
    uniform float uGrain;
    uniform float uTime;
    varying vec2 vUv;

    float hash12(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    void main() {
      vec4 texel = texture2D(tDiffuse, vUv);
      vec3 col = texel.rgb;

      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      vec3 shadowTint = vec3(0.985, 0.99, 1.012);
      vec3 highlightTint = vec3(1.018, 1.004, 0.986);
      col *= mix(shadowTint, highlightTint, smoothstep(0.12, 0.72, luma));

      vec2 centered = (vUv - 0.5) * vec2(1.18, 1.0);
      float dist = length(centered);
      float vig = 1.0 - smoothstep(0.44, 1.08, dist) * uVignette;
      col *= vig;

      float noise = hash12(gl_FragCoord.xy + fract(uTime * 17.3) * 128.0) - 0.5;
      col += noise * uGrain * (0.45 + 0.55 * (1.0 - luma));

      gl_FragColor = vec4(clamp(col, 0.0, 1.0), texel.a);
    }
  `,
}

function shouldSkipAo(obj: THREE.Object3D): boolean {
  if (obj.userData?.skipAO) return true
  const mesh = obj as THREE.Mesh
  if (!mesh.isMesh) return false
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
  return mats.every((m) => !!m && m.transparent && !m.depthWrite)
}

function createGtaoPass(scene: THREE.Scene, camera: THREE.Camera, w: number, h: number): GTAOPass {
  const gtaoPass = new GTAOPass(scene, camera, Math.max(2, Math.floor(w * 0.5)), Math.max(2, Math.floor(h * 0.5)))
  gtaoPass.output = GTAOPass.OUTPUT.Default
  gtaoPass.updateGtaoMaterial({
    radius: 0.4,
    distanceExponent: 1.6,
    thickness: 0.65,
    scale: 1.0,
    samples: 6,
    distanceFallOff: 0.85,
  })
  gtaoPass.updatePdMaterial({
    lumaPhi: 8,
    depthPhi: 2,
    normalPhi: 3,
    radius: 3,
    rings: 1,
    samples: 4,
  })
  const origOverride = (gtaoPass as unknown as { _overrideVisibility: () => void })._overrideVisibility.bind(gtaoPass)
  ;(gtaoPass as unknown as { _overrideVisibility: () => void })._overrideVisibility = () => {
    origOverride()
    const cache = (gtaoPass as unknown as { _visibilityCache: THREE.Object3D[] })._visibilityCache
    scene.traverse((obj) => {
      if (obj.visible && shouldSkipAo(obj)) {
        obj.visible = false
        cache.push(obj)
      }
    })
  }
  return gtaoPass
}

export function PostProcessing({ bloomStrength, bloomThreshold, aoIntensity, vignette, isTopView }: PostProcessingProps) {
  const { gl, scene, camera, size } = useThree()
  const gtaoRef = useRef<GTAOPass | null>(null)

  const pipeline = useMemo(() => {
    const dpr = gl.getPixelRatio()
    const w = Math.max(2, Math.floor(size.width * dpr))
    const h = Math.max(2, Math.floor(size.height * dpr))
    // 2x MSAA로 대역폭을 절반으로 줄이면서 계단 현상 방지
    const maxSamples = gl.capabilities.isWebGL2 ? Math.min(2, gl.capabilities.maxSamples) : 0

    const target = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType,
      samples: maxSamples,
    })
    const composer = new EffectComposer(gl, target)
    composer.setPixelRatio(1)
    composer.setSize(w, h)

    const renderPass = new RenderPass(scene, camera)
    composer.addPass(renderPass)

    // Bloom은 1/2 해상도로 실행해 픽셀 처리량을 1/4로 절감
    const bloomPass = new UnrealBloomPass(new THREE.Vector2(Math.max(2, Math.floor(w * 0.5)), Math.max(2, Math.floor(h * 0.5))), bloomStrength, 0.22, bloomThreshold)
    composer.addPass(bloomPass)

    const outputPass = new OutputPass()
    composer.addPass(outputPass)

    const gradePass = new ShaderPass(CinematicGradeShader)
    composer.addPass(gradePass)

    return { composer, target, renderPass, bloomPass, outputPass, gradePass }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gl, scene])

  // 실시간 GTAO는 사용자가 설정에서 켰을 때(> 0.01)만 지연 생성해 기본 고화질 FPS 유지
  useEffect(() => {
    const wantAo = aoIntensity > 0.01 && !isTopView
    if (wantAo && !gtaoRef.current) {
      const dpr = gl.getPixelRatio()
      const w = Math.max(2, Math.floor(size.width * dpr))
      const h = Math.max(2, Math.floor(size.height * dpr))
      const gtao = createGtaoPass(scene, camera, w, h)
      gtao.blendIntensity = aoIntensity
      pipeline.composer.insertPass(gtao, 1)
      gtaoRef.current = gtao
    } else if (gtaoRef.current) {
      gtaoRef.current.blendIntensity = aoIntensity
      gtaoRef.current.enabled = wantAo
    }
  }, [pipeline, gl, scene, camera, size.width, size.height, aoIntensity, isTopView])

  useEffect(() => {
    const dpr = gl.getPixelRatio()
    const w = Math.max(2, Math.floor(size.width * dpr))
    const h = Math.max(2, Math.floor(size.height * dpr))
    pipeline.composer.setSize(w, h)
    pipeline.bloomPass.setSize(Math.max(2, Math.floor(w * 0.5)), Math.max(2, Math.floor(h * 0.5)))
    if (gtaoRef.current) gtaoRef.current.setSize(Math.max(2, Math.floor(w * 0.5)), Math.max(2, Math.floor(h * 0.5)))
  }, [pipeline, gl, size.width, size.height])

  useEffect(() => {
    pipeline.bloomPass.strength = bloomStrength
    pipeline.bloomPass.threshold = bloomThreshold
    pipeline.bloomPass.enabled = bloomStrength > 0.005
  }, [pipeline, bloomStrength, bloomThreshold])

  useEffect(() => {
    pipeline.gradePass.uniforms.uVignette.value = isTopView ? 0 : vignette
  }, [pipeline, vignette, isTopView])

  useEffect(() => {
    return () => {
      gtaoRef.current?.dispose()
      gtaoRef.current = null
      pipeline.bloomPass.dispose()
      pipeline.outputPass.dispose()
      pipeline.gradePass.dispose()
      pipeline.composer.dispose()
      pipeline.target.dispose()
    }
  }, [pipeline])

  useFrame((state, delta) => {
    const cam = state.camera
    pipeline.renderPass.camera = cam
    const gtao = gtaoRef.current
    if (gtao) {
      if (gtao.camera !== cam) {
        gtao.camera = cam
        const persp = (cam as THREE.PerspectiveCamera).isPerspectiveCamera ? 1 : 0
        if (gtao.gtaoMaterial.defines.PERSPECTIVE_CAMERA !== persp) {
          gtao.gtaoMaterial.defines.PERSPECTIVE_CAMERA = persp
          gtao.gtaoMaterial.needsUpdate = true
        }
      }
      gtao.enabled = aoIntensity > 0.01 && !isTopView && !!(cam as THREE.PerspectiveCamera).isPerspectiveCamera
    }
    pipeline.gradePass.uniforms.uTime.value = (pipeline.gradePass.uniforms.uTime.value as number) + delta
    pipeline.composer.render(delta)
  }, 1)

  return null
}
