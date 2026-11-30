"use client";

import { useProgress } from "@react-three/drei";
import { useEffect, useState } from "react";
import type { PlayerStatus } from "./Player";
import type { SceneParts } from "./VenueModels";
import type { Tuning } from "./tuning";
import type { DollView, Mode, Viewpoint } from "./types";

export interface GpuInfo {
  /** WEBGL_debug_renderer_info 원문(예: ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Laptop GPU …)) */
  raw: string;
  name: string;
  /** 내장·소프트웨어 그래픽으로 보이는지 */
  integrated: boolean;
}

const MODES: { id: Mode; key: string; label: string }[] = [
  { id: "fp", key: "1", label: "1인칭" },
  { id: "tp", key: "2", label: "3인칭" },
  { id: "dollhouse", key: "3", label: "전체 보기" },
];

const HELP: Record<string, string> = {
  fp: "화면 클릭 → 마우스로 시점(ESC 해제) · 드래그도 가능 · WASD·방향키 이동 · Shift 달리기 · R 처음 위치",
  tp: "화면 클릭 → 마우스로 카메라 궤도(ESC 해제) · WASD·방향키 이동(카메라 기준) · 휠 거리 2.5–3.0 m · R 처음 위치",
  orbit: "드래그 회전 · 우클릭 드래그 이동 · 휠 확대 · T 2D 탑뷰",
  top: "드래그 이동 · 휠 확대 · T 45° 궤도",
};

interface WalkHudProps {
  title: string;
  mode: Mode;
  setMode: (m: Mode) => void;
  dollView: DollView;
  setDollView: (v: DollView) => void;
  locked: boolean;
  viewpoints: Viewpoint[];
  onViewpoint: (index: number) => void;
  onRespawn: () => void;
  onClose?: () => void;
  closeLabel?: string;
  /** layout으로 들어왔고 기본 가구가 있을 때만 토글을 보입니다 */
  props?: { shown: boolean; toggle: (shown: boolean) => void } | null;
  parts: SceneParts | null;
  status: { current: PlayerStatus };
  gpu: GpuInfo | null;
  /** 개발 모드에서만: 통계·GPU·톤 조절 패널 */
  debug?: { tuning: Tuning; setTuning: (t: Tuning) => void; defaults: Tuning; lightmapIntensity: string } | null;
}

