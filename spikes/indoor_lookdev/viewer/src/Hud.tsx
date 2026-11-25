import { useProgress } from '@react-three/drei'
import { useEffect, useState } from 'react'

import type { GpuInfo } from './App.tsx'
import type { Manifest, ViewerConfig } from './data.ts'
import type { DollView } from './scene/Dollhouse.tsx'
import type { Mode, PlayerStatus } from './scene/Player.tsx'
import type { VenueParts } from './scene/Venue.tsx'
import type { Tuning } from './tuning.ts'

const MODES: { id: Mode; key: string; label: string }[] = [
  { id: 'fp', key: '1', label: '1인칭' },
  { id: 'tp', key: '2', label: '3인칭' },
  { id: 'dollhouse', key: '3', label: '전체 보기' },
]

const HELP: Record<string, string> = {
  fp: '화면 클릭 → 마우스로 시점(ESC 해제) · 드래그도 가능 · WASD·방향키 이동 · Shift 달리기 · R 입구로',
  tp: '화면 클릭 → 마우스로 카메라 궤도(ESC 해제) · WASD·방향키 이동(카메라 기준) · 휠 거리 2.5–3.0 m · R 입구로',
  orbit: '드래그 회전 · 우클릭 드래그 이동 · 휠 확대 · T 2D 탑뷰',
  top: '드래그 이동 · 휠 확대 · T 45° 궤도',
}

interface HudProps {
  mode: Mode
  setMode: (m: Mode) => void
  dollView: DollView
  setDollView: (v: DollView) => void
  locked: boolean
  gpu: GpuInfo | null
  config: ViewerConfig
  manifest: Manifest
  onViewpoint: (index: number) => void
  onRespawn: () => void
  tuning: Tuning
  setTuning: (t: Tuning) => void
  defaults: Tuning
  status: { current: PlayerStatus }
  stats: VenueParts['stats'] | null
}

export function Hud(props: HudProps) {
  const { mode, setMode, dollView, setDollView, locked, gpu, config, onViewpoint, onRespawn } = props
  const walking = mode !== 'dollhouse'
  const [snap, setSnap] = useState<PlayerStatus>(props.status.current)
  useEffect(() => {
    const id = window.setInterval(() => setSnap({ ...props.status.current }), 250)
    return () => window.clearInterval(id)
  }, [props.status])
  const { active, progress } = useProgress()
  const helpKey = mode === 'dollhouse' ? dollView : mode
  const headingDeg = ((((snap.heading * 180) / Math.PI) % 360) + 360) % 360
  return (
    <>
      {active && (
        <div className="loading">
          불러오는 중… {progress.toFixed(0)}%
        </div>
      )}
      {walking && locked && (
        <>
          <div className="crosshair" />
          <div className="lock-hint">ESC로 마우스 해제</div>
        </>
      )}
      {walking && !locked && !active && <div className="lock-hint subtle">화면을 클릭하면 마우스로 시점을 돌립니다</div>}
      <div className="panel top-left">
        <div className="title">실내 답사 뷰어 <span className="muted">Phase 3 spike</span></div>
        <div className="row">
          {MODES.map((m) => (
            <button key={m.id} className={mode === m.id ? 'on' : ''} onClick={() => setMode(m.id)} title={`단축키 ${m.key}`}>
              <kbd>{m.key}</kbd> {m.label}
            </button>
          ))}
        </div>
        {mode === 'dollhouse' ? (
          <div className="row">
            <button className={dollView === 'orbit' ? 'on' : ''} onClick={() => setDollView('orbit')}>45° 궤도</button>
            <button className={dollView === 'top' ? 'on' : ''} onClick={() => setDollView('top')}>2D 탑뷰</button>
            <span className="muted">T 전환</span>
          </div>
        ) : (
          <div className="row">
            <button onClick={onRespawn} title="단축키 R">입구로</button>
            <span className="muted">{locked ? '마우스 시점 고정됨' : '화면 클릭 = 마우스 시점'}</span>
          </div>
        )}
        <div className="row wrap">
          <span className="muted">사진 시점</span>
          {config.viewpoints.map((vp, i) => (
            <button key={vp.id} onClick={() => onViewpoint(i)} title={vp.label}>
              {i + 1}
            </button>
          ))}
        </div>
      </div>
      <div className="panel bottom-left">
        <div>{HELP[helpKey]}</div>
        <div className="muted mono">
          <b className={snap.fps < 50 ? 'warn' : 'ok'}>{snap.fps.toFixed(0)} fps</b> · 드로우콜 {snap.calls} · 삼각형 {(snap.triangles / 1000).toFixed(0)}k · DPR {snap.dpr.toFixed(2)} ({snap.width}×{snap.height})
        </div>
        <div className="muted mono" title={gpu?.raw}>
          GPU {gpu?.name ?? '확인 중'}
          {gpu?.integrated && <b className="warn"> · 내장 그래픽: Windows 설정 → 디스플레이 → 그래픽에서 브라우저를 고성능으로</b>}
        </div>
        <div className="muted mono">
          x {snap.x.toFixed(2)} · y {snap.y.toFixed(2)} · 방위 {headingDeg.toFixed(0)}°{mode === 'tp' ? ` · 암 ${snap.arm.toFixed(2)} m` : ''}
        </div>
      </div>
      <TuningPanel {...props} />
    </>
  )
}

