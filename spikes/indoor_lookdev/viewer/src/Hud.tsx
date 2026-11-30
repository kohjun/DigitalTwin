import { useProgress } from '@react-three/drei'
import { useEffect, useState } from 'react'

import type { GpuInfo } from './App.tsx'
import { BRAND } from './brand.ts'
import type { Manifest, ViewerConfig } from './data.ts'
import type { DollView } from './scene/Dollhouse.tsx'
import type { Mode, PlayerStatus } from './scene/Player.tsx'
import type { VenueParts } from './scene/Venue.tsx'
import type { QualityPreset, Tuning } from './tuning.ts'

const MODES: { id: Mode; key: string; label: string }[] = [
  { id: 'fp', key: '1', label: '1인칭' },
  { id: 'tp', key: '2', label: '3인칭' },
  { id: 'dollhouse', key: '3', label: '전체 보기' },
]

const VIEWPOINT_NAMES: Record<string, string> = {
  cam_photo1_hall_south: '메인 홀',
  cam_photo2_poker_east: '포커 라운지',
  cam_photo3_southwest_ne: '바 · 아케이드',
  cam_photo4_poker_wide: '라운지 와이드',
}

const HELP: Record<string, string> = {
  fp: '드래그 또는 화면 클릭으로 둘러보기 · WASD 이동 · Shift 달리기 · Space 자동 투어 · H 화면 숨김',
  tp: '드래그 또는 클릭으로 카메라 회전 · WASD 이동 · 휠 거리 조절 · Space 자동 투어',
  orbit: '드래그 회전 · 우클릭 이동 · 휠 확대 · T 2D 탑뷰 · Space 자동 회전',
  top: '드래그 이동 · 휠 확대 · T 45° 궤도',
}

interface HudProps {
  mode: Mode
  setMode: (m: Mode) => void
  dollView: DollView
  setDollView: (v: DollView) => void
  locked: boolean
  tourActive: boolean
  onToggleTour: () => void
  hudHidden: boolean
  onToggleHud: () => void
  activeStop: number | null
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
  const { mode, setMode, dollView, setDollView, locked, tourActive, onToggleTour, hudHidden, onToggleHud, activeStop, config, onViewpoint, onRespawn, tuning, setTuning } = props
  const [settingsOpen, setSettingsOpen] = useState(false)
  const walking = mode !== 'dollhouse'
  const { active, progress } = useProgress()
  const helpKey = mode === 'dollhouse' ? dollView : mode

  const setQuality = (quality: QualityPreset) => setTuning({ ...tuning, quality })

  if (hudHidden) {
    return (
      <>
        {active && <LoadingOverlay progress={progress} />}
        <button className="hud-restore" onClick={onToggleHud} title="단축키 H">
          메뉴 표시 (H)
        </button>
      </>
    )
  }

