"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Button, LinkButton } from "@/components/ui/Button";
import { api, ApiError } from "@/lib/api";
import type { BatchBrief, CaptureMode, LayoutBrief, ReceptionCapture, ReceptionSample, ReceptionWrite } from "@/lib/api";
import { canStampNow, editedInstant, elapsed, instantFromVenue, venueDateTime } from "@/lib/receptionTime";

type Change = { id: string; body: ReceptionWrite };
type Station = ReceptionCapture["stations"][number];
const stationKey = (s: Pick<Station, "layout_id" | "layout_revision" | "station_id">) => s.layout_id + "/" + s.layout_revision + "/" + s.station_id;
const sampleTitle = (s: ReceptionSample) => s.number + "번";

function changeFor(s: ReceptionSample, patch: Partial<ReceptionWrite>): Change {
  return { id: s.id, body: {
    mode: s.mode, layout_id: s.layout_id, station_id: s.station_id, expected_version: s.version,
    arrived_at: s.arrived_at, started_at: s.started_at, finished_at: s.finished_at, voided: s.voided, ...patch,
  } };
}

function SampleRow({ sample, offset, disabled, readOnly, save }: {
  sample: ReceptionSample; offset: number; disabled: boolean; readOnly: boolean; save: (change: Change) => Promise<boolean>;
}) {
  const s = sample;
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const clock = (v?: string | null) => v ? venueDateTime(v, offset).slice(11) : "—";
  const name = sampleTitle(s);
  const live = canStampNow(s.arrived_at, s.started_at, new Date().toISOString(), offset);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const values = new FormData(e.currentTarget);
    const edited = (field: "arrived_at" | "started_at" | "finished_at") =>
      editedInstant(String(values.get(field) ?? ""), s[field], offset);
    const arrived = edited("arrived_at");
    const started = edited("started_at");
    const finished = edited("finished_at");
    if (!arrived || (started && Date.parse(started) < Date.parse(arrived)) || (finished && (!started || Date.parse(finished) < Date.parse(started)))) {
      setError("도착, 접수 시작, 종료 순서로 시각을 입력해 주세요.");
      return;
    }
    setError("");
    if (await save(changeFor(s, { arrived_at: arrived, started_at: started, finished_at: finished }))) setEditing(false);
  }
  return <li className="frc-sample">
    <div className="frc-line">
      <div><strong>{name}</strong> <span className="frc-state">{s.voided ? "제외" : s.finished_at ? "완료" : s.started_at ? "접수 중" : "대기 중"}</span>
        <p className="frc-caption">도착 {clock(s.arrived_at)}{s.started_at && " · 시작 " + clock(s.started_at)}{s.finished_at && " · 종료 " + clock(s.finished_at)}</p>
        {s.started_at && <p className="frc-measure">대기 {elapsed(s.arrived_at, s.started_at)}{s.finished_at && " · 접수 " + elapsed(s.started_at, s.finished_at)}</p>}
      </div>
      {!readOnly && !s.voided && !s.finished_at && (live
        ? <Button disabled={disabled} aria-label={name + (s.started_at ? " 접수 종료" : " 접수 시작")}
          onClick={() => void save(changeFor(s, s.started_at ? { finished_at: new Date().toISOString() } : { started_at: new Date().toISOString() }))}>
          {s.started_at ? "접수 종료" : "접수 시작"}</Button>
        : <Button disabled={disabled} onClick={() => setEditing(true)}>접수 시각 입력</Button>)}
    </div>
    {!readOnly && (s.voided
      ? <Button variant="ghost" disabled={disabled} onClick={() => void save(changeFor(s, { voided: false }))}>{name} 복원</Button>
      : <button type="button" className="frc-link" aria-expanded={editing} onClick={() => setEditing(!editing)}>{editing ? "수정 닫기" : "기록 수정"}</button>)}
    {editing && !s.voided && <form onSubmit={submit} className="frc-form">
      {([["arrived_at", "도착 시각"], ["started_at", "접수 시작 시각"], ["finished_at", "접수 종료 시각"]] as const).map(([key, title]) =>
        <label key={key}>{title}<input type="datetime-local" step="1" name={key} required={key === "arrived_at"}
          defaultValue={s[key] ? venueDateTime(s[key]!, offset) : ""} /></label>)}
      <p className="frc-caption">시각을 비우면 이전 단계로 돌아갑니다.</p>
      {error && <p className="frc-error" role="alert">{error}</p>}
      <div className="frc-actions"><Button type="submit" variant="primary" disabled={disabled}>수정 저장</Button>
        <Button disabled={disabled} onClick={() => void save(changeFor(s, { voided: true }))}>기록 제외</Button></div>
    </form>}
  </li>;
}

