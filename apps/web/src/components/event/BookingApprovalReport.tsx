"use client";

import { ArrowLeft, ArrowUpRight, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useContext, useEffect, useState } from "react";
import { ActiveWorkspace } from "@/components/workspace/WorkspaceGate";
import { api, type BookingApprovalComparison, type BookingApprovalMetrics } from "@/lib/api";
import "./booking-approval-report.css";

const timestamp = new Intl.DateTimeFormat("ko-KR", {
  year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit", timeZoneName: "short",
});

function Timestamp({ value }: { value: string }) {
  return <time dateTime={value}>{timestamp.format(new Date(value))}</time>;
}

function duration(seconds: number) {
  if (seconds === 0) return "1초 미만";
  const units = [[86400, "일"], [3600, "시간"], [60, "분"], [1, "초"]] as const;
  const parts = [];
  let remaining = seconds;
  for (const [size, label] of units) {
    const value = Math.floor(remaining / size);
    if (value) parts.push(`${value}${label}`);
    remaining %= size;
  }
  return parts.join(" ");
}

function elapsed(row: BookingApprovalMetrics) {
  return row.elapsed_seconds != null ? duration(row.elapsed_seconds) : "고객 확정 대기 중";
}

function BookingRecord({ row, previous = false, paired = false }: { row: BookingApprovalMetrics; previous?: boolean; paired?: boolean }) {
  const receipt = row.approved_layout_id && row.approved_revision != null && row.approved_review_id
    ? `/layouts/${row.approved_layout_id}/compare?revision=${row.approved_revision}#customer-review-${row.approved_review_id}` : null;
  return <section className="approval-record" aria-label={previous ? "이전 예약" : "이번 예약"}>
    <div className="approval-record__heading">
      <span>{previous ? "이전 예약 · 복사한 확정안" : "이번 예약 · 첫 고객 확정"}</span>
      <h2>{row.event_name}</h2>
    </div>
    {!paired && <p className="approval-record__elapsed">{elapsed(row)}</p>}
    <dl>
      <div><dt>예약 생성</dt><dd><Timestamp value={row.created_at} /></dd></div>
      <div><dt>고객 확정</dt><dd>{row.approved_at ? <Timestamp value={row.approved_at} /> : "아직 접수되지 않음"}</dd></div>
      {!paired && <>
        <div><dt>배치 수정 저장</dt><dd>{row.saved_edit_batches.toLocaleString("ko-KR")}회</dd></div>
        <div><dt>고객 수정 요청</dt><dd>{row.change_request_count.toLocaleString("ko-KR")}건</dd></div>
      </>}
    </dl>
    {receipt && <div className="approval-record__receipt">
      <p>{row.approved_option && `${row.approved_option.toUpperCase()}안 · `}{row.approved_layout_name} r{row.approved_revision}</p>
      <Link prefetch={false} href={receipt}>{previous ? "이전 확정 배치 열기" : "이번 확정 배치 열기"} <ArrowUpRight size={15} aria-hidden="true" /></Link>
    </div>}
  </section>;
}

const baselineNotes = {
  previous_booking: "대기 중인 예약의 저장 횟수와 수정 요청은 조회 시각까지 집계합니다.",
  design_project: "공간 설계 프로젝트의 확정안에서 시작한 예약입니다. 비교할 이전 예약이 없습니다.",
  unlinked: "이 예약에는 이전 예약의 고객 확정안이 연결되어 있지 않습니다.",
  unavailable: "연결된 원본의 확정 기록을 확인할 수 없어 이전 예약과 비교할 수 없습니다.",
};

