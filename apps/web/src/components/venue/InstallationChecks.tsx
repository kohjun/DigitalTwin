"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { api, type FieldReading, type Floor, type InstallationLog, type LayoutOut } from "@/lib/api";
import { MeasuredPlan } from "./MeasuredPlan";
import { downloadCsv } from "./InstallationSheet";
import "./installation-checks.css";

type Target = InstallationLog["targets"][number];
type RecordRow = InstallationLog["records"][number];
const kinds = { aisle: "통로 최소 폭", dimension: "가장자리 간격", stock: "모델별 수량" };
const valueText = (n: number, unit: Target["unit"]) => unit === "count" ? n + "개" : (n / 1000).toFixed(3) + " m";
const differenceText = (n: number, unit: Target["unit"]) => (n > 0 ? "+" : "") + n + (unit === "count" ? "개" : " mm");
const keyOf = (t: Target) => t.kind + ":" + t.key;

function exportChecks(layout: LayoutOut, floor: Floor, records: RecordRow[]) {
  const rows: (string | number)[][] = [["배치안", "배치 ID", "리비전", "층", "측정 항목", "항목 ID", "대상", "단위",
    "설계", "실측", "편차(실측-설계)", "허용 편차(±)", "설계 편차 판정", "측정자", "접수시각(UTC)", "현장 메모",
    "측정 시작 X(m)", "측정 시작 Y(m)", "측정 끝 X(m)", "측정 끝 Y(m)", "배치 최소 폭(mm)", "현장 최소 폭 판정", "집계한 배치 물품 ID"]];
  for (const { target: t, reading: r, difference, within_tolerance, recorded_at, meets_minimum } of records) {
    rows.push([layout.name, layout.id, layout.revision, floor.name, kinds[t.kind], t.key, t.label, t.unit === "count" ? "개" : "mm",
      t.planned, r.actual, difference, r.tolerance, within_tolerance ? "범위 이내" : "범위 초과", r.measured_by, recorded_at, r.note ?? "",
      ...(t.section ? t.section.flat() : ["", "", "", ""]), t.minimum ?? "", meets_minimum == null ? "" : meets_minimum ? "충족" : "미달",
      t.object_ids?.length ? JSON.stringify(t.object_ids) : ""]);
  }
  downloadCsv(`${layout.name}-r${layout.revision}-현장실측.csv`, rows);
}

