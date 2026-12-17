"use client";

import { SITE_NAME } from "@/lib/brand";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { ArrowLeft, Printer } from "lucide-react";
import { api, ApiError, type ConfirmedOperationsPlan } from "@/lib/api";
import { fmtDateTime, fmtDuration, fmtNum } from "@/lib/format";
import { watchOperationsPlan } from "@/lib/operationsPlanUpdates";
import { receptionStartNotice } from "@/lib/receptionHandoff";
import { Button } from "@/components/ui/Button";
import "./operations-plan.css";

function SheetTable({ title, columns, rows }: { title: string; columns: string[]; rows: ReactNode[][] }) {
  return <section className="op-sheet-section">
    <h2>{title}</h2>
    <div className="op-sheet-table">
      <table aria-label={title}>
        <thead><tr>{columns.map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
        <tbody>{rows.map(([label, ...cells], i) => <tr key={i}>
          <th scope="row">{label}</th>
          {cells.map((cell, j) => <td key={j}>{cell}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
  </section>;
}

function HandoffSheet({ plan }: { plan: ConfirmedOperationsPlan }) {
  const sheet = plan.sheet;
  const validation = `/events/${plan.event_id}/validation?planVersion=${plan.version}&batch=${plan.selected_batch_id}&view=compare`;
  const schedule = [
    ...sheet.arrivals.filter(slot => slot.count > 0).map(slot => ({ ...slot, label: "도착" })),
    ...sheet.departures.filter(slot => slot.count > 0).map(slot => ({ ...slot, label: "퇴장" })),
  ].sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
  const metrics = [sheet.baseline_metrics, sheet.selected_metrics];
  const notice = receptionStartNotice(sheet);
  const coords = (xy: number[]) => xy.map(n => fmtNum(n, 2)).join(", ");

  return <article className="op-sheet">
    <header className="op-sheet-heading">
      <div className="op-sheet-kicker"><span>행사 운영표</span><strong>{plan.version}판</strong></div>
      <h1>{plan.event_name}</h1>
      <p>{plan.event_date} <span>·</span> {plan.layout_name} · 배치 {plan.layout_revision}판</p>
    </header>
    <section className="op-sheet-decision">
      <p>확정 운영안</p><h2>{plan.option_title}</h2>
      <p>{sheet.selection_detail}</p>
      <nav className="op-sheet-reception" aria-label="확정한 운영안으로 접수">
        <Link href={validation + "&mode=practice"}>접수 연습</Link>
        <Link href={validation + "&mode=field"}>현장 접수 준비</Link>
      </nav>
    </section>
    <dl className="op-sheet-facts">
      <div><dt>참가자</dt><dd>{fmtNum(sheet.participants)}명</dd></div>
      <div><dt>배치에 배정한 인력</dt><dd>{fmtNum(sheet.staff_count)}명</dd></div>
      <div><dt>개장</dt><dd>{sheet.gate_open}</dd></div>
      <div><dt>행사 시작</dt><dd>{sheet.official_start}</dd></div>
    </dl>
    {plan.memo && <section className="op-sheet-note"><h2>인계 메모</h2><p>{plan.memo}</p></section>}
    <div className="op-sheet-columns">
      <SheetTable title="참가자 일정" columns={["시간", "구분", "인원"]}
        rows={schedule.map(slot => [`${slot.start}–${slot.end}`, slot.label, `${fmtNum(slot.count)}명`])} />
      {sheet.staff_shifts.length > 0 ? <SheetTable title="근무 배치" columns={["담당 · 위치", "근무 시간", "인원"]}
        rows={sheet.staff_shifts.map(row => [<>{row.role}<small>{row.station}</small></>, `${row.start}–${row.end}`, `${row.count}명`])} />
        : <section className="op-sheet-section"><h2>근무 배치</h2><p>배정된 근무가 없습니다.</p></section>}
    </div>
    {notice && <p className="op-sheet-timing"><strong>접수 일정 확인</strong> {notice}</p>}
    {sheet.reception.length > 0 && <SheetTable title="접수 창구" columns={["접수대", "기준안", "확정안"]}
      rows={sheet.reception.map(row => [row.station, `${row.previous_units}곳`, `${row.units}곳`])} />}
    {sheet.furniture_moves.length > 0 && <SheetTable title="가구 이동" columns={["가구", "기존 중심 (m)", "이동할 중심 (m)"]}
      rows={sheet.furniture_moves.map(row => [row.label, coords(row.from_m), coords(row.to_m)])} />}
    <SheetTable title={`시뮬레이션 예상 · 공통 ${plan.paired_seeds}회 평균`} columns={["지표", "기준안", "확정안"]}
      rows={[
        ["평균 대기", ...metrics.map(m => m.wait_s == null ? "—" : fmtDuration(m.wait_s))],
        ["최대 대기 인원", ...metrics.map(m => m.queue_peak == null ? "—" : fmtNum(m.queue_peak, 1) + "명")],
        ["최고 밀도", ...metrics.map(m => m.density == null ? "—" : fmtNum(m.density, 2) + "명/㎡")],
      ]} />
    <p className="op-sheet-comparison">{sheet.comparison_note}</p>
    <footer><strong>{SITE_NAME}</strong><span>{fmtDateTime(plan.confirmed_at)} 확정 · {plan.version}판</span></footer>
  </article>;
}

export default function OperationsPlanPage({ eventId, version, invalid }: { eventId: string; version?: number; invalid: boolean }) {
  const [plan, setPlan] = useState<ConfirmedOperationsPlan | null>();
  const [error, setError] = useState("");
  const [missing, setMissing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [resultId, setResultId] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const path = `/events/${eventId}/operations-plan`;
  useEffect(() => {
    if (!plan) return;
    const previous = document.title;
    const title = `${plan.event_name} · 행사 운영표 ${plan.version}판`;
    document.title = title;
    return () => { if (document.title === title) document.title = previous; };
  }, [plan]);
  useEffect(() => {
    if (invalid) return;
    let active: AbortController | undefined;
    async function reload() {
      active?.abort();
      const controller = new AbortController();
      active = controller;
      const { signal } = controller;
      setRefreshing(true);
      setError("");
      setMissing(false);
      try {
        const value = await api.getOperationsPlan(eventId, version, signal);
        if (signal.aborted) return;
        setPlan(value);
        if (!value) {
          const results = await api.listEventBatches(eventId);
          if (!signal.aborted) setResultId(results[0]?.id ?? "");
        }
      } catch (cause) {
        if (signal.aborted) return;
        setPlan(undefined);
        setMissing(cause instanceof ApiError && cause.status === 404);
        setError(cause instanceof ApiError ? cause.message : "서버에 연결하지 못했습니다.");
      } finally {
        if (!signal.aborted) setRefreshing(false);
      }
    }
    const timer = window.setTimeout(() => void reload(), 0);
    const detach = version === undefined ? watchOperationsPlan(eventId, () => void reload()) : undefined;
    return () => { window.clearTimeout(timer); detach?.(); active?.abort(); };
  }, [eventId, version, invalid, attempt]);

  return <main className="op-sheet-page">
    <nav className="op-sheet-nav" aria-label="운영표 도구">
      <Link href="/events"><ArrowLeft size={16} />행사 목록</Link>
      {plan && <Button disabled={refreshing} icon={<Printer size={16} />} onClick={() => window.print()}>운영표 인쇄</Button>}
    </nav>
    {plan && <>
      <HandoffSheet plan={plan} />
      <nav className="op-sheet-links" aria-label="운영표 자료">
        <Link href={`/simulation-batches/${plan.baseline_id}#operations-study`}>운영안 비교 보기</Link>
        {plan.version > 1 && <Link href={`${path}?version=${plan.version - 1}`}>이전 판 보기</Link>}
        {version === undefined ? <Link href={`${path}?version=${plan.version}`}>이 판의 고정 링크</Link>
          : <Link href={path}>최신 운영표 보기</Link>}
      </nav>
    </>}
    {(invalid || error || plan === null) && <section className="op-sheet-empty">
      <h1>행사 운영표</h1>
      {invalid || error ? <><p role="alert">{invalid ? "올바른 운영표 판 번호를 입력하세요." : error}</p>
        {(version !== undefined || invalid) && <Link href={path}>최신 운영표 열기</Link>}
        {!missing && !invalid && <Button onClick={() => setAttempt(n => n + 1)}>다시 불러오기</Button>}</>
        : <><p>아직 확정한 운영안이 없습니다.</p>
          {resultId ? <Link href={`/simulation-batches/${resultId}#operations-study`}>최근 행사 결과에서 운영안 비교</Link>
            : <p>행사 결과에서 운영안을 비교하고 사용할 안을 확정하세요.</p>}</>}
    </section>}
    {!plan && !invalid && !error && plan !== null && <p role="status" className="op-sheet-empty">운영표를 불러오는 중…</p>}
  </main>;
}