export default function ReceptionCapturePanel({ eventId, mode, readOnly, compare, layouts, baseline }: {
  eventId: string; mode: CaptureMode; readOnly: boolean; compare: () => void; layouts: LayoutBrief[]; baseline?: BatchBrief;
}) {
  const [data, setData] = useState<ReceptionCapture | null>(null);
  const [selected, setSelected] = useState("");
  const [manual, setManual] = useState(false);
  const [manualTime, setManualTime] = useState("");
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Change | null>(null);
  const lock = useRef(false);
  const generation = useRef(0);
  const storageKey = "reception-write/" + eventId + "/" + mode;
  const stationStorageKey = "reception-station/" + eventId + "/" + mode + (baseline ? "/" + baseline.id : "");

  const reload = useCallback(async () => {
    if (lock.current) return;
    const id = ++generation.current;
    try {
      const result = await api.receptionSamples(eventId, mode);
      if (generation.current !== id) return;
      setData(result);
      setLoadError("");
    } catch (e) {
      if (generation.current === id) setLoadError(e instanceof ApiError ? e.message : "접수 기록을 불러오지 못했습니다.");
    }
  }, [eventId, mode]);

  useEffect(() => {
    try {
      setSelected(sessionStorage.getItem(stationStorageKey) ?? "");
      const saved: string | null = sessionStorage.getItem(storageKey);
      if (saved) setPending(JSON.parse(saved) as Change);
    } catch { /* A blocked session store still permits confirmed online writes. */ }
    void reload();
    const refresh = () => { if (!document.hidden) void reload(); };
    const timer = window.setInterval(refresh, 12_000);
    window.addEventListener("focus", refresh);
    return () => { ++generation.current; window.clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [stationStorageKey, storageKey, reload]);

  async function save(change: Change): Promise<boolean> {
    if (readOnly || lock.current) return false;
    lock.current = true;
    ++generation.current;
    setBusy(true); setError(""); setNotice("");
    const remember = (value: Change | null) => {
      setPending(value);
      try {
        if (value) sessionStorage.setItem(storageKey, JSON.stringify(value));
        else sessionStorage.removeItem(storageKey);
      } catch { /* The in-memory retry retains the original request. */ }
    };
    remember(change);
    try {
      const saved = await api.saveReceptionSample(eventId, change.id, change.body);
      remember(null);
      setData((d) => d && ({ ...d, samples: [...d.samples.filter((s) => s.id !== saved.id), saved] }));
      setNotice(sampleTitle(saved) + (saved.voided ? " 제외됨" : " 저장됨"));
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status >= 400 && e.status < 500) {
        remember(null);
        setError(e.message);
      } else setError("저장 확인이 필요합니다. 연결 후 같은 기록을 다시 전송해 주세요.");
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
      void reload();
    }
  }

  const available = data?.stations ?? [];
  const stations = available.slice();
  for (const sample of data?.samples ?? []) {
    if (!stations.some((s) => stationKey(s) === stationKey(sample))) {
      stations.push({ layout_id: sample.layout_id, layout_revision: sample.layout_revision, layout_name: "이전 배치", station_id: sample.station_id, label: sample.station_label });
    }
  }
  const matchesBaseline = (s: Station) => !!baseline && s.layout_id === baseline.layout_id && s.layout_revision === baseline.layout_revision;
  const preferred = baseline ? available.filter(matchesBaseline) : available;
  const station = stations.find((s) => stationKey(s) === selected)
    ?? (preferred.length === 1 ? preferred[0] : !baseline && stations.length === 1 ? stations[0] : undefined);
  const offset = data?.utc_offset_minutes ?? 0;
  const today = venueDateTime(new Date().toISOString(), offset).slice(0, 10);
  const dateMismatch = mode === "field" && data && today !== data.event_date;
  const locked = busy || !!pending;
  async function arrive(at: string) {
    if (!station || locked) return;
    const ok = await save({ id: crypto.randomUUID(), body: { mode, expected_version: 0, expected_layout_revision: station.layout_revision, layout_id: station.layout_id,
      station_id: station.station_id, arrived_at: at, started_at: null, finished_at: null, voided: false } });
    if (ok) { setManual(false); setManualTime(""); }
  }
  const rows = (data?.samples ?? []).filter((s) => station && stationKey(s) === stationKey(station))
    .sort((a, b) => Date.parse(a.arrived_at) - Date.parse(b.arrived_at) || a.number - b.number);
  const active = rows.filter((s) => !s.voided && !s.finished_at);
  const done = rows.filter((s) => !s.voided && s.finished_at).reverse();
  const excluded = rows.filter((s) => s.voided).reverse();
  const canAdd = station && available.some((s) => stationKey(s) === stationKey(station));
  const renderRows = (list: ReceptionSample[]) => <ul className="frc-list">{list.map((s) =>
    <SampleRow key={s.id + "/" + s.version} sample={s} offset={offset} disabled={locked} readOnly={readOnly} save={save} />)}</ul>;
  return <section className="frc-panel" aria-label="접수 기록">
    {loadError && <p role="alert" className="frc-error">{loadError} <Button onClick={() => void reload()}>다시 불러오기</Button></p>}
    {!data && !loadError && <p role="status">접수 기록을 불러오는 중…</p>}
    <div role="status" className="frc-message">{notice}</div>
    {error && <p role="alert" className="frc-error">{error}</p>}
    {pending && !busy && !readOnly && <div className="frc-retry">확인되지 않은 기록이 있습니다. <Button onClick={() => void save(pending)}>같은 기록 다시 전송</Button></div>}
    {data && <>
      {stations.length === 0 ? <div className="frc-empty"><h2>접수대가 없습니다</h2>
        {readOnly ? <p>행사 담당자가 배치에 접수대를 추가하면 여기에 표시됩니다.</p> :
          layouts.map((layout) => <LinkButton key={layout.id} href={`/layouts/${layout.id}?view=top`}>{layout.name} 편집</LinkButton>)}</div> :
        stations.length === 1 && station ? <h2>{station.label}</h2> :
        <label className="frc-select">기록할 접수대<select value={station ? stationKey(station) : ""} disabled={locked}
          onChange={(e) => {
            setSelected(e.target.value); setManual(false); setManualTime(""); setNotice("");
            try { sessionStorage.setItem(stationStorageKey, e.target.value); } catch { /* Current selection stays available in memory. */ }
          }}>
          <option value="" disabled>배치와 접수대를 선택하세요</option>
          {stations.map((s) => <option key={stationKey(s)} value={stationKey(s)}>{s.label} · {s.layout_name} v{s.layout_revision}{matchesBaseline(s) ? " (선택한 예측)" : ""}</option>)}
        </select></label>}
      {baseline && ((station && !matchesBaseline(station)) || (!station && !preferred.length && stations.length > 0)) &&
        <p className="frc-caption">선택한 예측은 {baseline.layout_name} v{baseline.layout_revision}입니다. 다른 배치 기록은 비교에서 제외됩니다.</p>}
      {station && <>
        {canAdd && !readOnly && <p className="frc-caption">줄에 서면 도착을 누르고, 같은 번호에서 접수 시작·종료를 누르세요.</p>}
        {canAdd && !readOnly && <div className="frc-record-actions">
          <Button variant="primary" disabled={locked || !!dateMismatch} onClick={() => void arrive(new Date().toISOString())}>도착 기록</Button>
          <Button disabled={locked} aria-expanded={manual} onClick={() => {
            if (!manual && !manualTime) setManualTime((mode === "field" ? data.event_date : today) + "T" + venueDateTime(new Date().toISOString(), offset).slice(11));
            setManual(!manual);
          }}>시각 직접 입력</Button>
        </div>}
        {dateMismatch && !readOnly && <p className="frc-caption">행사일({data.event_date})에 관찰한 시각을 직접 입력하세요.</p>}
        {manual && !readOnly && <form className="frc-form" onSubmit={(e) => { e.preventDefault(); const at = instantFromVenue(manualTime, offset); if (at) void arrive(at); }}>
          <label>도착 시각 (행사 현지)<input type="datetime-local" step="1" required value={manualTime}
            onChange={(e) => setManualTime(e.target.value)} /></label>
          <Button type="submit" disabled={locked}>도착 시각 저장</Button>
        </form>}
        <div className="frc-summary"><span>대기 <b>{active.filter((s) => !s.started_at).length}</b></span>
          <span>접수 중 <b>{active.filter((s) => s.started_at).length}</b></span><span>완료 <b>{done.length}</b></span></div>
        {active.length > 0 && renderRows(active)}
        {done.length > 0 && <details className="frc-history"><summary>완료 기록 {done.length}건</summary>{renderRows(done)}</details>}
        {excluded.length > 0 && <details className="frc-history"><summary>제외한 기록 {excluded.length}건</summary>{renderRows(excluded)}</details>}
        {done.length > 0 && <div><Button onClick={compare}>기록과 예측 비교</Button></div>}
      </>}
    </>}
  </section>;
}
