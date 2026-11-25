import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'

import { createWorld } from './collision.ts'
import { loadSiteData, type SiteData } from './data.ts'
import { Hud } from './Hud.tsx'
import { isTextTarget } from './input.ts'
import { releaseLook } from './pointerLock.ts'
import { Dollhouse, type DollView } from './scene/Dollhouse.tsx'
import { PropContactShadows, PropEmitterGlows, PropLights, PubEnvironment } from './scene/Lighting.tsx'
import { EYE_HEIGHT_M, Player, type Mode, type PlayerApi, type PlayerStatus } from './scene/Player.tsx'
import { Venue, type VenueParts } from './scene/Venue.tsx'
import { toneMappingFor, type AgxLook } from './toneMapping.ts'
import { defaultTuning, loadTuning, saveTuning, type Tuning } from './tuning.ts'

export function App() {
  const [data, setData] = useState<SiteData | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    loadSiteData().then(setData, (e: unknown) => setError(String(e)))
  }, [])
  if (error)
    return (
      <div className="message">
        output/web 산출물을 읽지 못했습니다: {error}
        <br />
        파이프라인(p2 export_glb, p3_viewer_config)을 먼저 실행하세요.
      </div>
    )
  if (!data) return <div className="message">불러오는 중…</div>
  return <Viewer data={data} />
}

/**
 * AgX 톤 매핑과 노출. R3F 기본값(ACES)을 매 프레임 덮어씁니다.
 * look 'mhc'는 THREE.AgXToneMapping에 Blender "Medium High Contrast" 대비를 더한 CustomToneMapping, 'base'는 THREE.AgXToneMapping 그대로.
 */
function RendererSettings({ exposure, look }: { exposure: number; look: AgxLook }) {
  const gl = useThree((s) => s.gl)
  const mapping = useMemo(() => toneMappingFor(look), [look])
  useFrame(() => {
    if (gl.toneMapping !== mapping) gl.toneMapping = mapping
    gl.toneMappingExposure = exposure
  })
  return null
}

/** 개발 서버에서만: 브라우저 콘솔·자동 점검용으로 장면 상태를 window.__viewer에 노출합니다. */
function DebugBridge({ extra }: { extra: Record<string, unknown> }) {
  const get = useThree((s) => s.get)
  useEffect(() => {
    if (!import.meta.env.DEV) return
    const w = window as unknown as { __viewer?: unknown }
    w.__viewer = { get, THREE, ...extra }
  }, [get, extra])
  return null
}

const NO_COLLIDERS: THREE.Mesh[] = []

export interface GpuInfo {
  /** WEBGL_debug_renderer_info가 주는 원문(예: ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Laptop GPU ... Direct3D11 ...)) */
  raw: string
  /** 화면에 보일 짧은 이름 */
  name: string
  /** 내장·소프트웨어 그래픽으로 보이는지 */
  integrated: boolean
}

/** 실제로 쓰고 있는 GPU 이름. 노트북에서 브라우저가 내장 그래픽으로 도는지 확인하는 용도 */
function readGpu(gl: THREE.WebGLRenderer): GpuInfo {
  const ctx = gl.getContext()
  const ext = ctx.getExtension('WEBGL_debug_renderer_info')
  const raw = String(ext ? ctx.getParameter(ext.UNMASKED_RENDERER_WEBGL) : ctx.getParameter(ctx.RENDERER))
  const angle = /^ANGLE \(([^,]+), (.+?)(?: \(0x[0-9a-f]+\))?(?: Direct3D| OpenGL| Vulkan|, |\)$)/i.exec(raw)
  const name = angle ? angle[2].trim() : raw
  const integrated = /intel|iris|uhd|radeon\(tm\) graphics|amd radeon graphics|microsoft basic|swiftshader|llvmpipe/i.test(raw) && !/nvidia|geforce|rtx|arc a\d/i.test(raw)
  return { raw, name, integrated }
}

