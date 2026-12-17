"use client";

import { CalendarDays, X } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { api, type BookingStockReport, type EventOut, type LayoutOut } from "@/lib/api";
import { FurnitureStock, stockModelName, type FurnitureStockProps } from "./FurnitureStock";
import { matchesPins, ReservationFloors, selectionPins, type FloorSelection } from "./ReservationFloors";
import "./booking-stock.css";

type Props = {
  event: EventOut;
  layout: Pick<LayoutOut, "id" | "name" | "revision">;
  floorName: string;
  disabled: boolean;
  inventory: FurnitureStockProps;
};

function supplyOrder(row: BookingStockReport["rows"][number]) {
  if (row.shortfall == null) return 2;
  return row.shortfall > 0 ? 0 : 1;
}

export function BookingStock({ event, layout, floorName, disabled, inventory }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const captionId = useId();
  const formId = useId();
  const [open, setOpen] = useState(false);
  const [report, setReport] = useState<BookingStockReport | null>(null);
  const [selection, setSelection] = useState<FloorSelection>(() => new Map());
  const initialize = useRef(false);
  const [reading, setReading] = useState(false);
  const [writing, setWriting] = useState(false);
  const [savingQuantity, setSavingQuantity] = useState(false);
  const [release, setRelease] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const sequence = useRef(0);
  const { id, revision } = layout;
  const extraPins = useMemo(() => selectionPins(selection), [selection]);

  const refresh = useCallback(async (pins = extraPins) => {
    const request = ++sequence.current;
    setError("");
    if (!pins) { setReading(false); return; }
    setReading(true);
    try {
      const result = await api.bookingStock(id, revision, pins);
      if (request !== sequence.current) return;
      setReport(result);
      if (initialize.current) {
        initialize.current = false;
        const primary = result.selected_scope[0];
        const others = result.reserved_scope.filter(floor => floor.floor_id !== primary.floor_id);
        if (others.length) {
          const saved: FloorSelection = new Map();
          for (const floor of others) {
            const choice = result.options.find(option => option.layout_id === floor.layout_id && option.floor_id === floor.floor_id);
            saved.set(floor.floor_id, { choice: choice ?? floor, revision: String(floor.revision) });
          }
          setSelection(saved);
        }
      }
    } catch (e) {
      if (request === sequence.current) {
        setError(e instanceof Error ? e.message : "예약 집기 수량을 불러오지 못했습니다.");
      }
    } finally {
      if (request === sequence.current) setReading(false);
    }
  }, [id, revision, extraPins]);

  useEffect(() => {
    if (!open) return;
    if (!dialog.current?.open) dialog.current?.showModal();
    void refresh();
    return () => { sequence.current++; };
  }, [open, refresh]);

  useEffect(() => {
    if (!open || writing) return;
    function visible() {
      if (document.visibilityState === "visible") { setRelease(false); void refresh(); }
    }
    document.addEventListener("visibilitychange", visible);
    return () => document.removeEventListener("visibilitychange", visible);
  }, [open, writing, refresh]);

  const pinned = report?.reserved_scope ?? [];
  const multiple = Boolean(report?.options.length || pinned.length > 1);
  const selected = `${layout.name} · r${revision}`;
  const scope = extraPins && [{ layout_id: id, revision }, ...extraPins];
  const preview = !error && scope && report && matchesPins(scope, report.selected_scope) ? report : null;
  const same = scope != null && matchesPins(scope, pinned);
  const shortages = preview?.rows.filter(row => (row.shortfall ?? 0) > 0).length ?? 0;
  const stock = preview?.rows.map(row => ({ ...row, revision: row.stock_revision })) ?? [];
  const displayed = [...stock].sort((a, b) => supplyOrder(a) - supplyOrder(b));
  const mutating = writing || savingQuantity;
  const locked = reading || mutating || disabled;

  async function apply(action: "reserve" | "release") {
    if (!report || locked || (action === "reserve" && (!preview?.rows.length || same))) return;
    const key = action === "release" ? report.reserved_layout_id : id;
    const number = action === "release" ? report.reserved_revision : revision;
    const additional = action === "release" ? pinned.slice(1).map(({ layout_id, revision }) => ({ layout_id, revision })) : extraPins;
    if (key == null || number == null || !additional) return;
    setWriting(true);
    setError("");
    setNotice("");
    try {
      const updated = await api.setBookingStock(key, number, { action, expected_version: report.version, additional_layouts: additional });
      setReport(updated);
      if (action === "release" && (key !== id || number !== revision || (scope && !matchesPins(scope, updated.selected_scope)))) {
        await refresh(extraPins ?? []);
      }
      setNotice(action === "release" ? "이 예약의 집기 배정을 해제했습니다." : `${updated.reserved_scope.length}개 층의 집기 수량을 배정했습니다.`);
    } catch (e) {
      await refresh(extraPins ?? []);
      setNotice(e instanceof Error ? e.message : "배정 상태를 저장하지 못했습니다. 수량을 확인하고 다시 시도하세요.");
    } finally {
      setWriting(false);
      setRelease(false);
    }
  }

  return <>
    <Button size="sm" className="ed-booking-trigger" disabled={disabled} aria-haspopup="dialog"
      icon={<CalendarDays className="et-ico et-ico--sm" aria-hidden="true" />}
      onClick={() => { initialize.current = true; setSelection(new Map()); setReport(null); setError(""); setNotice(""); setRelease(false); setOpen(true); }}>
      예약 집기 배정
    </Button>
    <dialog ref={dialog} aria-labelledby={titleId} className="ed-booking-stock"
      onClose={() => setOpen(false)} onCancel={e => { if (mutating) e.preventDefault(); }}>
      {open && <>
        <header><div><h2 id={titleId}>예약 집기 배정</h2>
          <p>{event.name} · {floorName}</p>
          <p>{event.event_date} · {event.starts_at.slice(0, 5)}–{event.ends_at.slice(0, 5)}</p></div>
          <button type="button" className="ed-booking-close" aria-label="닫기" autoFocus
            disabled={mutating} onClick={() => dialog.current?.close()}><X size={18} aria-hidden="true" /></button>
        </header>
        <div className="ed-booking-body">
          <div className={pinned.length > 1 ? "ed-booking-versions is-building" : "ed-booking-versions"}>
            <div><small>{multiple ? "기준 층 · " + floorName : "선택한 층의 배치"}</small><strong>{selected}</strong></div>
            <div><small>이 예약에 배정된 배치</small>{pinned.length ? pinned.map(floor =>
              <strong key={floor.floor_id}>{multiple && <span>{floor.floor_name} · </span>}{floor.layout_name} · r{floor.revision}</strong>)
              : <strong>{report ? "미배정" : "확인 중"}</strong>}</div>
          </div>
          <form id={formId} aria-label="예약에 배정할 층 선택" onSubmit={e => { e.preventDefault(); if (!release) void apply("reserve"); }}>
            {report && <ReservationFloors options={report.options} selection={selection} disabled={mutating || release} onChange={next => {
              sequence.current++;
              setSelection(next); setNotice(""); setError("");
            }} />}
          </form>
          {error && <p role="alert">{error}</p>}
          {preview && <>
            <div className="ed-booking-scroll" role="region" aria-labelledby={captionId} aria-busy={reading} tabIndex={0}>
              <table>
                <caption id={captionId}>시간대별 집기 가용 수량{preview.selected_scope.length > 1 && <small> · {preview.selected_scope.length}개 층 합계</small>}</caption>
                <thead><tr><th scope="col">품목</th>
                  {["필요", "우선 배정", "가용", "부족"].map(label => <th scope="col" key={label}>{label}</th>)}
                </tr></thead>
                <tbody>{displayed.map(row => <tr key={row.model_key}>
                  <th scope="row">{stockModelName(row)}
                    <small>{row.quantity == null ? "팀 보유량 미등록" : `팀 보유 ${row.quantity}개`}</small>
                    {row.reserved_elsewhere > 0 && <small>다른 예약 최대 {row.reserved_elsewhere}개</small>}
                  </th>
                  <td><span aria-hidden="true">필요</span>{row.required}개</td>
                  <td><span aria-hidden="true">우선 배정</span>{row.reserved_before}개</td>
                  <td><span aria-hidden="true">가용</span>{row.available == null ? "미정" : `${row.available}개`}</td>
                  <td className={row.shortfall ? "is-short" : ""}><span aria-hidden="true">부족</span>{row.shortfall == null ? "미정" : `${row.shortfall}개`}</td>
                </tr>)}</tbody>
              </table>
            </div>
            {preview.rows.length ? <p className="ed-booking-hint">우선 배정은 먼저 확정한 예약들의 최대 동시 사용량입니다. 남은 팀 보유량을 이 예약에 쓸 수 있습니다.</p>
              : <p className="ed-booking-hint">예약에 배정할 집기가 없습니다. 카탈로그에서 가구를 배치하고 다시 여세요.</p>}
            {shortages > 0 && <p className="ed-booking-short">집기 {shortages}종은 추가 조달이 필요합니다. 부족한 수량도 이 예약의 배정 수요에 포함됩니다.</p>}
          </>}
          {stock.length > 0 && <fieldset className="ed-booking-inventory" disabled={writing || release}>
            <legend className="ed-booking-sr">배정할 집기의 팀 보유량</legend>
            <FurnitureStock rows={stock} onSave={(key,value) => { inventory.onSave(key,value); void refresh(); }}
              onConflict={async () => { await inventory.onConflict(); await refresh(); }} onSaving={setSavingQuantity} />
          </fieldset>}
          <p className="ed-booking-feedback" role="status">{writing ? "배정 상태를 저장하는 중…" : reading ? "수량을 확인하는 중…" : notice}</p>
        </div>
        <footer>
          {release ? <p><strong>{pinned.length === 1 ? pinned[0].layout_name + " · r" + pinned[0].revision : "배정된 " + pinned.length + "개 층 전체"}</strong>의 집기 배정을 해제할까요? 다시 배정하면 순서가 맨 뒤로 갑니다.</p> :
            preview && preview.rows.length > 0 && <p className="ed-booking-hint">{pinned.length ? "배치안을 교체해도 이 예약의 배정 순서는 유지됩니다." : "지금 배정하면 이미 배정된 예약 다음 순서가 됩니다."}</p>}
          <div>
            {release ? <>
              <Button size="sm" disabled={mutating} onClick={() => setRelease(false)}>취소</Button>
              <Button size="sm" variant="danger" disabled={locked} onClick={() => void apply("release")}>해제 확정</Button>
            </> : <>
              <Button size="sm" disabled={reading || mutating} onClick={() => { setNotice(""); void refresh(); }}>수량 새로고침</Button>
              {pinned.length > 0 && <Button size="sm" disabled={locked || Boolean(error)} onClick={() => setRelease(true)}>배정 해제</Button>}
              {preview && preview.rows.length > 0 && !same && <Button size="sm" variant="primary" type="submit" form={formId} disabled={locked}>
                {pinned.length ? "이 버전으로 교체" : "이 배치로 배정"}</Button>}
            </>}
          </div>
        </footer>
      </>}
    </dialog>
  </>;
}