function Slider({ label, value, min, max, step, onChange, hint }: { label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void; hint?: string }) {
  return (
    <label className="slider">
      <span>
        {label} <b className="mono">{value.toFixed(2)}</b>
        {hint && <span className="muted"> {hint}</span>}
      </span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  )
}

function TuningPanel({ tuning, setTuning, defaults, manifest, stats }: HudProps) {
  const [copied, setCopied] = useState(false)
  const set = <K extends keyof Tuning>(key: K) => (value: Tuning[K]) => setTuning({ ...tuning, [key]: value })
  const lm = Object.entries(manifest.lightmaps)
    .map(([atlas, e]) => `${atlas} ${(e.three.lightMapIntensity * tuning.lightmapScale).toFixed(2)}`)
    .join(' · ')
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(tuning, null, 2))
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      setCopied(false)
    }
  }
  return (
    <details className="panel top-right">
      <summary>톤 조절(디버그)</summary>
      <Slider label="마우스 감도" value={tuning.mouseSensitivity} min={0.2} max={3} step={0.05} onChange={set('mouseSensitivity')} hint="포인터 락·드래그 공통" />
      <div className="row">
        <button className={tuning.agxLook === 'mhc' ? 'on' : ''} onClick={() => set('agxLook')('mhc')} title="THREE.AgXToneMapping + Blender AgX Medium High Contrast 대비 1.2">
          AgX MHC
        </button>
        <button className={tuning.agxLook === 'base' ? 'on' : ''} onClick={() => set('agxLook')('base')} title="THREE.AgXToneMapping 그대로">
          AgX 기본
        </button>
      </div>
      <Slider label="노출" value={tuning.exposure} min={0.5} max={6} step={0.01} onChange={set('exposure')} hint={`AgX · 기본 ${defaults.exposure.toFixed(2)}`} />
      <Slider label="라이트맵 배율" value={tuning.lightmapScale} min={0.25} max={2} step={0.01} onChange={set('lightmapScale')} hint={lm} />
      <Slider label="바닥 반사" value={tuning.envFloor} min={0} max={3} step={0.01} onChange={set('envFloor')} />
      <Slider label="벽·천장 반사" value={tuning.envShell} min={0} max={1} step={0.01} onChange={set('envShell')} />
      <Slider label="기둥·시설 반사" value={tuning.envFixture} min={0} max={2} step={0.01} onChange={set('envFixture')} />
      <Slider label="가구 환경광" value={tuning.envProps} min={0} max={3} step={0.01} onChange={set('envProps')} />
      <Slider label="가구 핵심 스폿(3)" value={tuning.propLights} min={0} max={3} step={0.01} onChange={set('propLights')} />
      <Slider label="가구 채움 반구광" value={tuning.propFill} min={0} max={2} step={0.01} onChange={set('propFill')} hint="구운 메시엔 안 닿음" />
      <Slider label="바닥·시설 하이라이트" value={tuning.highlights} min={0} max={4} step={0.01} onChange={set('highlights')} hint="스폿 반사만" />
      <Slider label="가구 발광 세기" value={tuning.propEmissive} min={0.1} max={2} step={0.01} onChange={set('propEmissive')} hint="네온·화면·다트, 1 = Blender" />
      <Slider label="발광 번짐 글로우" value={tuning.emitterSpill} min={0} max={3} step={0.01} onChange={set('emitterSpill')} hint="바닥·벽 가산 평면" />
      <Slider label="환경 발광체" value={tuning.emitterGain} min={0.25} max={4} step={0.05} onChange={set('emitterGain')} hint="바꾸면 환경광을 다시 구움" />
      <label className="check">
        <input type="checkbox" checked={tuning.lightmaps} onChange={(e) => set('lightmaps')(e.target.checked)} /> 라이트맵
      </label>
      <label className="check">
        <input type="checkbox" checked={tuning.contactShadows} onChange={(e) => set('contactShadows')(e.target.checked)} /> 가구 접촉 그림자
      </label>
      <div className="row">
        <button onClick={() => setTuning(defaults)}>기본값</button>
        <button onClick={copy}>{copied ? '복사됨' : '값 복사(JSON)'}</button>
      </div>
      {stats && (
        <div className="muted small">
          구운 메시 {stats.bakedMeshes} · 가구 메시 {stats.propMeshes} → 재질별로 합쳐 드로우콜 {stats.propDrawCalls}
          <br />
          발광 재질 {stats.emissive.length}: {stats.emissive.join(', ')}
        </div>
      )}
    </details>
  )
}