function Viewer({ data }: { data: SiteData }) {
  const world = useMemo(() => createWorld(data.collision), [data])
  const defaults = useMemo(() => defaultTuning(data.manifest.three.toneMappingExposure), [data])
  const [tuning, setTuning] = useState<Tuning>(() => loadTuning(defaults))
  const [mode, setMode] = useState<Mode>('fp')
  const [dollView, setDollView] = useState<DollView>('orbit')
  const [locked, setLocked] = useState(false)
  const [parts, setParts] = useState<VenueParts | null>(null)
  const [gpu, setGpu] = useState<GpuInfo | null>(null)
  const player = useRef<PlayerApi>(null)
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const status = useRef<PlayerStatus>({ x: data.config.spawn.pos[0], y: data.config.spawn.pos[1], heading: 0, arm: 0, fps: 0, calls: 0, triangles: 0, dpr: 1, width: 0, height: 0 })

  useEffect(() => saveTuning(tuning), [tuning])
  const debugExtra = useMemo(() => ({ player, status, parts, setMode, setDollView, setTuning, tuning, world }), [parts, tuning, world])

  useEffect(() => {
    const change = () => setLocked(!!canvas.current && document.pointerLockElement === canvas.current)
    document.addEventListener('pointerlockchange', change)
    return () => document.removeEventListener('pointerlockchange', change)
  }, [])

  // 돌하우스(OrbitControls)로 갈 때는 포인터 락을 풉니다
  useEffect(() => {
    if (mode === 'dollhouse') releaseLook()
  }, [mode])

  const onViewpoint = useCallback(
    (index: number) => {
      const vp = data.config.viewpoints[index]
      if (!vp) return
      const heading = Math.atan2(vp.target[1] - vp.pos[1], vp.target[0] - vp.pos[0])
      const pitch = Math.atan2(vp.target[2] - EYE_HEIGHT_M, Math.hypot(vp.target[0] - vp.pos[0], vp.target[1] - vp.pos[1]))
      if (mode === 'dollhouse') setMode('fp')
      player.current?.teleport({ x: vp.pos[0], y: vp.pos[1] }, heading, pitch)
    },
    [data, mode],
  )

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (isTextTarget(e.target) || e.repeat) return
      const digit = e.code.replace('Numpad', 'Digit')
      if (digit === 'Digit1') setMode('fp')
      else if (digit === 'Digit2') setMode('tp')
      else if (digit === 'Digit3') setMode('dollhouse')
      else if (e.code === 'KeyT' && mode === 'dollhouse') setDollView((v) => (v === 'orbit' ? 'top' : 'orbit'))
      else if (e.code === 'KeyR' && mode !== 'dollhouse') player.current?.respawn()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [mode])

  return (
    <div className="app">
      <Canvas
        dpr={[1, 1.5]}
        gl={{ antialias: true, powerPreference: 'high-performance' }}
        camera={{ fov: 70, near: 0.05, far: 300, position: [data.config.spawn.pos[0], EYE_HEIGHT_M, -data.config.spawn.pos[1]] }}
        onCreated={({ gl }) => {
          canvas.current = gl.domElement
          gl.outputColorSpace = THREE.SRGBColorSpace
          setGpu(readGpu(gl))
        }}
      >
        <RendererSettings exposure={tuning.exposure} look={tuning.agxLook} />
        <DebugBridge extra={debugExtra} />
        <Suspense fallback={null}>
          <Venue data={data} tuning={tuning} dollhouse={mode === 'dollhouse'} onParts={setParts} />
          <PubEnvironment config={data.config} gain={tuning.emitterGain} />
          <PropLights config={data.config} gain={tuning.propLights} fill={tuning.propFill} />
          {parts && <PropEmitterGlows emitters={parts.emitters} colliders={parts.colliders} gain={tuning.propEmissive * tuning.emitterSpill} />}
          {tuning.contactShadows && <PropContactShadows config={data.config} />}
          <Player ref={player} mode={mode} world={world} config={data.config} colliders={parts?.colliders ?? NO_COLLIDERS} status={status} sensitivity={tuning.mouseSensitivity} />
        </Suspense>
        {mode === 'dollhouse' && <Dollhouse config={data.config} view={dollView} />}
      </Canvas>
      <Hud
        mode={mode}
        setMode={setMode}
        dollView={dollView}
        setDollView={setDollView}
        locked={locked}
        gpu={gpu}
        config={data.config}
        manifest={data.manifest}
        onViewpoint={onViewpoint}
        onRespawn={() => player.current?.respawn()}
        tuning={tuning}
        setTuning={setTuning}
        defaults={defaults}
        status={status}
        stats={parts?.stats ?? null}
      />
    </div>
  )
}