  return (
    <>
      {active && <LoadingOverlay progress={progress} />}

      {walking && locked && (
        <>
          <div className="crosshair" />
          <div className="lock-hint">ESC로 마우스 해제</div>
        </>
      )}
      {walking && !locked && !active && tourActive && <div className="lock-hint tour">자동 투어 진행 중 · 화면 클릭 또는 이동 시 일시정지</div>}
      {walking && !locked && !active && !tourActive && <div className="lock-hint subtle">화면을 클릭하거나 드래그해 공간을 둘러보세요</div>}

      {/* 좌측 상단: 공간 브랜드 + 시점 전환 + 투어 */}
      <div className="panel top-left">
        <div className="brand-row">
          <div className="brand-title">
            <span className="brand-dot" aria-hidden="true" />
            <span>{BRAND}</span>
          </div>
          <span className="brand-badge">3D 실내 투어</span>
        </div>

        <div className="seg" role="group" aria-label="시점 선택">
          {MODES.map((m) => (
            <button key={m.id} className={mode === m.id ? 'on' : ''} onClick={() => setMode(m.id)} title={`단축키 ${m.key}`}>
              <kbd>{m.key}</kbd> {m.label}
            </button>
          ))}
        </div>

        <div className="row">
          <button className={tourActive ? 'on accent-soft' : ''} onClick={onToggleTour} title="단축키 Space">
            {tourActive ? '■ 투어 정지' : '▶ 자동 투어'}
          </button>
          {mode === 'dollhouse' ? (
            <div className="seg compact" role="group" aria-label="전체 보기 방식">
              <button className={dollView === 'orbit' ? 'on' : ''} onClick={() => setDollView('orbit')}>
                45° 궤도
              </button>
              <button className={dollView === 'top' ? 'on' : ''} onClick={() => setDollView('top')}>
                2D 탑뷰
              </button>
            </div>
          ) : (
            <button onClick={onRespawn} title="단축키 R">
              입구로
            </button>
          )}
        </div>
      </div>

      {/* 우측 상단: 품질 프리셋 + 접이식 세부 설정 */}
      <div className="top-right-wrap">
        <div className="panel toolbar">
          <div className="seg compact" role="group" aria-label="렌더링 품질">
            <button className={tuning.quality === 'high' ? 'on' : ''} onClick={() => setQuality('high')} title="Bloom · AO · 빛기둥 · 고해상도 반사">
              고화질
            </button>
            <button className={tuning.quality === 'standard' ? 'on' : ''} onClick={() => setQuality('standard')} title="가벼운 60fps 모드">
              표준
            </button>
          </div>
          <button className={settingsOpen ? 'on' : ''} onClick={() => setSettingsOpen((v) => !v)} title="조명·후처리·성능 세부 설정">
            설정
          </button>
          <button onClick={onToggleHud} title="UI 숨기기 (단축키 H)">
            숨김
          </button>
        </div>

        {settingsOpen && <SettingsDrawer {...props} />}
      </div>

      {/* 하단 중앙: 추천 시점 프리셋 독 + 조작 안내 */}
      <div className="bottom-dock">
        <div className="panel viewpoints-bar" role="group" aria-label="주요 시점">
          <button className={activeStop === -1 && mode !== 'dollhouse' ? 'on' : ''} onClick={() => onViewpoint(-1)}>
            입구
          </button>
          {config.viewpoints.map((vp, i) => (
            <button key={vp.id} className={activeStop === i && mode !== 'dollhouse' ? 'on' : ''} onClick={() => onViewpoint(i)} title={vp.label}>
              {VIEWPOINT_NAMES[vp.id] ?? `시점 ${i + 1}`}
            </button>
          ))}
        </div>
        <div className="help-caption">{HELP[helpKey]}</div>
      </div>
    </>
  )
}

