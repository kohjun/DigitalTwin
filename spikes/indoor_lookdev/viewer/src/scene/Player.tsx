/**
 * 1인칭·3인칭 이동, 부드러운 시점 글라이드, 회의용 자동 시네마틱 투어, 카메라 제어.
 * 위치·방향은 venue 좌표(x, y, 방위 = +x에서 반시계 라디안)로 들고,
 * 그릴 때만 Three.js (x, 높이, -y)로 바꿉니다. 충돌은 collision.ts(원 반경 0.35 m)로 처리합니다.
 */

import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useImperativeHandle, useMemo, useRef, type Ref } from 'react'
import * as THREE from 'three'

import { DEFAULT_RADIUS, moveCircle, teleport, type CollisionWorld, type Vec2 } from '../collision.ts'
import { headingToYaw, type ViewerConfig } from '../data.ts'
import { attachKeyboard, axis, pressed } from '../input.ts'
import { requestLook } from '../pointerLock.ts'
import { STATIC_LAYER } from './Venue.tsx'

export type Mode = 'fp' | 'tp' | 'dollhouse'

export const EYE_HEIGHT_M = 1.65
export const AVATAR_HEIGHT_M = 1.75
const PIVOT_HEIGHT_M = 1.5
const ARM_MIN = 2.5
const ARM_MAX = 3.0
const ARM_PADDING = 0.25
const WALK = 1.5
const RUN = 3.0
const LOCK_SENS = 0.0022
const DRAG_SENS = 0.0042
const MAX_MOUSE_STEP_PX = 300
const CLICK_MAX_PX = 6
const CLICK_MAX_MS = 400
const RAY_OFFSETS = [
  [0, 0],
  [0.2, 0],
  [-0.2, 0],
  [0, 0.15],
  [0, -0.15],
] as const
const CRANE_STEPS = [0.35, 0.7, 1.0]

export interface PlayerApi {
  teleport: (pos: Vec2, heading: number, pitch?: number) => boolean
  glideTo: (pos: Vec2, heading: number, pitch?: number, duration?: number) => boolean
  respawn: (smooth?: boolean) => void
}

export interface PlayerStatus {
  x: number
  y: number
  heading: number
  arm: number
  fps: number
  calls: number
  triangles: number
  dpr: number
  width: number
  height: number
}

interface PlayerProps {
  mode: Mode
  world: CollisionWorld
  config: ViewerConfig
  colliders: THREE.Mesh[]
  status: { current: PlayerStatus }
  sensitivity: number
  tourActive: boolean
  onStopTour?: () => void
  onTourStopChange?: (index: number) => void
  ref?: Ref<PlayerApi>
}

interface GlideState {
  fromX: number
  fromY: number
  fromHeading: number
  fromPitch: number
  toX: number
  toY: number
  toHeading: number
  toPitch: number
  elapsed: number
  duration: number
}

interface TourStop {
  /** -1 = 입구(스폰), 0..N-1 = config.viewpoints 인덱스 */
  viewpointIndex: number
  x: number
  y: number
  heading: number
  pitch: number
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)

