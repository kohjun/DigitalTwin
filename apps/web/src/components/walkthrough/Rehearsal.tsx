"use client";

import { ChevronDown, ClipboardCheck } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { LayoutObject, TourStop } from "@/lib/api";
import { centerOf } from "./LayoutObjects";
import "./rehearsal.css";

type Pose = Omit<TourStop, "label">;
type Role = "손님" | "직원";
type Check = { task: string; target: string; pose: Pose; blocked: boolean; note: string };
type Run = { origin: Pose; results: Check[] };
type Props = {
  storageId: string;
  objects: LayoutObject[];
  capture: () => Pose | undefined;
  ready: boolean;
};

const tasks = {
  손님: [
    { prompt: "처음 온 손님이 안내 지점을 찾기 쉬운가요?", match: /reception|entrance|info|check.?in|접수|안내|체크인/i },
    { prompt: "일행을 지나 자리까지 들어갈 수 있나요?", match: /chair|seat|sofa|table|의자|좌석|소파|테이블/i },
  ],
  직원: [
    { prompt: "물품을 들고 준비 지점까지 갈 수 있나요?", match: /counter|buffet|bar|kitchen|주방|바텐더|배식|준비|뷔페/i },
    { prompt: "손님을 피해 서비스 지점까지 갈 수 있나요?", match: /table|desk|seat|테이블|식탁|좌석/i },
  ],
};

function at(p: Pose) {
  return `(${p.pos[0].toFixed(1)}, ${p.pos[1].toFixed(1)}) m`;
}

function validPose(p: Pose) {
  return Array.isArray(p?.pos) && p.pos.length === 2 && p.pos.every(Number.isFinite) &&
    Number.isFinite(p.heading_deg) && Number.isFinite(p.pitch_deg);
}

function readRun(key: string): Run | null {
  const raw = localStorage.getItem(key);
  if (!raw) return null;
  const data: Run = JSON.parse(raw);
  if (!validPose(data?.origin) || !Array.isArray(data.results) || data.results.length > 2 ||
    !data.results.every(r => validPose(r?.pose) && typeof r.blocked === "boolean" &&
      typeof r.note === "string" && typeof r.task === "string" && typeof r.target === "string")) {
    throw new Error("Invalid rehearsal record");
  }
  return data;
}

function guidance(pose: Pose, object: LayoutObject) {
  const [x, y] = centerOf(object);
  const dx = x - pose.pos[0], dy = y - pose.pos[1];
  const distance = Math.hypot(dx, dy);
  const angle = Math.atan2(dy, dx) - pose.heading_deg * Math.PI / 180;
  const delta = Math.atan2(Math.sin(angle), Math.cos(angle));
  const direction = Math.abs(delta) > 2.35 ? "뒤쪽" : Math.abs(delta) < .4 ? "앞쪽" : delta > 0 ? "왼쪽" : "오른쪽";
  return `${distance < .1 ? "현재 위치" : direction} · 중심까지 직선 ${distance.toFixed(1)} m`;
}

function Direction({ capture, object }: { capture: Props["capture"]; object: LayoutObject }) {
  const [here, setHere] = useState<Pose>();
  useEffect(() => {
    const timer = window.setInterval(() => setHere(capture()), 350);
    return () => window.clearInterval(timer);
  }, [capture]);
  return here ? <small>{guidance(here, object)}</small> : null;
}

