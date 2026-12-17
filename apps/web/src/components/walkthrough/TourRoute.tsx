"use client";

import { ArrowRight, ChevronUp, Route } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { TourStop } from "@/lib/api";

export function TourRoute({ stops, visit, startsAtFirst = false, ready = true }: {
  stops: TourStop[]; visit: (stop: TourStop) => boolean; startsAtFirst?: boolean; ready?: boolean;
}) {
  const details = useRef<HTMLDetailsElement>(null);
  const [next, setNext] = useState(startsAtFirst && stops.length > 1 ? 1 : 0);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const nextIndex = Math.min(next, stops.length - 1);
  function go(index: number, fromList: boolean) {
    const stop = stops[index];
    const arrived = visit(stop);
    setFailed(!arrived);
    setMessage(arrived ? `${stop.label}에 도착했습니다.` : "현재 배치에서 이 지점으로 이동할 수 없습니다.");
    if (!arrived) return;
    setNext((index + 1) % stops.length);
    if (fromList && details.current) {
      details.current.open = false;
      details.current.querySelector("summary")?.focus();
    }
  }
  const list = stops.length > 1 && <details ref={details} className="wt-inventory wt-route" onKeyDown={event => {
    if (event.key === "Escape" && event.currentTarget.open) {
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.open = false;
      event.currentTarget.querySelector("summary")?.focus();
    }
  }}>
    <summary><Route size={16} aria-hidden="true" /><span>가이드 투어 · {stops.length}곳</span>
      <ChevronUp size={16} aria-hidden="true" /></summary>
    <ol>{stops.map((stop, index) => <li key={index}>
      <button type="button" disabled={!ready} onClick={() => go(index, true)}>
        <span>{index === 0 ? "시작" : String(index + 1).padStart(2, "0")}</span>{stop.label}
      </button>
    </li>)}</ol>
  </details>;
  return <div className="wt-visitor-route">
    {list}
    <button type="button" className="wt-next-stop" disabled={!ready} onClick={() => go(nextIndex, false)}>
      <span><small>{nextIndex === 0 ? "시작 지점" : "다음 지점"}</small><strong>{stops[nextIndex].label}</strong></span>
      <ArrowRight size={20} aria-hidden="true" />
    </button>
    <span role="status" className={failed ? "wt-route-warning" : "wt-route-announcement"}>{message}</span>
  </div>;
}

export function TourEditor({ stops, update, capture, save, ready, changed }: {
  stops: TourStop[];
  update: (stops: TourStop[]) => void;
  capture: () => Omit<TourStop, "label"> | undefined;
  save: () => Promise<void>;
  ready: boolean;
  changed: boolean;
}) {
  const field = useId();
  const [label, setLabel] = useState("");
  const [index, setIndex] = useState(0);
  const [saving, setSaving] = useState(false);
  const chosen = stops[index];
  function move(offset: number) {
    const next = [...stops];
    [next[index + offset], next[index]] = [next[index], next[index + offset]];
    update(next);
    setIndex(index + offset);
  }
  return <details className="wt-inventory wt-route-editor">
    <summary>투어 경로 편집</summary>
    <form aria-label="투어 지점 추가" onSubmit={(event) => {
      event.preventDefault();
      const pose = capture();
      if (!pose || !label.trim() || stops.length >= 32) return;
      update([...stops, { label: label.trim(), ...pose }]);
      setIndex(stops.length);
      setLabel("");
    }}>
      <fieldset disabled={saving}>
        <legend>현재 시점 기록</legend>
        <label htmlFor={field}>지점 이름</label>
        <input id={field} type="text" name="stop" required pattern={".*\\S.*"} maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} />
        <button className="et-btn et-btn--secondary" disabled={!ready || stops.length >= 32}>현재 위치 추가</button>
        {!ready && <small>1인칭으로 전환한 뒤 원하는 위치와 방향을 기록하세요.</small>}
        {stops.length >= 32 && <small>경로 하나에 최대 32곳을 담을 수 있습니다.</small>}
      </fieldset>
    </form>
    {stops.length > 0 && <fieldset disabled={saving}>
      <legend>투어 순서</legend>
      <label htmlFor={field + "-order"}>편집할 지점</label>
      <select id={field + "-order"} name="selectedStop" value={index} onChange={(e) => setIndex(Number(e.target.value))}>
        {stops.map((s, i) => <option value={i} key={i}>{i + 1}. {s.label}{i === 0 ? " · 시작점" : ""}</option>)}
      </select>
      <div className="wt-row">
        <button type="button" disabled={!chosen || index === 0} onClick={() => move(-1)}>앞으로</button>
        <button type="button" disabled={!chosen || index >= stops.length - 1} onClick={() => move(1)}>뒤로</button>
        <button type="button" disabled={!chosen} onClick={() => { update(stops.filter((_, i) => i !== index)); setIndex(Math.max(0, index - 1)); }}>지점 삭제</button>
      </div>
    </fieldset>}
    <button type="button" className="et-btn et-btn--primary" disabled={saving || !changed} onClick={async () => {
      setSaving(true);
      try { await save(); } finally { setSaving(false); }
    }}>{saving ? "저장 중…" : "경로 저장"}</button>
  </details>;
}
