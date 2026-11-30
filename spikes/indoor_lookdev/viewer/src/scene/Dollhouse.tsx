/**
 * 전체 보기: 45° 댐핑 궤도(원근) 또는 2D 직교 탑뷰. 천장 계열 노드는 Venue에서 숨깁니다.
 * 탑뷰는 화면 위쪽이 venue +y(Three.js -z)가 되도록 남쪽에서 거의 수직으로 내려다봅니다.
 */

import { MapControls, OrbitControls, OrthographicCamera } from '@react-three/drei'
import { useThree } from '@react-three/fiber'
import { useLayoutEffect, useMemo } from 'react'
import * as THREE from 'three'

import { toThree, type ViewerConfig } from '../data.ts'

export type DollView = 'orbit' | 'top'

export function Dollhouse({ config, view, autoRotate = false }: { config: ViewerConfig; view: DollView; autoRotate?: boolean }) {
  const [cx, cy] = config.dollhouse.center
  const [w, h] = config.dollhouse.size
  const target = useMemo(() => toThree(cx, cy, 0), [cx, cy])
  return view === 'top' ? <TopView target={target} w={w} h={h} /> : <OrbitView target={target} w={w} h={h} autoRotate={autoRotate} />
}

function OrbitView({ target, w, h, autoRotate }: { target: [number, number, number]; w: number; h: number; autoRotate: boolean }) {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera
  const radius = (Math.max(w, h) / 2 / Math.tan(THREE.MathUtils.degToRad(20))) * 1.3
  useLayoutEffect(() => {
    if (!camera.isPerspectiveCamera) return
    camera.fov = 40
    camera.near = 0.1
    camera.updateProjectionMatrix()
    const polar = Math.PI / 4
    const azimuth = Math.PI * 0.2 // 남동쪽(+x, venue -y)에서 바라봄
    camera.position.set(target[0] + radius * Math.sin(polar) * Math.sin(azimuth), radius * Math.cos(polar), target[2] + radius * Math.sin(polar) * Math.cos(azimuth))
    camera.lookAt(...target)
  }, [camera, radius, target])
  return (
    <OrbitControls
      makeDefault
      target={target}
      enableDamping
      dampingFactor={0.07}
      autoRotate={autoRotate}
      autoRotateSpeed={0.55}
      minDistance={5}
      maxDistance={radius * 2.2}
      minPolarAngle={0.12}
      maxPolarAngle={1.4}
    />
  )
}

function TopView({ target, w, h }: { target: [number, number, number]; w: number; h: number }) {
  const size = useThree((s) => s.size)
  const zoom = Math.min(size.width / (w + 2), size.height / (h + 2)) * 0.95
  return (
    <>
      <OrthographicCamera makeDefault position={[target[0], 60, target[2] + 0.001]} zoom={zoom} near={0.1} far={200} />
      <MapControls makeDefault target={target} enableRotate={false} enableDamping dampingFactor={0.12} minZoom={zoom * 0.6} maxZoom={zoom * 10} />
    </>
  )
}