function LoadingOverlay({ progress }: { progress: number }) {
  return (
    <div className="loading-screen">
      <div className="loading-card">
        <div className="loading-brand">{BRAND}</div>
        <div className="loading-sub">3D 공간 모델과 라이트맵을 불러오는 중… {progress.toFixed(0)}%</div>
        <div className="loading-bar">
          <div className="loading-fill" style={{ width: `${Math.min(100, Math.max(6, progress))}%` }} />
        </div>
      </div>
    </div>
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

function SettingsDrawer({ tuning, setTuning, defaults, manifest, stats, status, gpu, mode }: HudProps) {
  const [copied, setCopied] = useState(false)
  const [snap, setSnap] = useState<PlayerStatus>(status.current)
  useEffect(() => {
    const id = window.setInterval(() => setSnap({ ...status.current }), 300)
    return () => window.clearInterval(id)
  }, [status])

  const set = <K extends keyof Tuning>(key: K) => (value: Tuning[K]) => setTuning({ ...tuning, [key]: value })
  const lm = Object.entries(manifest.lightmaps)
    .map(([atlas, e]) => `${atlas} ${(e.three.lightMapIntensity * tuning.lightmapScale).toFixed(2)}`)
    .join(' · ')
  const headingDeg = ((((snap.heading * 180) / Math.PI) % 360) + 360) % 360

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
    <div className="panel settings-drawer">
      <div className="section-label">시네마틱 후처리 (고화질)</div>
      <Slider label="빛 번짐(Bloom)" value={tuning.bloomStrength} min={0} max={0.5} step={0.01} onChange={set('bloomStrength')} />
      <Slider label="번짐 임계값" value={tuning.bloomThreshold} min={0.4} max={2.5} step={0.05} onChange={set('bloomThreshold')} />
      <Slider label="접지 음영(GTAO)" value={tuning.aoIntensity} min={0} max={1.0} step={0.02} onChange={set('aoIntensity')} hint="고성능 GPU용(0=최적화)" />
      <Slider label="바닥 광택" value={tuning.floorGloss} min={0} max={1.0} step={0.02} onChange={set('floorGloss')} />
      <Slider label="가장자리 비네팅" value={tuning.vignette} min={0} max={0.5} step={0.02} onChange={set('vignette')} />
      <label className="check">
        <input type="checkbox" checked={tuning.atmosphere} onChange={(e) => set('atmosphere')(e.target.checked)} /> 조명 빛기둥 · 공기감
      </label>

      <div className="divider" />
      <div className="section-label">조명 · 톤 · 조작</div>
      <Slider label="마우스 감도" value={tuning.mouseSensitivity} min={0.2} max={3} step={0.05} onChange={set('mouseSensitivity')} />
      <div className="row" style={{ marginTop: 8 }}>
        <button className={tuning.agxLook === 'mhc' ? 'on' : ''} onClick={() => set('agxLook')('mhc')}>
          AgX MHC
        </button>
        <button className={tuning.agxLook === 'base' ? 'on' : ''} onClick={() => set('agxLook')('base')}>
          AgX 기본
        </button>
      </div>
      <Slider label="노출" value={tuning.exposure} min={0.5} max={5.5} step={0.02} onChange={set('exposure')} hint={`기본 ${defaults.exposure.toFixed(2)}`} />
      <Slider label="라이트맵 배율" value={tuning.lightmapScale} min={0.25} max={2} step={0.02} onChange={set('lightmapScale')} hint={lm} />
      <Slider label="바닥 반사" value={tuning.envFloor} min={0} max={3} step={0.02} onChange={set('envFloor')} />
      <Slider label="바닥 하이라이트" value={tuning.highlights} min={0} max={3} step={0.02} onChange={set('highlights')} />
      <Slider label="가구 발광 세기" value={tuning.propEmissive} min={0.2} max={2} step={0.02} onChange={set('propEmissive')} />
      <Slider label="발광 번짐 글로우" value={tuning.emitterSpill} min={0} max={3} step={0.02} onChange={set('emitterSpill')} />
      <label className="check">
        <input type="checkbox" checked={tuning.lightmaps} onChange={(e) => set('lightmaps')(e.target.checked)} /> 라이트맵
      </label>
      <label className="check">
        <input type="checkbox" checked={tuning.contactShadows} onChange={(e) => set('contactShadows')(e.target.checked)} /> 가구 접촉 그림자
      </label>

      <div className="row" style={{ marginTop: 10 }}>
        <button onClick={() => setTuning(defaults)}>기본값 복원</button>
        <button onClick={copy}>{copied ? '복사됨' : '설정 JSON 복사'}</button>
      </div>

      <div className="divider" />
      <div className="diag muted mono small">
        <div>
          <b className={snap.fps < 40 ? 'warn' : 'ok'}>{snap.fps.toFixed(0)} fps</b> · 드로우콜 {snap.calls} · {(snap.triangles / 1000).toFixed(0)}k tri
        </div>
        <div title={gpu?.raw}>
          GPU: {gpu?.name ?? '확인 중'}
          {gpu?.integrated && <span className="warn"> (내장 그래픽 — 느리면 표준 모드 권장)</span>}
        </div>
        <div>
          x {snap.x.toFixed(2)} · y {snap.y.toFixed(2)} · {headingDeg.toFixed(0)}°{mode === 'tp' ? ` · 암 ${snap.arm.toFixed(2)}m` : ''}
        </div>
        {stats && (
          <div>
            구운 메시 {stats.bakedMeshes} · 가구 {stats.propMeshes} → {stats.propDrawCalls} 드로우콜
          </div>
        )}
      </div>
    </div>
  )
}
