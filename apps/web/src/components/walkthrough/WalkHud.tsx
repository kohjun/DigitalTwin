"use client";

import { useProgress } from "@react-three/drei";
import { ArrowLeft, Box, Footprints, SlidersHorizontal, Sun } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { PlayerStatus } from "./Player";
import { humanKinds, humanProfiles, type HumanKind } from "../three/humanProfiles";
import type { LayoutObject } from "@/lib/api";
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

const HELP: Record<string, string> = {
  fp: "화면 클릭 → 마우스로 시점(ESC 해제) · 드래그도 가능 · WASD·방향키 이동 · Shift 달리기 · R 처음 위치",
  tp: "화면 클릭 → 마우스로 카메라 궤도(ESC 해제) · WASD·방향키 이동(카메라 기준) · 휠 거리 2.5–3.0 m · R 처음 위치",
  orbit: "드래그 회전 · 우클릭 드래그 이동 · 휠 확대 · T 2D 탑뷰",
  top: "드래그 이동 · 휠 확대 · T 45° 궤도",
};

interface WalkHudProps {
  visitor?: boolean;
  floorStatus?: ReactNode;
  tourEditor?: ReactNode;
  title: string;
  mode: Mode;
  person: HumanKind;
  choosePerson: (kind: HumanKind) => void;
  daylight: boolean;
  onToggleDaylight: () => void;
  setMode: (m: Mode) => void;
  dollView: DollView;
  setDollView: (v: DollView) => void;
  locked: boolean;
  objects?: LayoutObject[];
  playingScreenId?: string | null;
  playScreen?: (id: string | null) => void;
  selected?: LayoutObject;
  selectObject: (id: string) => void;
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
  const { visitor, title, mode, setMode, dollView, setDollView, locked, viewpoints, onViewpoint, onRespawn, onClose, closeLabel = "닫기", parts, gpu, debug } = props;
  const screens = props.objects?.filter(o => o.video_url && o.footprint.shape === "rect" &&
    (o.type === "screen" || o.model_preset === "screen")) ?? [];
  const walking = mode !== "dollhouse";
  const walkingMode = useRef<"fp" | "tp">("fp");
  const tools = useRef<HTMLDetailsElement>(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  const { active, progress } = useProgress();
  useEffect(() => {
    if (mode !== "dollhouse") walkingMode.current = mode;
  }, [mode]);

  useEffect(() => {
    function dismissOutside(event: PointerEvent) {
      const panel = tools.current;
      if (panel?.open && event.target instanceof Node && !panel.contains(event.target)) panel.open = false;
    }
    function dismissOnEscape(event: KeyboardEvent) {
      const panel = tools.current;
      if (event.key !== "Escape" || !panel?.open || document.pointerLockElement || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      event.stopPropagation();
      panel.open = false;
      panel.querySelector("summary")?.focus();
    }
    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("keydown", dismissOnEscape, true);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("keydown", dismissOnEscape, true);
    };
  }, []);

  function closeTools() {
    if (tools.current) {
      tools.current.open = false;
      tools.current.querySelector("summary")?.focus();
    }
  }

  return <>
    {active && <div className="wt-loading" role="status">3D 모델 불러오는 중 · {progress.toFixed(0)}%</div>}
    {walking && locked && <div className="wt-crosshair" aria-hidden="true" />}
    <div className="wt-hud">
      <div className="wt-toolbar">
        <div className="wt-modes" role="group" aria-label="시점">
          <button type="button" aria-pressed={walking} onClick={() => setMode(walkingMode.current)}>
            <Footprints size={17} aria-hidden="true" /> 걷기
          </button>
          <button type="button" aria-pressed={!walking} onClick={() => setMode("dollhouse")}>
            <Box size={17} aria-hidden="true" /> 전체 보기
          </button>
        </div>
        <div className="wt-tools">
          <button type="button" aria-label="자연광" aria-pressed={props.daylight} onClick={props.onToggleDaylight}
            title={props.daylight ? "기본 조명과 재질로 돌아가기" : "자연광으로 원본 재질 보기"}>
            <Sun size={18} aria-hidden="true" /><span>자연광</span>
          </button>
          <details ref={tools} className="wt-menu" onToggle={event => {
            setToolsOpen(event.currentTarget.open);
            if (!event.currentTarget.open) props.selectObject("");
          }}>
            <summary aria-label="보기 도구" title="보기 도구"><SlidersHorizontal size={17} aria-hidden="true" /><span>보기 도구</span></summary>
            <div className="wt-menu-body">
              {screens.map(screen => <button type="button" className="wt-action" key={screen.id}
                aria-pressed={props.playingScreenId === screen.id}
                onClick={() => {
                  props.playScreen?.(props.playingScreenId === screen.id ? null : screen.id);
                  if (tools.current) tools.current.open = false;
                }}>{screen.label} · {props.playingScreenId === screen.id ? "영상 종료" : "영상 재생"}</button>)}
              <div className="wt-camera-choice" role="group" aria-label={walking ? "걷기 시점" : "전체 보기 방식"}>
                {walking ? <>
                  <button type="button" aria-pressed={mode === "fp"} onClick={() => setMode("fp")}>1인칭</button>
                  <button type="button" aria-pressed={mode === "tp"} onClick={() => setMode("tp")}>3인칭</button>
                </> : <>
                  <button type="button" aria-pressed={dollView === "orbit"} onClick={() => setDollView("orbit")}>입체 보기</button>
                  <button type="button" aria-pressed={dollView === "top"} onClick={() => setDollView("top")}>위에서 보기</button>
                </>}
              </div>
              <details className="wt-person">
                <summary>3인칭 인물 · {humanProfiles[props.person].label}</summary>
                <div role="group" aria-label="둘러보기 인물 선택">
                  {humanKinds.map(kind => {
                    const profile = humanProfiles[kind];
                    return <button type="button" key={kind} aria-pressed={kind === props.person}
                      onClick={() => { props.choosePerson(kind); closeTools(); }}>
                      <i aria-hidden="true" style={{ backgroundColor: profile.top }} />
                      <span>{profile.label}<small>{Math.round(profile.height * 100)} cm</small></span>
                    </button>;
                  })}
                </div>
                <p>선택하면 3인칭으로 전환됩니다. 1인칭 눈높이는 1.65m로 유지됩니다.</p>
              </details>
              {walking && <button type="button" className="wt-action" onClick={() => { onRespawn(); closeTools(); }}>처음 위치로</button>}
              {!!props.objects?.length && <details className="wt-inventory" onToggle={event => {
                if (!event.currentTarget.open) props.selectObject("");
              }}>
                <summary>가구 정보 · {props.objects.length}개</summary>
                <label>배치된 가구
                  <select value={props.selected?.id ?? ""} onChange={event => props.selectObject(event.target.value)}>
                    <option value="">가구 선택</option>
                    {props.objects.map((item, i) => <option key={item.id} value={item.id}>{i + 1}. {item.label || item.id}</option>)}
                  </select>
                </label>
                {props.selected && <p aria-live="polite">
                  {props.selected.footprint.shape === "rect" && <>폭 {props.selected.footprint.size[0]} m · 깊이 {props.selected.footprint.size[1]} m · </>}
                  {props.selected.footprint.shape === "circle" && <>지름 {Number((props.selected.footprint.radius_m * 2).toFixed(3))} m · </>}
                  높이 {props.selected.height_m} m
                </p>}
              </details>}
              {props.props && <label className="wt-check"><input type="checkbox" checked={props.props.shown} onChange={event => props.props?.toggle(event.target.checked)} /> 기존 가구 표시</label>}
              {viewpoints.length > 0 && !visitor && <details><summary>사진 시점</summary><div className="wt-row">{viewpoints.map((vp, i) =>
                <button className="wt-action" type="button" key={vp.id} onClick={() => onViewpoint(i)}>{vp.label || i + 1}</button>)}</div></details>}
              {props.tourEditor}
              <details><summary>조작 방법</summary>
                <p className="wt-mouse-help">{HELP[walking ? mode : dollView]}</p>
                <p className="wt-touch-help">{walking ? "화살표를 누른 채 화면을 밀어 시선을 돌리세요." : "한 손가락으로 끌고 두 손가락으로 확대하세요."}</p>
              </details>
              {toolsOpen && debug && <DebugPanel {...debug} parts={parts} status={props.status} gpu={gpu} />}
            </div>
          </details>
          {onClose && <button type="button" className="wt-return" aria-label={closeLabel} title={closeLabel} onClick={onClose}>
            <ArrowLeft size={17} aria-hidden="true" /><span>{closeLabel}</span>
          </button>}
        </div>
      </div>
      {props.floorStatus ?? (!visitor && <span className="wt-place-name">{title}</span>)}
    </div>
    <div className="wt-controls-hint">
      <span className="wt-mouse-help">{walking ? <><kbd>WASD</kbd> 이동 · {locked ? "Esc 마우스 해제" : "드래그로 시선"}</> : dollView === "top" ? "드래그로 이동 · 휠로 확대" : "드래그로 회전 · 휠로 확대"}</span>
      <span className="wt-touch-help">{walking ? "화살표로 이동 · 화면 밀어 보기" : dollView === "top" ? "한 손가락 이동 · 두 손가락 확대" : "한 손가락 회전 · 두 손가락 확대"}</span>
    </div>
  </>;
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

function DebugPanel({ tuning, setTuning, defaults, lightmapIntensity, parts, status, gpu }: NonNullable<WalkHudProps["debug"]> & Pick<WalkHudProps, "status" | "gpu" | "parts">) {
  const [open, setOpen] = useState(false);
  const [snap, setSnap] = useState(status.current);
  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => setSnap({ ...status.current }), 250);
    return () => window.clearInterval(timer);
  }, [open, status]);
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
    <details onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>개발 정보·톤 조절</summary>
      <p className="wt-mono" title={gpu?.raw}>{snap.fps.toFixed(0)} fps · 드로우콜 {snap.calls} · 삼각형 {(snap.triangles / 1000).toFixed(0)}k · DPR {snap.dpr.toFixed(2)} ({snap.width}×{snap.height})<br />GPU {gpu?.name ?? "확인 중"}</p>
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