export function Rehearsal({ storageId, objects, capture, ready }: Props) {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const [role, setRole] = useState<Role>("손님");
  const [run, setRun] = useState<Run | null>(null);
  const [choice, setChoice] = useState("");
  const [note, setNote] = useState("");
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState("");
  const title = useRef<HTMLButtonElement>(null);
  const storageKey = (r: Role) => `groundplan:rehearsal:v1:${storageId}:${r}`;
  const index = run?.results.length ?? 0;
  const task = tasks[role][index];
  const options = objects.map((o, i) => ({ object: o, label: `${i + 1}. ${o.label || o.type}` }));
  const preferred = options.find(({ object: o, label }) => task?.match.test([o.type, o.model_preset, label].join(" ")) &&
    !run?.results.some(r => r.target === label));
  const target = options.find(item => item.object.id === choice) ?? preferred ??
    options.find(o => !run?.results.some(r => r.target === o.label)) ?? options[0];
  const prompt = task && target && !task.match.test([target.object.type, target.object.model_preset, target.label].join(" "))
    ? role === "손님" ? "처음 온 손님이 이곳까지 쉽게 찾아갈 수 있나요?" : "물품을 들고 이곳까지 이동할 수 있나요?"
    : task?.prompt;

  function selectRole(next: Role) {
    setRole(next);
    setNote("");
    setChoice("");
    setResetting(false);
    try {
      setRun(readRun(storageKey(next)));
      setError("");
    } catch {
      setRun(null);
      setError("기존 기록을 불러오지 못했습니다. 새로 시작하면 이전 기록을 대체합니다.");
    }
  }

  function update(next: Run | null) {
    setRun(next);
    setNote("");
    setChoice("");
    setResetting(false);
    try {
      if (next) localStorage.setItem(storageKey(role), JSON.stringify(next));
      else localStorage.removeItem(storageKey(role));
      setError("");
    } catch {
      setError(next ? "저장할 수 없어 이 화면에서만 유지됩니다." : "이 브라우저에서 기록을 삭제하지 못했습니다.");
    }
    title.current?.parentElement?.scrollTo(0, 0);
    title.current?.focus({ preventScroll: true });
  }

  function record(blocked: boolean) {
    const pose = capture();
    if (!ready || !pose) return setError("걷기에서 1인칭 시점을 선택해 주세요.");
    if (!run) return update({ origin: pose, results: [] });
    const result = { task: prompt, target: target?.label ?? "직접 선택한 지점", pose, blocked, note: note.trim() };
    update({ ...run, results: [...run.results, result] });
  }

  return <section aria-label="직접 리허설" className="wt-rehearsal">
    <button ref={title} type="button" aria-expanded={expanded} aria-controls={id} onClick={() => {
      if (!expanded && !run && !error) selectRole(role);
      setExpanded(!expanded);
      setResetting(false);
    }}>
      <ClipboardCheck size={16} aria-hidden="true" />
      {run ? `${role} · ${task ? `${index + 1}/2 ${target?.label ?? "직접 이동"}` : "기록 보기"}` : `직접 리허설 · r${storageId.split(":").at(-1)}`}
      <ChevronDown size={16} aria-hidden="true" />
    </button>
    <div id={id} hidden={!expanded}>
      <fieldset>
        <legend>역할</legend>
        {(["손님", "직원"] as const).map(r => <button key={r} type="button" aria-pressed={role === r}
          disabled={Boolean(note) && r !== role} onClick={() => { if (r !== role) selectRole(r); }}>{r}</button>)}
      </fieldset>
      {error && <p role="alert">{error}</p>}
      {!ready && task && <p>걷기에서 1인칭 시점을 선택해 주세요.</p>}
      {!run ? <>
        <p>{role === "손님" ? "손님이 처음 들어오는 곳" : "직원이 일을 시작하는 곳"}으로 걸어가세요. 두 지점을 직접 확인하고 문제가 생긴 위치를 남길 수 있어요.</p>
        <button type="button" disabled={!ready} className="wt-mark" onClick={() => record(false)}>여기서 출발</button>
      </> : resetting ? <>
        <p>{role} 기록과 메모를 모두 지울까요?</p>
        <div><button type="button" onClick={() => setResetting(false)}>취소</button>
          <button type="button" onClick={() => update(null)}>기록 삭제</button></div>
      </> : <>
        {task && <>
          <strong role="status">{prompt}</strong>
          {target ? <>
            <label htmlFor={id + "-target"}>목적지</label>
            <select id={id + "-target"} value={target.object.id} onChange={e => setChoice(e.target.value)}>
              {options.map(o => <option key={o.object.id} value={o.object.id}>{o.label}</option>)}
            </select>
            {expanded && ready && <Direction capture={capture} object={target.object} />}
          </> : <p>가구가 없는 공간입니다. 직접 목적지를 정하고 아래에 위치를 적어 주세요.</p>}
          <label htmlFor={id + "-note"}>현장 메모 (선택)</label>
          <input id={id + "-note"} maxLength={180} placeholder="예) 테이블 옆 통로가 좁음" value={note}
            onChange={e => setNote(e.target.value)} />
          <div>
            <button type="button" disabled={!ready} className="wt-mark" onClick={() => record(false)}>직접 확인</button>
            <button type="button" disabled={!ready} onClick={() => record(true)}>여기서 막힘</button>
          </div>
        </>}
        <details open={!task}>
          <summary>출발점과 기록 · 막힘 {run.results.filter(r => r.blocked).length}건</summary>
          <p>출발 {at(run.origin)}</p>
          {run.results.map((r, i) => <p key={i}>
            <b>{r.target} · {r.blocked ? "막힘" : "확인"}</b>
            <small>{r.task} · 기록 위치 {at(r.pose)}</small>{r.note}
          </p>)}
          <button type="button" onClick={() => setResetting(true)}>기록 지우기</button>
        </details>
      </>}
      <small>출발과 확인 기록은 이 브라우저에만 저장됩니다.</small>
    </div>
  </section>;
}