export function Player({ mode, world, config, colliders, status, sensitivity, tourActive, onStopTour, onTourStopChange, ref }: PlayerProps) {
  const { camera, gl } = useThree()
  const sens = useRef(sensitivity)
  sens.current = sensitivity
  const tourRef = useRef(tourActive)
  tourRef.current = tourActive
  const stopTourRef = useRef(onStopTour)
  stopTourRef.current = onStopTour
  const tourIndexCbRef = useRef(onTourStopChange)
  tourIndexCbRef.current = onTourStopChange

  const spawnHeading = (config.spawn.heading_deg * Math.PI) / 180
  const spawn = useMemo(() => teleport(world, { x: config.spawn.pos[0], y: config.spawn.pos[1] }) ?? { x: config.spawn.pos[0], y: config.spawn.pos[1] }, [world, config])

  const tourStops = useMemo<TourStop[]>(() => {
    const stops: TourStop[] = [{ viewpointIndex: -1, x: spawn.x, y: spawn.y, heading: spawnHeading, pitch: -0.04 }]
    config.viewpoints.forEach((vp, index) => {
      const safe = teleport(world, { x: vp.pos[0], y: vp.pos[1] }, DEFAULT_RADIUS) ?? { x: vp.pos[0], y: vp.pos[1] }
      const heading = Math.atan2(vp.target[1] - vp.pos[1], vp.target[0] - vp.pos[0])
      const pitch = clamp(Math.atan2(vp.target[2] - EYE_HEIGHT_M, Math.hypot(vp.target[0] - vp.pos[0], vp.target[1] - vp.pos[1])), -0.8, 0.5)
      stops.push({ viewpointIndex: index, x: safe.x, y: safe.y, heading, pitch })
    })
    return stops
  }, [world, config, spawn, spawnHeading])

  const s = useRef({
    x: spawn.x,
    y: spawn.y,
    heading: spawnHeading,
    pitch: -0.04,
    camHeading: spawnHeading,
    camPitch: -0.3,
    avatarHeading: spawnHeading,
    vx: 0,
    vy: 0,
    armTarget: 2.75,
    arm: 2.75,
    crane: 0,
    fps: 60,
  })
  const glide = useRef<GlideState | null>(null)
  const tourState = useRef({ stopIdx: 0, phase: 'hold' as 'glide' | 'hold', timer: 0, baseHeading: spawnHeading, basePitch: -0.04 })
  const avatar = useRef<THREE.Group>(null)
  const raycaster = useMemo(() => {
    const r = new THREE.Raycaster()
    r.layers.set(STATIC_LAYER)
    return r
  }, [])
  const prevMode = useRef<Mode>(mode)

  const startGlide = (pos: Vec2, heading: number, pitch = 0, duration = 1.05): boolean => {
    const p = teleport(world, pos, DEFAULT_RADIUS)
    if (!p) return false
    const st = s.current
    const curHeading = mode === 'tp' ? st.camHeading : st.heading
    const curPitch = mode === 'tp' ? st.camPitch : st.pitch
    glide.current = {
      fromX: st.x,
      fromY: st.y,
      fromHeading: curHeading,
      fromPitch: curPitch,
      toX: p.x,
      toY: p.y,
      toHeading: heading,
      toPitch: clamp(pitch, -1.2, 1.2),
      elapsed: 0,
      duration: Math.max(0.25, duration),
    }
    st.vx = 0
    st.vy = 0
    return true
  }

  useImperativeHandle(
    ref,
    () => ({
      teleport: (pos, heading, pitch = 0) => {
        const p = teleport(world, pos, DEFAULT_RADIUS)
        if (!p) return false
        glide.current = null
        Object.assign(s.current, { x: p.x, y: p.y, heading, pitch, camHeading: heading, avatarHeading: heading, vx: 0, vy: 0 })
        return true
      },
      glideTo: (pos, heading, pitch = 0, duration = 1.05) => startGlide(pos, heading, pitch, duration),
      respawn: (smooth = true) => {
        if (smooth) {
          startGlide(spawn, spawnHeading, -0.04, 0.95)
          return
        }
        glide.current = null
        Object.assign(s.current, { x: spawn.x, y: spawn.y, heading: spawnHeading, pitch: -0.04, camHeading: spawnHeading, camPitch: -0.3, avatarHeading: spawnHeading, vx: 0, vy: 0 })
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [world, spawn, spawnHeading, mode],
  )

  // 자동 투어 시작 시 첫 스톱(또는 다음 스톱)으로 부드럽게 전환
  useEffect(() => {
    if (!tourActive || mode === 'dollhouse') return
    const nextIdx = tourStops.length > 1 ? 1 : 0
    const target = tourStops[nextIdx]
    tourState.current = { stopIdx: nextIdx, phase: 'glide', timer: 0, baseHeading: target.heading, basePitch: target.pitch }
    startGlide({ x: target.x, y: target.y }, target.heading, target.pitch, 2.0)
    tourIndexCbRef.current?.(target.viewpointIndex)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tourActive, mode, tourStops])

  useEffect(() => attachKeyboard(), [])

  const frameStats = useRef({ calls: 0, triangles: 0 })
  useEffect(() => {
    gl.info.autoReset = false
    return () => {
      gl.info.autoReset = true
    }
  }, [gl])
  useFrame(() => {
    frameStats.current = { calls: gl.info.render.calls, triangles: gl.info.render.triangles }
    gl.info.reset()
  }, -1)

  useEffect(() => {
    const st = s.current
    if (mode === 'tp' && prevMode.current === 'fp') {
      st.camHeading = st.heading
      st.camPitch = -0.3
    } else if (mode === 'fp' && prevMode.current === 'tp') {
      st.heading = st.camHeading
      st.pitch = -0.04
    }
    prevMode.current = mode
    const cam = camera as THREE.PerspectiveCamera
    if (mode !== 'dollhouse' && cam.isPerspectiveCamera) {
      cam.fov = mode === 'fp' ? 68 : 60
      cam.near = 0.05
      cam.updateProjectionMatrix()
      cam.rotation.order = 'YXZ'
    }
  }, [mode, camera])

  // 마우스 제어: 클릭 → 포인터 락, 락 밖에서는 드래그 회전. 사용자 조작 시 글라이드·자동 투어 즉시 해제
  useEffect(() => {
    if (mode === 'dollhouse') return
    const el = gl.domElement
    let dragging = -1
    let press = { x: 0, y: 0, t: 0, moved: 0 }
    const interruptAuto = () => {
      glide.current = null
      if (tourRef.current) stopTourRef.current?.()
    }
    const rotate = (dx: number, dy: number) => {
      interruptAuto()
      const st = s.current
      if (mode === 'fp') {
        st.heading = wrap(st.heading - dx)
        st.pitch = clamp(st.pitch - dy, -1.35, 1.35)
      } else {
        st.camHeading = wrap(st.camHeading - dx)
        st.camPitch = clamp(st.camPitch - dy, -1.2, 0.35)
      }
    }
    const locked = () => document.pointerLockElement === el
    const down = (e: PointerEvent) => {
      if (locked() || (e.button !== 0 && e.button !== 2)) return
      dragging = e.pointerId
      press = { x: e.clientX, y: e.clientY, t: performance.now(), moved: 0 }
      try {
        el.setPointerCapture(e.pointerId)
      } catch {
        // ignore synthetic events
      }
    }
    const drag = (e: PointerEvent) => {
      if (locked() || dragging !== e.pointerId) return
      press.moved += Math.abs(e.movementX) + Math.abs(e.movementY)
      const k = DRAG_SENS * sens.current
      rotate(e.movementX * k, e.movementY * k)
    }
    const up = (e: PointerEvent) => {
      if (dragging !== e.pointerId) return
      dragging = -1
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId)
      const click = e.button === 0 && press.moved <= CLICK_MAX_PX && performance.now() - press.t <= CLICK_MAX_MS
      if (click) {
        interruptAuto()
        void requestLook(el)
      }
    }
    const look = (e: MouseEvent) => {
      if (!locked()) return
      if (Math.abs(e.movementX) > MAX_MOUSE_STEP_PX || Math.abs(e.movementY) > MAX_MOUSE_STEP_PX) return
      const k = LOCK_SENS * sens.current
      rotate(e.movementX * k, e.movementY * k)
    }
    const wheel = (e: WheelEvent) => {
      if (mode !== 'tp') return
      e.preventDefault()
      s.current.armTarget = clamp(s.current.armTarget + Math.sign(e.deltaY) * 0.1, ARM_MIN, ARM_MAX)
    }
    const menu = (e: Event) => e.preventDefault()
    el.addEventListener('pointerdown', down)
    el.addEventListener('pointermove', drag)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
    el.addEventListener('mousemove', look)
    el.addEventListener('wheel', wheel, { passive: false })
    el.addEventListener('contextmenu', menu)
    return () => {
      el.removeEventListener('pointerdown', down)
      el.removeEventListener('pointermove', drag)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      el.removeEventListener('mousemove', look)
      el.removeEventListener('wheel', wheel)
      el.removeEventListener('contextmenu', menu)
    }
  }, [mode, gl])

  const tmp = useMemo(() => ({ pivot: new THREE.Vector3(), look: new THREE.Vector3(), right: new THREE.Vector3(), end: new THREE.Vector3(), dir: new THREE.Vector3() }), [])
  const fpsWindow = useRef({ start: performance.now(), frames: 0 })

  useFrame((state, rawDt) => {
    const st = s.current
    const dt = Math.min(rawDt, 0.25)
    const fw = fpsWindow.current
    fw.frames++
    const now = performance.now()
    if (now - fw.start >= 500) {
      st.fps = (fw.frames * 1000) / (now - fw.start)
      fw.start = now
      fw.frames = 0
    }
    state.camera.layers.enable(STATIC_LAYER)
    if (avatar.current) {
      avatar.current.visible = mode !== 'fp'
      avatar.current.position.set(st.x, 0, -st.y)
      avatar.current.rotation.y = headingToYaw(st.avatarHeading)
    }
    const canvasEl = state.gl.domElement
    status.current = {
      x: st.x,
      y: st.y,
      heading: mode === 'tp' ? st.camHeading : st.heading,
      arm: st.arm,
      fps: st.fps,
      ...frameStats.current,
      dpr: state.gl.getPixelRatio(),
      width: canvasEl.width,
      height: canvasEl.height,
    }
    if (mode === 'dollhouse') return

    const fwd = axis(['KeyW', 'ArrowUp'], ['KeyS', 'ArrowDown'])
    const strafe = axis(['KeyD', 'ArrowRight'], ['KeyA', 'ArrowLeft'])
    if (fwd !== 0 || strafe !== 0) {
      glide.current = null
      if (tourRef.current) stopTourRef.current?.()
    }

    // 부드러운 카메라 글라이드 처리
    if (glide.current) {
      const g = glide.current
      g.elapsed += dt
      const t = clamp(g.elapsed / g.duration, 0, 1)
      const e = easeInOutCubic(t)
      st.x = g.fromX + (g.toX - g.fromX) * e
      st.y = g.fromY + (g.toY - g.fromY) * e
      const h = wrap(g.fromHeading + wrap(g.toHeading - g.fromHeading) * e)
      const p = g.fromPitch + (g.toPitch - g.fromPitch) * e
      st.heading = h
      st.pitch = p
      st.camHeading = h
      st.avatarHeading = h
      if (t >= 1) {
        glide.current = null
        if (tourRef.current) {
          tourState.current.phase = 'hold'
          tourState.current.timer = 0
          tourState.current.baseHeading = h
          tourState.current.basePitch = p
        }
      }
    } else if (tourRef.current && tourStops.length > 0) {
      // 자동 투어 정지 구간: 부드러운 좌우 시선 팬(약 ±11°) 후 다음 시점으로 이동
      const ts = tourState.current
      ts.timer += dt
      const holdDuration = 4.6
      const pan = Math.sin((ts.timer / holdDuration) * Math.PI * 2) * 0.19
      const breathe = Math.sin((ts.timer / holdDuration) * Math.PI) * 0.02
      st.heading = wrap(ts.baseHeading + pan)
      st.pitch = clamp(ts.basePitch + breathe, -1.2, 1.2)
      st.camHeading = st.heading
      if (ts.timer >= holdDuration) {
        const nextIdx = (ts.stopIdx + 1) % tourStops.length
        const next = tourStops[nextIdx]
        ts.stopIdx = nextIdx
        ts.phase = 'glide'
        ts.timer = 0
        ts.baseHeading = next.heading
        ts.basePitch = next.pitch
        startGlide({ x: next.x, y: next.y }, next.heading, next.pitch, 2.2)
        tourIndexCbRef.current?.(next.viewpointIndex)
      }
    } else {
      // 일반 키보드 보행 이동
      const basis = mode === 'fp' ? st.heading : st.camHeading
      let wx = Math.cos(basis) * fwd + Math.sin(basis) * strafe
      let wy = Math.sin(basis) * fwd - Math.cos(basis) * strafe
      const wl = Math.hypot(wx, wy)
      if (wl > 1) {
        wx /= wl
        wy /= wl
      }
      const speed = pressed.has('ShiftLeft') || pressed.has('ShiftRight') ? RUN : WALK
      const k = 1 - Math.exp(-dt * 12)
      st.vx += (wx * speed - st.vx) * k
      st.vy += (wy * speed - st.vy) * k
      if (Math.hypot(st.vx, st.vy) > 1e-3) {
        const r = moveCircle(world, { x: st.x, y: st.y }, { x: st.vx * dt, y: st.vy * dt })
        if (r.hit && dt > 0) {
          st.vx = (r.x - st.x) / dt
          st.vy = (r.y - st.y) / dt
        }
        st.x = r.x
        st.y = r.y
        if (wl > 0.1) {
          const target = Math.atan2(wy, wx)
          st.avatarHeading = wrap(st.avatarHeading + wrap(target - st.avatarHeading) * (1 - Math.exp(-dt * 10)))
        }
      }
    }

    const cam = state.camera
    if (mode === 'fp') {
      cam.position.set(st.x, EYE_HEIGHT_M, -st.y)
      cam.rotation.set(st.pitch, headingToYaw(st.heading), 0, 'YXZ')
      return
    }

    // 3인칭 스프링 암
    const { pivot, look, right, end, dir } = tmp
    pivot.set(st.x, PIVOT_HEIGHT_M, -st.y)
    right.set(Math.sin(st.camHeading), 0, Math.cos(st.camHeading))
    const armFor = (pitch: number) => {
      look.set(Math.cos(pitch) * Math.cos(st.camHeading), Math.sin(pitch), -Math.cos(pitch) * Math.sin(st.camHeading))
      let allowed = st.armTarget
      for (const [ox, oy] of RAY_OFFSETS) {
        end.copy(pivot).addScaledVector(look, -st.armTarget).addScaledVector(right, ox)
        end.y += oy
        dir.subVectors(end, pivot)
        const len = dir.length()
        dir.divideScalar(len)
        raycaster.set(pivot, dir)
        raycaster.far = len + ARM_PADDING
        const hit = raycaster.intersectObjects(colliders, false)[0]
        if (hit) allowed = Math.min(allowed, (hit.distance / len) * st.armTarget - ARM_PADDING)
      }
      return Math.max(0.3, allowed)
    }
    let crane = 0
    let allowed = armFor(st.camPitch)
    if (allowed < st.armTarget * 0.6) {
      for (const extra of CRANE_STEPS) {
        const pitch = Math.max(-1.3, st.camPitch - extra)
        const a = armFor(pitch)
        if (a > allowed + 0.2) {
          allowed = a
          crane = st.camPitch - pitch
        }
      }
    }
    st.crane += (crane - st.crane) * (1 - Math.exp(-dt * 6))
    const pitch = st.camPitch - st.crane
    allowed = Math.min(allowed, armFor(pitch))
    st.arm = allowed < st.arm ? allowed : st.arm + (allowed - st.arm) * (1 - Math.exp(-dt * 4))
    cam.position.copy(pivot).addScaledVector(look, -st.arm)
    cam.rotation.set(pitch, headingToYaw(st.camHeading), 0, 'YXZ')
    const fade = clamp((st.arm - 0.45) / 0.6, 0.2, 1)
    avatar.current?.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined
      if (m && 'opacity' in m && o.userData.fade) m.opacity = fade
    })
  })

  return <Avatar ref={avatar} />
}