function Comparison({ current, previous }: { current: BookingApprovalMetrics; previous: BookingApprovalMetrics }) {
  const delta = current.elapsed_seconds != null && previous.elapsed_seconds != null
    ? current.elapsed_seconds - previous.elapsed_seconds : null;
  return <div className="approval-difference"><table aria-labelledby="approval-comparison-title" aria-describedby="approval-comparison-result">
    <caption><h2 id="approval-comparison-title">이전 예약과 비교</h2>
      <p id="approval-comparison-result">{delta == null ? baselineNotes.previous_booking : delta === 0 ? "초 단위로 같은 시간에 확정됐습니다."
        : <>이번 예약은 <strong>{duration(Math.abs(delta))} {delta < 0 ? "짧게" : "길게"}</strong> 걸렸습니다.</>}</p>
    </caption>
    <thead><tr><th scope="col">항목</th><th scope="col">이번 예약</th><th scope="col">이전 예약</th></tr></thead>
    <tbody>
      <tr><th scope="row">고객 확정까지</th><td>{elapsed(current)}</td><td>{elapsed(previous)}</td></tr>
      <tr><th scope="row">배치 수정 저장</th><td>{current.saved_edit_batches.toLocaleString("ko-KR")}회</td><td>{previous.saved_edit_batches.toLocaleString("ko-KR")}회</td></tr>
      <tr><th scope="row">고객 수정 요청</th><td>{current.change_request_count.toLocaleString("ko-KR")}건</td><td>{previous.change_request_count.toLocaleString("ko-KR")}건</td></tr>
    </tbody>
  </table></div>;
}

function Report({ data }: { data: BookingApprovalComparison }) {
  const { current, previous } = data;
  return <>
    {previous ? <Comparison current={current} previous={previous} />
      : <p className="approval-baseline">{baselineNotes[data.source_kind]}</p>}
    <div className="approval-records"><BookingRecord row={current} paired={Boolean(previous)} />{previous && <BookingRecord row={previous} previous paired />}</div>
    <details className="approval-definition"><summary>시간과 건수 집계 기준</summary>
      <ul>
        <li>예약 생성부터 고객의 배치 확정까지 달력상 흐른 시간입니다. 고객 답변을 기다린 시간과 비근무 시간도 포함합니다.</li>
        <li>이번 예약은 첫 확정까지, 이전 예약은 복사한 바로 그 확정안까지 셉니다. 확정 대기 중인 예약은 조회 시각까지 집계합니다.</li>
        <li>배치 수정 저장은 예약의 모든 대안과 소속 층에서 변경사항을 저장한 횟수입니다. 최초 배치와 도면의 자동 반영은 제외합니다.</li>
        <li>고객 수정 요청은 이 기간에 접수한 수정 요청 응답의 건수입니다.</li>
      </ul>
    </details>
    <p className="approval-asof">조회 기준 <Timestamp value={data.as_of} /></p>
  </>;
}

export default function BookingApprovalReport({ eventId }: { eventId: string }) {
  const workspace = useContext(ActiveWorkspace);
  return <WorkspaceBookingReport key={`${workspace ?? "local"}:${eventId}`} workspace={workspace} eventId={eventId} />;
}

function WorkspaceBookingReport({ workspace, eventId }: { workspace: string | null; eventId: string }) {
  const [data, setData] = useState<BookingApprovalComparison | null>(null);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!workspace) return;
    let active = true;
    setLoading(true);
    setError("");
    api.bookingApprovalComparison(eventId).then(result => { if (active) setData(result); })
      .catch((e: Error) => { if (active) setError(e.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [eventId, workspace, refresh]);
  return <main className="approval-report">
    <Link className="approval-back" href="/events"><ArrowLeft size={16} aria-hidden="true" /> 행사 목록으로</Link>
    <header><div><h1>고객 확정 기록</h1><p>예약 생성부터 배치 확정까지 고객 응답 대기와 비근무 시간을 포함합니다.</p></div>
      {workspace && <button type="button" className="et-btn et-btn--secondary" disabled={loading} onClick={() => setRefresh(n => n + 1)}>
        <RefreshCw size={15} aria-hidden="true" /> 새로 확인</button>}</header>
    {!workspace ? <p>확정 기록을 보려면 <Link href={`/account?next=${encodeURIComponent(`/events/${eventId}/approval`)}`}>팀 계정으로 로그인하세요.</Link></p>
      : error ? <p role="alert">확정 기록을 불러오지 못했습니다. {error}</p>
      : data ? <Report data={data} /> : <p role="status">예약의 고객 확정 기록을 여는 중…</p>}
  </main>;
}