export function InstallationChecks({ layout, floor, viewer, onReady }: {
  layout: LayoutOut; floor: Floor; viewer: boolean; onReady: (key: string) => void;
}) {
  const heading = useId();
  const panel = useRef<HTMLElement>(null);
  const focused = useRef(false);
  const [log, setLog] = useState<InstallationLog | null>(null);
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const pending = useRef(false);
  const retry = useRef<{ fields: string; id: string } | null>(null);
  const id = layout.id, revision = layout.revision;
  useEffect(() => {
    let active = true;
    setLoading(true); setError("");
    onReady("");
    api.installationLog(id, revision).then(data => { if (active) { setLog(data); onReady(id + ":" + revision); } })
      .catch(e => { if (active) setError(e.message); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [id, revision, reload, onReady]);
  const targets = log?.targets ?? [], records = log?.records ?? [];
  const target = targets.find(t => keyOf(t) === selected) ?? targets[0];
  const counted = target?.unit === "count";
  useEffect(() => {
    if (log && !focused.current && window.location.hash === "#installation-checks") {
      focused.current = true;
      panel.current?.focus();
    }
  }, [log]);
  const latest = new Map<string, RecordRow>();
  for (const record of records) {
    const key = keyOf(record.target);
    if (!latest.has(key)) latest.set(key, record);
  }
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!target || pending.current) return;
    const form = e.currentTarget;
    const data = new FormData(form);
    const input: Omit<FieldReading, "submission_id"> = { kind: target.kind, key: target.key, planned: target.planned,
      actual: Math.round(Number(data.get("actual")) * (counted ? 1 : 1000)), tolerance: Number(data.get("tolerance")),
      measured_by: String(data.get("person")).trim(), note: String(data.get("note")).trim() };
    const fields = JSON.stringify(input);
    if (retry.current?.fields !== fields) retry.current = { fields, id: crypto.randomUUID() };
    pending.current = true; setBusy(true); setError(""); setStatus("");
    try {
      const record = await api.recordInstallation(id, revision, { ...input, submission_id: retry.current.id });
      setLog(prev => prev && { ...prev, records: [record, ...prev.records.filter(r => r.reading.submission_id !== record.reading.submission_id)] });
      retry.current = null;
      setOpen(false);
      setStatus(`${target.label} 실측을 r${revision}에 기록했습니다.`);
    } catch (err) { setError(err instanceof Error ? err.message : "측정값을 저장할 수 없습니다."); }
    finally { pending.current = false; setBusy(false); }
  }
  return <section ref={panel} tabIndex={-1} id="installation-checks" className="install-checks" aria-labelledby={heading}>
    <div className="install-checks-title"><div><h2 id={heading}>현장 설치 검수</h2>
      <small>{floor.name} · {layout.name} · <a href={`/layouts/${id}/compare?revision=${revision}#installation-checks`}
        aria-label={`r${revision} 현장 검수 고정 주소`}>r{revision} 고정 주소</a></small></div>
      <div className="install-actions">
        {!viewer && target && <button type="button" aria-expanded={open} disabled={busy || loading}
          onClick={() => {setOpen(!open); setStatus("");}}>{open ? "입력 닫기" : "실측 기록하기"}</button>}
        {records.length > 0 && <button type="button" onClick={() => exportChecks(layout, floor, records)}>현장 실측 CSV</button>}
      </div></div>
    {records.length > 0 && <p>측정 {latest.size} / {targets.length}개 항목 · 최근 측정 허용 범위 초과 {[...latest.values()].filter(r => !r.within_tolerance).length}개</p>}
    {open && target && !viewer && <form aria-label="현장 실측 기록" onSubmit={save}>
      <fieldset disabled={busy || loading}><legend>측정 대상</legend>
        <label>설치 항목<select value={keyOf(target)} onChange={e => {setSelected(e.target.value); setError("");}}>
          {Object.entries(kinds).map(([kind, label]) => targets.some(t => t.kind === kind) &&
            <optgroup key={kind} label={label}>{targets.filter(t => t.kind === kind).map(t =>
              <option key={t.key} value={keyOf(t)}>{t.label} · {valueText(t.planned, t.unit)}</option>)}</optgroup>)}
        </select></label>
        {(target.section || Boolean(target.object_ids?.length)) && <details key={keyOf(target)}><summary>도면에서 측정 위치 보기</summary>
          <MeasuredPlan floor={floor} layout={layout} highlighted={new Set(target.object_ids)}
            detail={{ points: floor.spaces.flatMap(s => s.boundary), caption: target.label + (counted ? ` · 표시한 집기 ${target.planned}개` : " 측정 구간") }}>
            {target.section && <><line x1={target.section[0][0]} y1={target.section[0][1]} x2={target.section[1][0]} y2={target.section[1][1]}
              stroke="#952c16" strokeWidth=".09" />
            {target.section.map(([x,y],i) => <circle key={i} cx={x} cy={y} r=".09" fill="#952c16" />)}</>}
          </MeasuredPlan>{target.section && <small>도면 좌표 (m) · {target.section.map(p => "(" + p.map(n => +n.toFixed(3)).join(", ") + ")").join(" → ")}</small>}</details>}
      </fieldset>
      <fieldset disabled={busy || loading}><legend>설계값 {valueText(target.planned, target.unit)}과 비교</legend>
        {target.minimum != null && <small>이 배치의 지정 최소 폭 {valueText(target.minimum,"mm")}</small>}
        <div className="install-inputs" key={keyOf(target)}>
          <label>{counted ? "현장 수량 (개)" : "현장 실측 (m)"}<input name="actual" type="number" min="0" max={counted ? 2147483647 : 2147483.647}
            inputMode={counted ? "numeric" : "decimal"} step={counted ? "1" : "0.001"} required /></label>
          <label>허용 편차 (±{counted ? "개" : "mm"})<input name="tolerance" type="number" inputMode="numeric" min="0"
            max="2147483647" step="1" required defaultValue={counted ? 0 : undefined} /></label>
        </div>
        <label>측정자 또는 담당팀<input name="person" maxLength={80} required pattern=".*\S.*" /></label>
        <label>현장 메모 (선택)<input name="note" maxLength={500} /></label>
        <button className="install-save" type="submit">{busy ? "기록 중…" : "측정값 저장"}</button>
      </fieldset></form>}
    {error && <p role="alert">{error} <button type="button" disabled={busy || loading} onClick={() => setReload(n => n+1)}>다시 불러오기</button></p>}
    {status && <p role="status">{status}</p>}
    {loading && <p role="status">실측 기록을 불러오는 중…</p>}
    {!loading && !error && !records.length && <p>{target ? "이 버전에 기록된 현장 실측이 없습니다." : "도면에 치수선·동선을 지정하거나 카탈로그 집기를 배치하면 현장값과 비교할 수 있습니다."}</p>}
    {records.length > 0 && <ol aria-label="측정 이력">{records.map(({ reading: r, target: t, recorded_at, difference, within_tolerance, meets_minimum }) =>
      <li key={r.submission_id}><div className="install-result-title"><strong>{t.label}
        {latest.get(keyOf(t))?.reading.submission_id !== r.submission_id && <small> · 이전 측정</small>}</strong>
        <span data-outside={!within_tolerance}>{within_tolerance ? "허용 범위 이내" : "허용 범위 초과"}</span></div>
        <dl><div><dt>설계</dt><dd>{valueText(t.planned,t.unit)}</dd></div><div><dt>실측</dt><dd>{valueText(r.actual,t.unit)}</dd></div>
          <div><dt>편차</dt><dd>{differenceText(difference,t.unit)}</dd></div></dl>
        {t.minimum != null && <p className="install-minimum" data-below={meets_minimum === false}>
          지정 최소 폭 {valueText(t.minimum,"mm")} · {meets_minimum ? "충족" : "미달"}</p>}
        <small>{kinds[t.kind]} · 허용 ±{r.tolerance}{t.unit === "count" ? "개" : " mm"} · {r.measured_by} · <time dateTime={recorded_at}>
          {new Date(recorded_at).toLocaleString("ko-KR")}</time></small>{r.note && <p>{r.note}</p>}
      </li>)}</ol>}
  </section>;
}