function blobTexture(): THREE.Texture {
  const c = document.createElement('canvas')
  c.width = c.height = 64
  const g = c.getContext('2d')
  if (g) {
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32)
    grad.addColorStop(0, 'rgba(0,0,0,0.72)')
    grad.addColorStop(0.65, 'rgba(0,0,0,0.22)')
    grad.addColorStop(1, 'rgba(0,0,0,0)')
    g.fillStyle = grad
    g.fillRect(0, 0, 64, 64)
  }
  return new THREE.CanvasTexture(c)
}

/** 건축 프레젠테이션용 1.75 m 실루엣 아바타(샴페인 브론즈 매트 마감 + 은은한 바닥 링). */
function Avatar({ ref }: { ref: Ref<THREE.Group> }) {
  const blob = useMemo(blobTexture, [])
  const setLayer = (o: THREE.Object3D | null) => o?.layers.set(STATIC_LAYER)
  return (
    <group ref={ref}>
      {/* 하체(테이퍼 실루엣) */}
      <mesh ref={setLayer} position={[0, 0.46, 0]} userData={{ fade: true }}>
        <cylinderGeometry args={[0.145, 0.095, 0.88, 24]} />
        <meshStandardMaterial color="#b8a58e" metalness={0.28} roughness={0.38} transparent />
      </mesh>
      {/* 상체(어깨선 있는 둥근 실루엣) */}
      <mesh ref={setLayer} position={[0, 1.15, 0]} scale={[1.15, 1, 0.78]} userData={{ fade: true }}>
        <capsuleGeometry args={[0.175, 0.34, 10, 24]} />
        <meshStandardMaterial color="#d4c3ae" metalness={0.22} roughness={0.34} transparent />
      </mesh>
      {/* 목 */}
      <mesh ref={setLayer} position={[0, 1.49, 0]} userData={{ fade: true }}>
        <cylinderGeometry args={[0.048, 0.058, 0.1, 16]} />
        <meshStandardMaterial color="#cbb79f" metalness={0.2} roughness={0.38} transparent />
      </mesh>
      {/* 머리 */}
      <mesh ref={setLayer} position={[0, AVATAR_HEIGHT_M - 0.12, 0]} userData={{ fade: true }}>
        <sphereGeometry args={[0.115, 28, 20]} />
        <meshStandardMaterial color="#e8dccb" metalness={0.18} roughness={0.32} transparent />
      </mesh>
      {/* 앞 방향 표시(따뜻한 앰버 바이저 아크) */}
      <mesh ref={setLayer} position={[0, AVATAR_HEIGHT_M - 0.115, -0.098]} rotation={[0, 0, Math.PI / 2]} userData={{ fade: true }}>
        <capsuleGeometry args={[0.015, 0.08, 6, 12]} />
        <meshStandardMaterial color="#f5b86e" emissive="#f5a74c" emissiveIntensity={1.2} roughness={0.25} transparent />
      </mesh>
      {/* 바닥 접지 그림자 */}
      <mesh ref={setLayer} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.006, 0]} renderOrder={1} userData={{ skipAO: true }}>
        <circleGeometry args={[0.42, 32]} />
        <meshBasicMaterial map={blob} transparent depthWrite={false} toneMapped={false} />
      </mesh>
      {/* 바닥 앰버 포지션 링 */}
      <mesh ref={setLayer} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.009, 0]} renderOrder={2} userData={{ skipAO: true }}>
        <ringGeometry args={[0.31, 0.345, 48]} />
        <meshBasicMaterial color="#e7a860" transparent opacity={0.42} depthWrite={false} toneMapped={false} />
      </mesh>
    </group>
  )
}
