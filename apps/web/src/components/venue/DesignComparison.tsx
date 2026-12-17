"use client";

import { ArrowLeft, Printer } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { api, type BookingStockReport, type LayoutContext, type LayoutRevisionOut } from "@/lib/api";
import { aisleWidth } from "@/lib/aislePaths";
import { InstallationSheet, seating } from "./InstallationSheet";
import { InstallationChecks } from "./InstallationChecks";
import { sightStatus, type SightView } from "./SightlineReport";
import ShareControls from "@/components/workspace/ShareControls";
import BuildingFlowPanel from "@/components/workspace/BuildingFlowPanel";
import { ReviewHistory, useRevisionReviews } from "@/components/workspace/DesignReview";
import { ReadOnlyWorkspace } from "@/components/workspace/WorkspaceGate";
import "./design-comparison.css";

const RevisionTour = dynamic(() => import("@/components/walkthrough/ApiWalkthrough").then((m) => m.LayoutWalkthrough), { ssr: false });

function RevisionField({ label, revision, latest, onChange }: {
  label: string; revision: number; latest: number; onChange: (revision: number) => void;
}) {
  return <label>{label} <input aria-label={label} type="number" min={0} max={latest} step={1}
    defaultValue={revision} onChange={event => {
      const input = event.currentTarget;
      if (input.validity.valid && Number.isInteger(input.valueAsNumber)) onChange(input.valueAsNumber);
    }} onBlur={event => { event.currentTarget.value = String(revision); }} /> / {latest}</label>;
}

function RevisionDifference({ primary, other }: { primary: LayoutContext["layout"]; other: LayoutRevisionOut }) {
  const a = seating(primary), b = seating(other);
  const before = primary.report.seat_access, after = other.report.seat_access;
  const signed = (v: number, digits = 0) => (v > 0 ? "+" : "") + v.toFixed(digits);
  return <section className="design-delta" aria-label="두 배치의 수치 차이">
    <h2>{primary.name} r{primary.revision} → {other.name} r{other.revision}</h2>
    <dl><div><dt>등록한 설치 좌석 변화</dt><dd>{signed(b.seats - a.seats)}석</dd></div>
      {(a.seats > 0 || b.seats > 0) && <div><dt>보행 접근 좌석</dt><dd>
        {before || !a.seats ? `${before?.reachable ?? 0}석` : "기록 없음"} → {after || !b.seats ? `${after?.reachable ?? 0}석` : "기록 없음"}
        {before && after && (before.unassessed || after.unassessed ? ` · 미판정 ${before.unassessed} → ${after.unassessed}석`
          : ` (${signed(after.reachable - before.reachable)}석)`)}
      </dd></div>}
      {(a.unknown > 0 || b.unknown > 0) && <div><dt>좌석 수 미입력 물품</dt><dd>{a.unknown}개 → {b.unknown}개</dd></div>}
      {primary.doc.dimensions?.map((d) => {
        const match = other.doc.dimensions?.find((v) => v.id === d.id && v.target_kind === d.target_kind && v.target_id === d.target_id && v.object_id === d.object_id);
        if (!match) return null;
        const before = primary.report.dimensions?.find((v) => v.id === d.id)?.distance_m;
        const after = other.report.dimensions?.find((v) => v.id === d.id)?.distance_m;
        if (before == null || after == null) return null;
        return <div key={d.id}><dt>{d.label}</dt><dd>{before.toFixed(3)} → {after.toFixed(3)} m ({signed(after - before, 3)} m)</dd></div>;
      })}
      {primary.doc.sightlines?.map(line => {
        const match = other.doc.sightlines?.find(s => s.id === line.id);
        if (!match) return null;
        const a = primary.report.sightlines?.find(s => s.id === line.id), b = other.report.sightlines?.find(s => s.id === line.id);
        return <div key={line.id}><dt>{line.label}</dt><dd>{sightStatus(a)} → {sightStatus(b)}</dd></div>;
      })}
      {primary.doc.aisle_paths?.map(path => {
        const otherPath = other.doc.aisle_paths?.find(p => p.id === path.id);
        if (!otherPath) return null;
        if (JSON.stringify(path.points) !== JSON.stringify(otherPath.points))
          return <div key={path.id}><dt>{path.label}</dt><dd>경로 변경 · 각 도면에서 확인</dd></div>;
        const before = primary.report.aisle_paths?.find(m => m.id === path.id);
        const after = other.report.aisle_paths?.find(m => m.id === path.id);
        return <div key={path.id}><dt>{path.label} 최소 폭</dt><dd>{aisleWidth(before)} → {aisleWidth(after)}
          {before?.width_m != null && after?.width_m != null && ` (${signed(after.width_m - before.width_m, 3)} m)`}</dd></div>;
      })}
    </dl>
  </section>;
}

