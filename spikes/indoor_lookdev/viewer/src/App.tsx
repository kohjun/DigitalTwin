import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'

import { BRAND } from './brand.ts'
import { createWorld } from './collision.ts'
import { loadSiteData, type SiteData } from './data.ts'
import { Hud } from './Hud.tsx'
import { isTextTarget } from './input.ts'
import { releaseLook } from './pointerLock.ts'
import { Atmosphere } from './scene/Atmosphere.tsx'
import { Dollhouse, type DollView } from './scene/Dollhouse.tsx'
import { PropContactShadows, PropEmitterGlows, PropLights, PubEnvironment } from './scene/Lighting.tsx'
import { EYE_HEIGHT_M, Player, type Mode, type PlayerApi, type PlayerStatus } from './scene/Player.tsx'
import { PostProcessing } from './scene/PostProcessing.tsx'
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
        3D 공간 데이터를 불러오지 못했습니다: {error}
      </div>
    )
  if (!data)
    return (
      <div className="loading-screen">
        <div className="loading-card">
          <div className="loading-brand">{BRAND}</div>
          <div className="loading-sub">3D 실내 공간을 준비하는 중…</div>
        </div>
      </div>
    )
  return <Viewer data={data} />
}

/**
 * AgX 톤 매핑과 노출. R3F 기본값(ACES)을 매 프레임 덮어씁니다.
 * 고화질 모드에서는 OutputPass가 이 renderer 설정을 그대로 읽어 톤 매핑을 1회 적용합니다.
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
  raw: string
  name: string
  integrated: boolean
}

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
  const [tourActive, setTourActive] = useState(false)
  const [hudHidden, setHudHidden] = useState(false)
  const [activeStop, setActiveStop] = useState<number | null>(-1)
  const [parts, setParts] = useState<VenueParts | null>(null)
  const [gpu, setGpu] = useState<GpuInfo | null>(null)
  const player = useRef<PlayerApi>(null)
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const status = useRef<PlayerStatus>({ x: data.config.spawn.pos[0], y: data.config.spawn.pos[1], heading: 0, arm: 0, fps: 0, calls: 0, triangles: 0, dpr: 1, width: 0, height: 0 })

  useEffect(() => saveTuning(tuning), [tuning])
  const debugExtra = useMemo(() => ({ player, status, parts, setMode, setDollView, setTuning, tuning, world, setTourActive }), [parts, tuning, world])

  useEffect(() => {
    const change = () => setLocked(!!canvas.current && document.pointerLockElement === canvas.current)
    document.addEventListener('pointerlockchange', change)
    return () => document.removeEventListener('pointerlockchange', change)
  }, [])

  useEffect(() => {
    if (mode === 'dollhouse') releaseLook()
  }, [mode])

  const stopTour = useCallback(() => setTourActive(false), [])

  const onViewpoint = useCallback(
    (index: number) => {
      setTourActive(false)
      if (index === -1) {
        if (mode === 'dollhouse') setMode('fp')
        player.current?.respawn(true)
        setActiveStop(-1)
        return
      }
      const vp = data.config.viewpoints[index]
      if (!vp) return
      const heading = Math.atan2(vp.target[1] - vp.pos[1], vp.target[0] - vp.pos[0])
      const pitch = Math.atan2(vp.target[2] - EYE_HEIGHT_M, Math.hypot(vp.target[0] - vp.pos[0], vp.target[1] - vp.pos[1]))
      if (mode === 'dollhouse') setMode('fp')
      player.current?.glideTo({ x: vp.pos[0], y: vp.pos[1] }, heading, pitch, 1.05)
      setActiveStop(index)
    },
    [data, mode],
  )

  const toggleTour = useCallback(() => {
    releaseLook()
    setTourActive((prev) => {
      const next = !prev
      if (next && mode === 'dollhouse' && dollView === 'top') setDollView('orbit')
      return next
    })
  }, [mode, dollView])

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (isTextTarget(e.target) || e.repeat) return
      const digit = e.code.replace('Numpad', 'Digit')
      if (digit === 'Digit1') {
        setMode('fp')
      } else if (digit === 'Digit2') {
        setMode('tp')
      } else if (digit === 'Digit3') {
        setMode('dollhouse')
      } else if (e.code === 'KeyT' && mode === 'dollhouse') {
        setDollView((v) => (v === 'orbit' ? 'top' : 'orbit'))
      } else if (e.code === 'KeyR' && mode !== 'dollhouse') {
        setTourActive(false)
        player.current?.respawn(true)
        setActiveStop(-1)
      } else if (e.code === 'Space') {
        e.preventDefault()
        toggleTour()
      } else if (e.code === 'KeyH') {
        setHudHidden((v) => !v)
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [mode, toggleTour])

  const highQuality = tuning.quality === 'high'
  const isTopView = mode === 'dollhouse' && dollView === 'top'

  return (
    <div className="app">
      <Canvas
        dpr={[1, 1.25]}
        gl={{ antialias: !highQuality, powerPreference: 'high-performance' }}
        camera={{ fov: 68, near: 0.05, far: 300, position: [data.config.spawn.pos[0], EYE_HEIGHT_M, -data.config.spawn.pos[1]] }}
        onCreated={({ gl }) => {
          canvas.current = gl.domElement
          gl.outputColorSpace = THREE.SRGBColorSpace
          setGpu(readGpu(gl))
        }}
      >
        <color attach="background" args={['#050403']} />
        <RendererSettings exposure={tuning.exposure} look={tuning.agxLook} />
        <DebugBridge extra={debugExtra} />
        <Atmosphere config={data.config} enabled={highQuality && tuning.atmosphere} dollhouse={mode === 'dollhouse'} />
        <Suspense fallback={null}>
          <Venue data={data} tuning={tuning} dollhouse={mode === 'dollhouse'} onParts={setParts} />
          <PubEnvironment config={data.config} gain={tuning.emitterGain} resolution={256} />
          <PropLights config={data.config} gain={tuning.propLights} fill={tuning.propFill} />
          {parts && <PropEmitterGlows emitters={parts.emitters} colliders={parts.colliders} gain={tuning.propEmissive * tuning.emitterSpill} />}
          {tuning.contactShadows && <PropContactShadows config={data.config} />}
          <Player
            ref={player}
            mode={mode}
            world={world}
            config={data.config}
            colliders={parts?.colliders ?? NO_COLLIDERS}
            status={status}
            sensitivity={tuning.mouseSensitivity}
            tourActive={tourActive}
            onStopTour={stopTour}
            onTourStopChange={setActiveStop}
          />
        </Suspense>
        {mode === 'dollhouse' && <Dollhouse config={data.config} view={dollView} autoRotate={tourActive} />}
        {highQuality && (
          <PostProcessing
            bloomStrength={tuning.bloomStrength}
            bloomThreshold={tuning.bloomThreshold}
            aoIntensity={tuning.aoIntensity}
            vignette={tuning.vignette}
            isTopView={isTopView}
          />
        )}
      </Canvas>
      <Hud
        mode={mode}
        setMode={setMode}
        dollView={dollView}
        setDollView={setDollView}
        locked={locked}
        tourActive={tourActive}
        onToggleTour={toggleTour}
        hudHidden={hudHidden}
        onToggleHud={() => setHudHidden((v) => !v)}
        activeStop={activeStop}
        gpu={gpu}
        config={data.config}
        manifest={data.manifest}
        onViewpoint={onViewpoint}
        onRespawn={() => onViewpoint(-1)}
        tuning={tuning}
        setTuning={setTuning}
        defaults={defaults}
        status={status}
        stats={parts?.stats ?? null}
      />
    </div>
  )
}