export function WalkHud(props: WalkHudProps) {
  const { title, mode, setMode, dollView, setDollView, locked, viewpoints, onViewpoint, onRespawn, onClose, closeLabel = "닫기", parts, gpu, debug } = props;
  const walking = mode !== "dollhouse";
  const { active, progress } = useProgress();
  const [snap, setSnap] = useState<PlayerStatus>(props.status.current);
  useEffect(() => {
    if (!debug) return;
    const id = window.setInterval(() => setSnap({ ...props.status.current }), 250);
    return () => window.clearInterval(id);
  }, [props.status, debug]);
  const helpKey = mode === "dollhouse" ? dollView : mode;
  return (
    <>
      {active && <div className="wt-loading">3D 모델을 불러오는 중… {progress.toFixed(0)}%</div>}
      {walking && locked && (
        <>
          <div className="wt-crosshair" />
          <div className="wt-hint">ESC로 마우스 해제</div>
        </>
      )}
      {walking && !locked && !active && <div className="wt-hint wt-hint--subtle">화면을 클릭하면 마우스로 시점을 돌립니다</div>}

      <div className="wt-panel wt-top-left">
        <div className="wt-title">
          <span>{title}</span>
          {parts && <span className="et-caption et-muted">{parts.profile === "baked" ? "고화질(라이트맵)" : "기본 모델"}</span>}
          {onClose && (
            <button type="button" className="et-btn et-btn--secondary et-btn--sm" onClick={onClose}>
              {closeLabel}
            </button>
          )}
        </div>
        <div className="et-seg" role="group" aria-label="시점">
          {MODES.map((m) => (
            <button key={m.id} type="button" className="et-seg__btn" aria-pressed={mode === m.id} onClick={() => setMode(m.id)} title={`단축키 ${m.key}`}>
              {m.label}
            </button>
          ))}
        </div>
        {mode === "dollhouse" ? (
          <div className="et-seg" role="group" aria-label="전체 보기 방식">
            <button type="button" className="et-seg__btn" aria-pressed={dollView === "orbit"} onClick={() => setDollView("orbit")}>
              45° 궤도
            </button>
            <button type="button" className="et-seg__btn" aria-pressed={dollView === "top"} onClick={() => setDollView("top")}>
              2D 탑뷰
            </button>
          </div>
        ) : (
          <div className="wt-row">
            <button type="button" className="et-btn et-btn--secondary et-btn--sm" onClick={onRespawn} title="단축키 R">
              처음 위치로
            </button>
            <span className="et-caption et-muted">{locked ? "마우스 시점 고정됨" : "화면 클릭 = 마우스 시점"}</span>
          </div>
        )}
        {props.props && (
          <label className="wt-check">
            <input type="checkbox" checked={props.props.shown} onChange={(e) => props.props?.toggle(e.target.checked)} /> 기존 가구 표시
          </label>
        )}
        {viewpoints.length > 0 && (
          <div className="wt-row">
            <span className="et-caption et-muted">사진 시점</span>
            {viewpoints.map((vp, i) => (
              <button key={vp.id} type="button" className="et-btn et-btn--secondary et-btn--sm" onClick={() => onViewpoint(i)} title={vp.label}>
                {i + 1}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="wt-panel wt-bottom-left">
        <div>{HELP[helpKey]}</div>
        {debug && (
          <>
            <div className="wt-mono et-muted">
              <b className={snap.fps < 50 ? "wt-warn" : "wt-ok"}>{snap.fps.toFixed(0)} fps</b> · 드로우콜 {snap.calls} · 삼각형 {(snap.triangles / 1000).toFixed(0)}k · DPR {snap.dpr.toFixed(2)} ({snap.width}×{snap.height})
            </div>
            <div className="wt-mono et-muted" title={gpu?.raw}>
              GPU {gpu?.name ?? "확인 중"}
              {gpu?.integrated && <b className="wt-warn"> · 내장 그래픽: Windows 설정 → 디스플레이 → 그래픽에서 브라우저를 고성능으로</b>}
            </div>
          </>
        )}
      </div>

      {debug && <DebugPanel {...debug} parts={parts} />}
    </>
  );
}

function Slider({ label, value, min, max, step, onChange, hint }: { label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void; hint?: string }) {
  return (
    <label className="wt-slider">
      <span>
        {label} <b className="wt-mono">{value.toFixed(2)}</b>
        {hint && <span className="et-muted"> {hint}</span>}
      </span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

function DebugPanel({ tuning, setTuning, defaults, lightmapIntensity, parts }: NonNullable<WalkHudProps["debug"]> & { parts: SceneParts | null }) {
  const [copied, setCopied] = useState(false);
  const set =
    <K extends keyof Tuning>(key: K) =>
    (value: Tuning[K]) =>
      setTuning({ ...tuning, [key]: value });
  const baked = parts?.profile === "baked";
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(tuning, null, 2));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };
  return (
    <details className="wt-panel wt-top-right">
      <summary>톤·감도 조절(개발)</summary>
      <Slider label="마우스 감도" value={tuning.mouseSensitivity} min={0.2} max={3} step={0.05} onChange={set("mouseSensitivity")} hint="포인터 락·드래그 공통" />
      {baked ? (
        <>
          <div className="et-seg" role="group" aria-label="톤 매핑" style={{ marginTop: 8 }}>
            <button type="button" className="et-seg__btn" aria-pressed={tuning.agxLook === "mhc"} onClick={() => set("agxLook")("mhc")} title="THREE.AgXToneMapping + Blender Medium High Contrast 대비 1.2">
              AgX MHC
            </button>
            <button type="button" className="et-seg__btn" aria-pressed={tuning.agxLook === "base"} onClick={() => set("agxLook")("base")} title="THREE.AgXToneMapping 그대로">
              AgX 기본
            </button>
          </div>
          <Slider label="노출" value={tuning.exposure} min={0.5} max={6} step={0.01} onChange={set("exposure")} hint={`기본 ${defaults.exposure.toFixed(2)}`} />
          <Slider label="라이트맵 배율" value={tuning.lightmapScale} min={0.25} max={2} step={0.01} onChange={set("lightmapScale")} hint={lightmapIntensity} />
          <Slider label="바닥 반사" value={tuning.envFloor} min={0} max={3} step={0.01} onChange={set("envFloor")} />
          <Slider label="벽·천장 반사" value={tuning.envShell} min={0} max={1} step={0.01} onChange={set("envShell")} />
          <Slider label="기둥·시설 반사" value={tuning.envFixture} min={0} max={2} step={0.01} onChange={set("envFixture")} />
          <Slider label="가구 환경광" value={tuning.envProps} min={0} max={3} step={0.01} onChange={set("envProps")} />
          <Slider label="가구 핵심 스폿(3)" value={tuning.propLights} min={0} max={3} step={0.01} onChange={set("propLights")} />
          <Slider label="가구 채움 반구광" value={tuning.propFill} min={0} max={2} step={0.01} onChange={set("propFill")} hint="구운 메시엔 안 닿음" />
          <Slider label="바닥·시설 하이라이트" value={tuning.highlights} min={0} max={4} step={0.01} onChange={set("highlights")} hint="스폿 반사만" />
          <Slider label="가구 발광 세기" value={tuning.propEmissive} min={0.1} max={2} step={0.01} onChange={set("propEmissive")} hint="1 = Blender" />
          <Slider label="발광 번짐 글로우" value={tuning.emitterSpill} min={0} max={3} step={0.01} onChange={set("emitterSpill")} />
          <Slider label="환경 발광체" value={tuning.emitterGain} min={0.25} max={4} step={0.05} onChange={set("emitterGain")} hint="바꾸면 환경광을 다시 구움" />
          <label className="wt-check" style={{ marginTop: 8 }}>
            <input type="checkbox" checked={tuning.lightmaps} onChange={(e) => set("lightmaps")(e.target.checked)} /> 라이트맵
          </label>
          <label className="wt-check" style={{ marginTop: 4 }}>
            <input type="checkbox" checked={tuning.contactShadows} onChange={(e) => set("contactShadows")(e.target.checked)} /> 가구 접촉 그림자
          </label>
        </>
      ) : (
        <p className="et-caption et-muted">기본 모델(화이트박스)은 기존 조명을 그대로 씁니다.</p>
      )}
      <div className="wt-row" style={{ marginTop: 10 }}>
        <button type="button" className="et-btn et-btn--secondary et-btn--sm" onClick={() => setTuning(defaults)}>
          기본값
        </button>
        <button type="button" className="et-btn et-btn--secondary et-btn--sm" onClick={copy}>
          {copied ? "복사됨" : "값 복사(JSON)"}
        </button>
      </div>
      {parts?.baked && (
        <p className="et-caption et-muted" style={{ marginTop: 8 }}>
          구운 메시 {parts.baked.stats.bakedMeshes} · 가구 메시 {parts.baked.stats.propMeshes} → 드로우콜 {parts.baked.stats.propDrawCalls} · 발광 재질 {parts.baked.stats.emissive.length}
        </p>
      )}
    </details>
  );
}
