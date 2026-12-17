"use client";

import { ArrowRight, House, Trees } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { SizedProjectInput } from "@/lib/api";
import "./sized-project.css";
import RoomSketch from "./RoomSketch";

export type { SizedProjectInput } from "@/lib/api";

export const venueTypeNames: Record<string, string> = {
  mixed: "호텔 · 복합 시설", residential: "부동산", sport: "체육 시설", outdoor: "야외 시설",
  party_room: "파티룸 · 라운지", hall: "홀 · 강당", exhibition: "전시장 · 팝업", cafe: "카페 · 스튜디오", other: "기타 공간",
};

const dimensionFormat = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 8 });
const drawingRatio = 1.45;

function submissionKey(input: Omit<SizedProjectInput, "request_id">) {
  return JSON.stringify([input.name.trim(), input.venue_type, input.environment, input.width_m, input.depth_m, input.ceiling_m ?? null]);
}

export function SizedPlanPreview({ width, depth, outdoors, height }: { width: number; depth: number; outdoors: boolean; height?: number }) {
  const [cutaway, setCutaway] = useState(true);
  const showSketch = height != null && cutaway;
  const valid = width >= 1 && width <= 500 && depth >= 1 && depth <= 500;
  const ratio = width / depth;
  return <figure className="sized-plan" aria-label={showSketch ? "공간 미리보기" : "평면 미리보기"}>
    {height != null && <div className="room-sketch-tools" role="group" aria-label="미리보기 시점">
      <button type="button" aria-pressed={!cutaway} onClick={() => setCutaway(false)}>평면</button>
      <button type="button" aria-pressed={cutaway} onClick={() => setCutaway(true)}>입체</button>
    </div>}
    {showSketch ? <div className="sized-plan__paper room-sketch-paper">
      {!valid || (!outdoors && !(height >= 1 && height <= 100))
        ? <span className="sized-plan__empty">{!valid ? "가로와 세로를 1~500 m로 입력하세요." : "높이를 1~100 m로 입력하세요."}</span>
        : <RoomSketch width={width} depth={depth} height={outdoors ? 0 : height} />}
    </div> :
    <div className="sized-plan__paper" aria-hidden="true">
      {valid ? <div className="sized-plan__drawing" style={{ aspectRatio: drawingRatio }}>
        <div className={outdoors ? "sized-plan__outline is-outdoor" : "sized-plan__outline"}
          style={{ width: `${100 * Math.min(1, ratio / drawingRatio)}%`, height: `${100 * Math.min(1, drawingRatio / ratio)}%` }}>
          <div className="sized-plan__width"><span>{dimensionFormat.format(width)} m</span></div>
          <div className="sized-plan__depth"><span>{dimensionFormat.format(depth)} m</span></div>
        </div>
      </div> : <span className="sized-plan__empty">가로와 세로를 1~500 m로 입력하세요.</span>}
    </div>}
    <figcaption>
      <span>{outdoors ? "야외 부지 면적" : "실내 바닥 면적"}</span>
      <output aria-label={outdoors ? "야외 부지 면적" : "실내 바닥 면적"}>{valid ? dimensionFormat.format(width * depth) : "—"} <small>m²</small></output>
    </figcaption>
  </figure>;
}

type Props = {
  initial?: SizedProjectInput;
  onSave: (input: SizedProjectInput) => Promise<void>;
  onCancel?: () => void;
  onBusyChange?: (busy: boolean) => void;
  submitLabel?: string;
};

