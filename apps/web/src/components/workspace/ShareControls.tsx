"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Smartphone, X } from "lucide-react";
import { ApiError, api, shareFloorQuery, type BookingStockReport, type FloorChoice, type LayoutPin, type LayoutRevisionOut, type ShareBrief } from "@/lib/api";

type BookedFloors =
  | { kind: "ready"; version: number; floors: FloorChoice[] }
  | { kind: "unavailable"; reason: string; start?: FloorChoice };

function floorLabel(floor: FloorChoice) {
  return `${floor.floor_name} · ${floor.layout_name} r${floor.revision}`;
}

export default function ShareControls({ layoutId, revision, primaryName, primaryFloor, comparison, comparisonPending, multipleFloors, savedBooking, readBooking, hasCadReference }: {
  layoutId: string; revision: number; primaryFloor: string; multipleFloors: boolean; savedBooking?: BookingStockReport;
  primaryName: string; comparison: LayoutRevisionOut | null; comparisonPending: boolean;
  readBooking?: () => Promise<BookingStockReport>; hasCadReference: boolean;
}) {
  const [canShare, setCanShare] = useState(false);
  const [shares, setShares] = useState<ShareBrief[]>([]);
  const [days, setDays] = useState(7);
  const [allowReview, setAllowReview] = useState(false);
  const [includeCad, setIncludeCad] = useState(false);
  const [panoramaReady, setPanoramaReady] = useState("");
  const [panoramaSelection, setPanoramaSelection] = useState("");
  const panoramaId = useId();
  const [issued, setIssued] = useState<{ url: string; scope: string }>();
  const [paired, setPaired] = useState(false);
  const modeName = useId();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [choices, setChoices] = useState<FloorChoice[]>([]);
  const [selected, setSelected] = useState(() => new Map<string, LayoutPin>());
  const [chosenBooking, setBooking] = useState<BookedFloors | null>();
  const useSaved = chosenBooking === undefined && savedBooking && savedBooking.reserved_scope.length > 1 &&
    savedBooking.reserved_layout_id === layoutId && savedBooking.reserved_revision === revision;
  const booking: BookedFloors | null = useSaved
    ? { kind: "ready", version: savedBooking.version, floors: savedBooking.reserved_scope } : chosenBooking ?? null;
  const awaitingBooking = Boolean(readBooking && !savedBooking && chosenBooking === undefined);
  const pins = booking?.kind === "ready"
    ? booking.floors.slice(1).map(({ layout_id, revision }) => ({ layout_id, revision }))
    : Array.from(selected.values());
  const samePin = comparison?.id === layoutId && comparison.revision === revision;
  const alternative = paired && comparison && !samePin ? { layout_id: comparison.id, revision: comparison.revision } : undefined;
  const pairAvailable = Boolean(comparison && !samePin && !booking && !awaitingBooking);
  const canIssue = canShare && !busy && !awaitingBooking && booking?.kind !== "unavailable" && (!paired || pairAvailable);
  const canIncludeCad = hasCadReference || pins.length > 0 || Boolean(alternative && comparison?.venue_geometry.floors[0]?.cad_reference);
  const single = !paired && !pins.length;
  const canIncludePanorama = single && panoramaReady === `${layoutId}:${revision}`;
  const withPanorama = canIncludePanorama && panoramaSelection === panoramaReady;
  const options = shareFloorQuery(pins, allowReview, canIncludeCad && includeCad, alternative);
  const query = withPanorama ? options + (options ? "&" : "?") + "include_panorama=1" : options;
  const scopeKey = `${paired}:${days}:${booking?.kind === "ready" ? booking.version : ""}:${query}`;
  const link = issued?.scope === scopeKey ? issued.url : "";
  const selectionForm = useRef<HTMLFormElement>(null);
  const previewDialog = useRef<HTMLDialogElement>(null);
  const previewTitle = useId();
  const [previewOpen, setPreviewOpen] = useState(false);
  useEffect(() => {
    if (!canShare || !single) return;
    const controller = new AbortController();
    let timer: number | undefined;
    async function check() {
      try {
        const state = await api.layoutRenderStatus(layoutId, revision, controller.signal, true);
        if (controller.signal.aborted) return;
        if (state.status === "ready") setPanoramaReady(`${layoutId}:${revision}`);
        else if (state.status === "running") timer = window.setTimeout(check, 3500);
      } catch (e) {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "360° 렌더 상태를 확인하지 못했습니다.");
      }
    }
    void check();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [layoutId, revision, canShare, single]);
  useEffect(() => {
    let active = true;
    api.account().then(async (account) => {
      const role = account.workspaces?.find((w) => w.id === account.active)?.role;
      if (role === "editor" || role === "owner") {
        const [list, floors] = await Promise.all([api.listShares(layoutId), multipleFloors ? api.shareOptions(layoutId, revision) : []]);
        if (active) { setCanShare(true); setShares(list); setChoices(floors); }
      }
    }).catch((e: Error) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [layoutId, revision, multipleFloors]);
  function select(floor: string, pin?: LayoutPin) {
    setSelected(prev => {
      const next = new Map(prev);
      if (pin) next.set(floor, pin);
      else next.delete(floor);
      return next;
    });
    setIssued(undefined); setError("");
  }
  async function loadBooking() {
    if (!readBooking) return;
    setBusy(true); setIssued(undefined); setError("");
    try {
      const report = await readBooking();
      const [start] = report.reserved_scope;
      if (!start) {
        setBooking({ kind: "unavailable", reason: "이 예약에는 아직 배정된 집기가 없습니다. 편집기에서 배정하거나 공유할 층을 직접 선택하세요." });
      } else if (start.layout_id !== layoutId || start.revision !== revision) {
        setBooking({ kind: "unavailable", start, reason: `현재 예약의 시작 배치는 ${start.floor_name} · ${start.layout_name} r${start.revision}입니다.` });
      } else {
        setBooking({ kind: "ready", version: report.version, floors: report.reserved_scope });
      }
    } catch (e) {
      setBooking({ kind: "unavailable", reason: e instanceof Error ? e.message : "예약 배정을 불러오지 못했습니다. 다시 시도하세요." });
    } finally { setBusy(false); }
  }
  if (!canShare && !error) return null;
  return <details className="design-share"><summary>고객용 열람 링크</summary>
    <p>고객은 로그인 없이 공간을 둘러보고 설치표를 받을 수 있습니다. 발행한 링크에는 선택한 층과 버전이 보존됩니다.</p>
    <div className="share-publication"><div className="share-plans">
    <fieldset className="share-proposal" disabled={busy}>
      <legend>공유할 배치안</legend>
      <label><input type="radio" name={modeName} checked={!paired}
        onChange={() => { setPaired(false); setError(""); }} /><span><strong>기준안만 공유</strong>
        <small>A안 · {primaryFloor} · {primaryName} r{revision}</small></span></label>
      <label><input type="radio" name={modeName} checked={paired} disabled={!pairAvailable}
        onChange={() => { setPaired(true); setError(""); }} /><span><strong>A안과 B안 함께 공유</strong>
        <small>{comparison ? `B안 · ${primaryFloor} · ${comparison.name} r${comparison.revision}` :
          comparisonPending ? "비교할 버전을 여는 중…" : "위에서 함께 볼 배치안을 선택하세요."}</small></span></label>
      {samePin && <p>두 안이 같은 배치와 버전입니다. 다른 배치안이나 비교할 리비전을 선택하세요.</p>}
      {booking && <p>예약에 배정한 층은 기준안만 발행할 수 있습니다. 두 안을 공유하려면 ‘공유할 층 직접 선택’을 누르세요.</p>}
    </fieldset>
    {readBooking && <div className="share-booking-scope">
      {booking?.kind === "ready" && <section aria-label="예약에 배정한 층">
        <strong role="status">집기를 배정한 {booking.floors.length}개 층으로 발행</strong>
        <ul>{booking.floors.map(f => <li key={f.floor_id}>{f.floor_name} · {f.layout_name} r{f.revision}</li>)}</ul>
      </section>}
      {booking?.kind === "unavailable" && <p role="status">{booking.reason} {booking.start &&
        <a href={`/layouts/${booking.start.layout_id}/compare?revision=${booking.start.revision}`}>배정한 버전 열기</a>}</p>}
      {paired && <p>예약 배정으로 발행하려면 ‘기준안만 공유’를 선택하세요.</p>}
      <div><button type="button" className="et-btn et-btn--secondary" disabled={busy || paired} onClick={() => void loadBooking()}>
        {booking ? "예약 배정 다시 불러오기" : "예약에 배정한 층 불러오기"}</button>
        {(booking || awaitingBooking) && <button type="button" className="et-btn et-btn--secondary" disabled={busy}
          onClick={() => { setBooking(null); setError(""); setIssued(undefined); }}>공유할 층 직접 선택</button>}</div>
    </div>}
    {!booking && !awaitingBooking && choices.length > 0 && <form ref={selectionForm} onSubmit={e => e.preventDefault()} className="share-floor-picker">
      <fieldset disabled={busy}><legend>{paired ? "두 안에 공통으로 포함할 층" : "공개할 층과 배치안"}</legend>
        <p>{paired ? "추가하는 층의 배치와 버전은 A안과 B안에 똑같이 적용됩니다." : `시작 층은 ${primaryFloor} r${revision}입니다. 함께 걸어볼 층을 선택하세요.`}</p>
        {[...new Set(choices.map(c => c.floor_id))].map(id => {
          const options = choices.filter(c => c.floor_id === id);
          const pin = selected.get(id);
          const choice = options.find(c => c.layout_id === pin?.layout_id) ?? options[0];
          return <div className="share-floor-choice" key={id}>
            <label><input type="checkbox" checked={Boolean(pin)} onChange={e => select(id,
              e.target.checked ? { layout_id: choice.layout_id, revision: choice.revision } : undefined)} /> {choice.floor_name}</label>
            {pin && <div><label>배치안<select aria-label={choice.floor_name + " 공개 배치안"} value={pin.layout_id} onChange={e => {
              const layout = options.find(o => o.layout_id === e.target.value)!;
              select(id, { layout_id: layout.layout_id, revision: layout.revision });
            }}>{options.map(o => <option key={o.layout_id} value={o.layout_id}>{o.layout_name}</option>)}</select></label>
              <label>리비전<input aria-label={choice.floor_name + " 공개 리비전"} key={pin.layout_id} type="number" required
                defaultValue={pin.revision} min="0" max={choice.revision} step="1" onChange={e => {
                  if (e.target.validity.valid) select(id, { ...pin, revision: e.target.valueAsNumber });
                  else setIssued(undefined);
                }} /></label></div>}
          </div>;
        })}
        <small role="status" aria-live="polite">공유 범위 · {1 + pins.length}개 층</small>
      </fieldset>
    </form>}
    {error && <p role="alert">{error}</p>}
    <button type="button" className="et-btn et-btn--secondary" disabled={!canIssue} onClick={() => {
      if (selectionForm.current && !selectionForm.current.reportValidity()) return;
      previewDialog.current?.showModal();
      setPreviewOpen(true);
    }}><Smartphone size={16} aria-hidden="true" /> 휴대폰에서 미리보기</button>
    <dialog ref={previewDialog} className="customer-preview-dialog" aria-labelledby={previewTitle}
      onClose={() => setPreviewOpen(false)}>
      <div className="customer-preview-bar">
        <h1 id={previewTitle}>고객 화면 미리보기 <small>{paired ? "A안 · B안" : `r${revision}`}</small></h1>
        <form method="dialog"><button className="et-btn et-btn--secondary et-btn--icon" aria-label="미리보기 닫기" autoFocus>
          <X size={18} aria-hidden="true" /></button></form>
      </div>
      {previewOpen && <iframe title="고객 휴대폰 화면"
        src={`/layouts/${layoutId}/preview/${revision}${query}`} />}
    </dialog>
    </div><fieldset className="share-permissions"><legend>링크 설정</legend>
    <div className="share-intent"><label><input type="checkbox" checked={allowReview} disabled={busy}
      onChange={event => { setAllowReview(event.target.checked); setIssued(undefined); }} /> 고객 검토 요청</label>
      {allowReview && <small>링크를 가진 사람이 배치 확정 또는 수정 요청을 보낼 수 있습니다. 고객마다 별도 링크를 만드세요.</small>}</div>
    {canIncludeCad && <div className="share-intent"><label><input type="checkbox" checked={includeCad} disabled={busy}
      onChange={event => { setIncludeCad(event.target.checked); setIssued(undefined); }} /> 원본 CAD 좌표 포함</label>
      <small>좌표가 기록된 층은 고객이 원본과 같은 위치·단위로 설치 DXF를 받을 수 있습니다.</small></div>}
    {single && <div className="share-intent">
      <label htmlFor={panoramaId}><input id={panoramaId} type="checkbox" checked={withPanorama} disabled={busy || !canIncludePanorama}
        onChange={event => { setPanoramaSelection(event.target.checked ? panoramaReady : ""); setIssued(undefined); }} /> 360° 이미지 포함</label>
      <small>{canIncludePanorama ? `r${revision}의 360° 이미지를 링크에 복사합니다.` : `편집기에서 r${revision}의 360° 렌더를 먼저 완료하세요.`}</small>
    </div>}
    <div className="share-issue"><label>유효 기간 <select value={days} disabled={busy} onChange={(e) => { setDays(Number(e.target.value)); setIssued(undefined); }}>
      <option value={1}>1일</option><option value={7}>7일</option><option value={30}>30일</option></select></label>{" "}
    <button className="et-btn et-btn--primary" disabled={!canIssue} onClick={async () => {
      if (selectionForm.current && !selectionForm.current.reportValidity()) return;
      setBusy(true); setError("");
      try {
        const share = await api.share(layoutId, revision, days, allowReview, pins, canIncludeCad && includeCad,
          booking?.kind === "ready" ? booking.version : undefined, alternative, withPanorama);
        setShares((prev) => [share, ...prev]);
        setIssued({ url: `${location.origin}/share/${share.token}`, scope: scopeKey });
      } catch (e) {
        if (booking?.kind === "ready" && e instanceof ApiError && e.status === 409) {
          setBooking({ kind: "unavailable", reason: e.message });
          setIssued(undefined);
          void readBooking?.().catch(() => {});
        } else setError(e instanceof Error ? e.message : "공유 링크를 만들지 못했습니다.");
      }
      finally { setBusy(false); }
    }}>{paired ? "A/B " : booking?.kind === "ready" && `${booking.floors.length}개 층 `}{allowReview ? "검토 링크 만들기" : "열람 링크 만들기"}</button></div>
    </fieldset></div>
    {link && <label className="share-url">공유 주소<input readOnly value={link} onFocus={(e) => e.target.select()} /></label>}
    {shares.map((s) => <div key={s.id} className="share-line"><span>{s.allow_review ? "고객 검토" : "열람 전용"} · {s.alternative ? "A/B 비교" : `r${s.revision}`} · {new Date(s.expires_at).toLocaleString("ko-KR")}까지
      {s.includes_cad_reference && <small>원본 CAD 좌표 포함</small>}
      {s.has_panorama && <small>360° 이미지 포함</small>}
      {s.alternative && s.scope?.[0] ? <>
        <small>A안 · {floorLabel(s.scope[0])}</small><small>B안 · {floorLabel(s.alternative)}</small>
        {s.scope.length > 1 && <small>공통 층 · {s.scope.slice(1).map(floorLabel).join(" / ")}</small>}
      </> : !!s.scope?.length && <small>{s.scope.map(floorLabel).join(" / ")}</small>}</span>
      <button className="et-btn et-btn--secondary et-btn--sm" disabled={busy} onClick={async () => {
        setBusy(true); setError("");
        try { await api.revokeShare(layoutId, s.id); setShares((prev) => prev.filter((r) => r.id !== s.id)); setIssued(undefined); }
        catch (e) { setError(e instanceof Error ? e.message : "공유를 철회하지 못했습니다."); }
        finally { setBusy(false); }
      }}>공유 철회</button></div>)}
  </details>;
}