export default function DesignComparison({ layoutId, initialRevision }: { layoutId: string; initialRevision?: number }) {
  const viewer = useContext(ReadOnlyWorkspace);
  const [context, setContext] = useState<LayoutContext | null>(null);
  const [target, setTarget] = useState("");
  const [targetRevision, setTargetRevision] = useState<number | null>(null);
  const [walk, setWalk] = useState(false);
  const [seatView, setSeatView] = useState<{view: SightView; layout: LayoutContext["layout"]}>();
  const [number, setNumber] = useState(0);
  const [booking, setBooking] = useState<{ key: string; report?: BookingStockReport; error?: string }>();
  const bookingRequest = useRef(0);
  const bookingKey = `${layoutId}:${number}`;
  const hasBookingFloors = Boolean(context?.event && context.floors.length > 1 && context.team_catalog_enabled);
  const readBooking = useCallback(async () => {
    const request = ++bookingRequest.current;
    try {
      const report = await api.reservedBookingStock(layoutId, number);
      if (request === bookingRequest.current) setBooking({ key: bookingKey, report });
      return report;
    } catch (error) {
      if (request === bookingRequest.current) setBooking({ key: bookingKey, error: error instanceof Error ? error.message : "예약 집기 수량을 확인하지 못했습니다." });
      throw error;
    }
  }, [layoutId, number, bookingKey]);
  useEffect(() => {
    if (hasBookingFloors) void readBooking().catch(() => {});
    return () => { bookingRequest.current++; };
  }, [hasBookingFloors, readBooking]);
  const currentBooking = booking?.key === bookingKey ? booking : undefined;
  const awaitingStock = hasBookingFloors && !currentBooking?.report;
  function procurement(layout: LayoutContext["layout"]) {
    if (awaitingStock) return { supply: [] };
    const report = currentBooking?.report;
    if (!report || report.reserved_scope.length < 2 || report.reserved_layout_id !== layout.id || report.reserved_revision !== layout.revision) return {};
    return {
      supply: report.rows.flatMap(row => row.shortfall == null ? [] : [{ label: row.label, required: row.required, shortfall: row.shortfall }]),
      supplyScope: `행사 시간대 가용 수량 기준 · 건물 합계 · ${report.reserved_scope.map(floor => `${floor.floor_name} r${floor.revision}`).join(" / ")}`,
    };
  }
  const [historical, setHistorical] = useState<LayoutRevisionOut | null>(null);
  const [checksReady, setChecksReady] = useState("");
  const [loadedTarget, setLoadedTarget] = useState<LayoutRevisionOut | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    api.getLayout(layoutId).then((value) => {
      if (!active) return;
      if (initialRevision != null && initialRevision > value.layout.revision) {
        setError(`이 배치에는 r${initialRevision} 버전이 없습니다.`);
        return;
      }
      setContext(value);
      setNumber(initialRevision ?? value.layout.revision);
      setTarget(window.location.hash === "#installation-sheet" ? "" :
        value.layouts.find(option => option.id !== layoutId && (option.floor_id ?? null) === (value.layout.doc.floor_id ?? null))?.id ?? "");
      setTargetRevision(null);
    }).catch((e: Error) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [layoutId, initialRevision]);
  useEffect(() => {
    if (!context || number === context.layout.revision) return;
    let active = true;
    setError("");
    api.layoutRevision(context.layout.id, number).then((value) => { if (active) setHistorical(value); })
      .catch((e: Error) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [context, number]);
  const targetBrief = context?.layouts.find(l => l.id === target);
  const comparisonNumber = targetRevision ?? targetBrief?.revision;
  useEffect(() => {
    let active = true;
    if (!target || comparisonNumber == null) return;
    setError("");
    api.layoutRevision(target, comparisonNumber).then((value) => { if (active) setLoadedTarget(value); })
      .catch((e: Error) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [target, comparisonNumber]);
  const other = loadedTarget?.id === target && loadedTarget.revision === comparisonNumber ? loadedTarget : null;
  const primary = context?.layout.id === layoutId && context.layout.revision === number ? context.layout
    : historical?.id === layoutId && historical.revision === number ? historical : null;
  const primaryFloor = primary && "venue_geometry" in primary
    ? (primary as LayoutRevisionOut).venue_geometry.floors[0] : context?.venue_geometry.floors[0];
  const primaryHistory = useRevisionReviews(primary);
  const otherHistory = useRevisionReviews(other);
  const reachedAnchor = useRef("");
  useEffect(() => {
    if (!primary) return;
    const hash = window.location.hash;
    const key = `${primary.id}:${primary.revision}${hash}`;
    const exactReview = /^#customer-review-[0-9a-f-]{36}$/.test(hash);
    if (reachedAnchor.current === key || (!exactReview && hash !== "#customer-reviews" && hash !== "#installation-sheet")) return;
    const anchor = document.getElementById(hash.slice(1));
    if (anchor) { anchor.focus(); anchor.scrollIntoView({ block: "start" }); reachedAnchor.current = key; }
  }, [primary, primaryHistory.rows]);
  const tourLayout = seatView?.layout ?? primary;
  if ((walk || seatView) && tourLayout && context) return <main style={{ height: "100dvh" }}>
    <RevisionTour layoutId={tourLayout.id} venueVersionId={context.venue_version_id} revision={tourLayout.revision} doc={tourLayout.doc}
      glbUrl={api.revisionRoomUrl(tourLayout.id, tourLayout.revision)} savedRevision initialMode={seatView ? "fp" : "dollhouse"}
      sight={seatView?.view} onClose={() => {setSeatView(undefined);setWalk(false);}} />
  </main>;
  return <main className="design-compare">
    <header><Link href={viewer ? "/spaces" : `/layouts/${layoutId}`} prefetch={viewer ? null : false}>
      <ArrowLeft size={16} /> {viewer ? "공간 목록으로" : "편집으로"}</Link>
      <button className="et-btn et-btn--secondary" onClick={() => window.print()}
        disabled={awaitingStock || !primaryHistory.ready || Boolean(target && !otherHistory.ready) ||
          Boolean(context?.team_catalog_enabled && checksReady !== layoutId + ":" + number)}><Printer size={16} /> 인쇄</button></header>
    <h1>배치안 비교와 설치 자료</h1>
    {error && <p role="alert">{error}</p>}
    {awaitingStock && (currentBooking?.error ? <p role="alert">{currentBooking.error}{" "}
      <button type="button" className="et-btn et-btn--secondary" onClick={() => void readBooking().catch(() => {})}>예약 수량 다시 확인</button></p>
      : <p role="status">예약에 배정한 층의 집기 수량을 확인하는 중…</p>)}
    {context ? <>
      <p>{context.venue_name} · {primaryFloor?.name}
        {context.event && <> · {context.event.name} · <time dateTime={context.event.event_date}>{context.event.event_date}</time>
          {" "}{context.event.starts_at.slice(0, 5)}–{context.event.ends_at.slice(0, 5)}</>}</p>
      <div className="design-controls">
        {context.event && context.team_catalog_enabled && <Link className="et-btn et-btn--secondary" prefetch={false}
          href={`/events/${context.event.id}/approval`}>예약의 고객 확정 기록</Link>}
        {primary && <button className="et-btn et-btn--secondary" onClick={() => setWalk(true)}>선택한 버전 둘러보기</button>}
        {context.layout.revision > 0 && <RevisionField key={`primary:${context.layout.id}`} label="열람할 리비전"
          revision={number} latest={context.layout.revision} onChange={setNumber} />}
        <label>함께 볼 배치안 <select aria-label="함께 볼 배치안" value={target} onChange={e => { setTarget(e.target.value); setTargetRevision(null); }}>
          <option value="">선택한 배치만 보기</option>{context.layouts.filter(l => (l.floor_id ?? null) === (context.layout.doc.floor_id ?? null)).map((l) => <option key={l.id} value={l.id}>{l.name} · 최신 r{l.revision}</option>)}
        </select></label>
        {targetBrief && comparisonNumber != null && targetBrief.revision > 0 && <RevisionField key={`comparison:${targetBrief.id}`}
          label="비교할 리비전" revision={comparisonNumber} latest={targetBrief.revision} onChange={setTargetRevision} />}
      </div>
      {primary && primaryFloor && !viewer && <ShareControls key={`${layoutId}-${number}`} layoutId={layoutId} revision={number}
        primaryName={primary.name} comparison={other} comparisonPending={Boolean(target && !other && !error)}
        primaryFloor={primaryFloor.name} multipleFloors={context.floors.length > 1} savedBooking={currentBooking?.report}
        readBooking={hasBookingFloors ? readBooking : undefined} hasCadReference={Boolean(primaryFloor.cad_reference)} />}
      {primary && primaryFloor && context.floors.length > 1 && <BuildingFlowPanel key={`flow:${layoutId}:${number}`}
        base={{ layout_id: layoutId, revision: number, layout_name: primary.name, floor_id: primaryFloor.id, floor_name: primaryFloor.name }} />}
      {primary && primaryFloor && context.team_catalog_enabled && <InstallationChecks key={primary.id + ":" + primary.revision}
        layout={primary} floor={primaryFloor} viewer={viewer} onReady={setChecksReady} />}
      {primary && other && <RevisionDifference primary={primary} other={other} />}
      <div className="design-sheets" id="installation-sheet" tabIndex={-1}>{primary && primaryFloor ? <InstallationSheet floor={primaryFloor} layout={primary} {...procurement(primary)}
        drawingUrl={api.installationDxfUrl(primary.id, primary.revision, primaryFloor.id)} onSightView={view => setSeatView({view,layout:primary})}>
        <div id="customer-reviews" tabIndex={-1}><ReviewHistory revision={primary.revision} history={primaryHistory} canBook={!viewer} linkable /></div>
      </InstallationSheet> : <p role="status">선택한 리비전을 여는 중…</p>}
        {other ? <InstallationSheet floor={other.venue_geometry.floors[0]} layout={other} {...procurement(other)}
          drawingUrl={api.installationDxfUrl(other.id, other.revision, other.venue_geometry.floors[0].id)} onSightView={view => setSeatView({view,layout:other})}>
          <ReviewHistory revision={other.revision} history={otherHistory} canBook={!viewer} />
        </InstallationSheet>
          : target && !error && <p role="status">비교할 리비전을 여는 중…</p>}</div>
    </> : !error && <p role="status">도면과 배치안을 여는 중…</p>}
  </main>;
}