export function SizedProjectForm({ initial, onSave, onCancel, onBusyChange, submitLabel = "가구 배치 시작" }: Props) {
  const id = useId();
  const lastRequest = useRef(initial ? { key: submissionKey(initial), id: initial.request_id } : null);
  const pending = useRef(false);
  const autoName = useRef("");
  const [name, setName] = useState(initial?.name ?? "");
  const [environment, setEnvironment] = useState<SizedProjectInput["environment"]>(initial?.environment ?? "indoor");
  const [chosenType, setChosenType] = useState(initial?.venue_type);
  const [width, setWidth] = useState(String(initial?.width_m ?? 8));
  const [depth, setDepth] = useState(String(initial?.depth_m ?? 6));
  const [height, setHeight] = useState(String(initial?.ceiling_m ?? 2.7));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const outdoors = environment === "outdoor";
  const venueType = chosenType ?? (outdoors ? "outdoor" : "other");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    onBusyChange?.(true);
    setError("");
    try {
      const values = {
        name: name.trim(), environment, venue_type: venueType,
        width_m: Number(width), depth_m: Number(depth), ceiling_m: outdoors ? null : Number(height),
      };
      const key = submissionKey(values);
      if (lastRequest.current?.key !== key) lastRequest.current = { key, id: crypto.randomUUID() };
      await onSave({ request_id: lastRequest.current.id, ...values });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "공간을 저장하지 못했습니다. 다시 시도해 주세요.");
      pending.current = false;
      setBusy(false);
      onBusyChange?.(false);
    }
  }

  return <form className="sized-project" onSubmit={submit}>
    <div className="sized-project__grid">
      <fieldset className="sized-project__fields" disabled={busy}>
        <legend className="sized-project__sr">공간 설정</legend>
        <fieldset className="room-sizes">
          <legend>빠른 설정</legend>
          {([["스튜디오", 6, 4, 2.7, "cafe"], ["연회장", 12, 8, 3.6, "hall"], ["야외 정원", 20, 15, 0, "outdoor"]] as const)
            .map(([title, w, d, h, type]) => <button key={type} type="button" aria-pressed={venueType === type && outdoors === !h && Number(width) === w && Number(depth) === d && (!h || Number(height) === h)} onClick={() => {
              setWidth(String(w)); setDepth(String(d)); setHeight(String(h || 2.7));
              setEnvironment(h ? "indoor" : "outdoor"); setChosenType(type);
              if (!name.trim() || name === autoName.current) {
                autoName.current = title;
                setName(title);
              }
            }}>{title} <small>{w}×{d} m</small></button>)}
        </fieldset>
        <label className="sized-project__field">공간 이름
          <input name="space-name" required pattern={".*\\S.*"} title="공간 이름을 입력하세요."
            maxLength={200} placeholder="예: 연남동 스튜디오" value={name} onChange={event => {
              autoName.current = "";
              setName(event.target.value);
            }} />
        </label>
        <fieldset className="sized-project__environment">
          <legend>공간 환경</legend>
          <div>
            <label><input type="radio" name={id + "-environment"} checked={!outdoors} onChange={() => { setEnvironment("indoor"); if (chosenType === "outdoor") setChosenType(undefined); }} />
              <House size={16} aria-hidden="true" /> 실내</label>
            <label><input type="radio" name={id + "-environment"} checked={outdoors} onChange={() => setEnvironment("outdoor")} />
              <Trees size={16} aria-hidden="true" /> 야외</label>
          </div>
        </fieldset>
        <label className="sized-project__field">공간 유형
          <select value={venueType} onChange={event => setChosenType(event.target.value)}>
            {Object.entries(venueTypeNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <div className="sized-project__dimensions">
          <label className="sized-project__field">가로 <span className="sized-project__number">
            <input type="number" aria-label="가로 (m)" required min="1" max="500" step="any" inputMode="decimal"
              value={width} onChange={event => setWidth(event.target.value)} /><span aria-hidden="true">m</span>
          </span></label>
          <label className="sized-project__field">세로 <span className="sized-project__number">
            <input type="number" aria-label="세로 (m)" required min="1" max="500" step="any" inputMode="decimal"
              value={depth} onChange={event => setDepth(event.target.value)} /><span aria-hidden="true">m</span>
          </span></label>
          {!outdoors && <label className="sized-project__field">천장 높이 <span className="sized-project__number">
            <input type="number" aria-label="천장 높이 (m)" required min="1" max="100" step="any" inputMode="decimal"
              value={height} onChange={event => setHeight(event.target.value)} /><span aria-hidden="true">m</span>
          </span></label>}
        </div>
      </fieldset>
      <SizedPlanPreview width={Number(width)} depth={Number(depth)} outdoors={outdoors} height={Number(height)} />
    </div>
    {error && <p role="alert" className="sized-project__error">{error}</p>}
    <div className="sized-project__actions">
      {onCancel && <button type="button" className="sized-project__cancel" disabled={busy} onClick={onCancel}>취소</button>}
      <button type="submit" className="sized-project__submit" disabled={busy}>
        {busy ? "계속하는 중…" : submitLabel}<ArrowRight size={17} aria-hidden="true" />
      </button>
    </div>
  </form>;
}
