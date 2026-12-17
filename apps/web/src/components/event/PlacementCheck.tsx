import { useMemo, useState, type RefObject } from "react";
import { X } from "lucide-react";
import { DoorSweepReport } from "@/components/venue/DoorSweepReport";
import { seatStatus } from "@/components/venue/SeatAccess";
import { chairClearance } from "@/lib/chairClearance";
import type { Floor, LayoutOut } from "@/lib/api";
import "./placement-check.css";

export default function PlacementCheck({ dialog, layout, floor, onPick }: {
  dialog: RefObject<HTMLDialogElement | null>; layout: LayoutOut; floor?: Floor; onPick: (id: string) => void;
}) {
  const [cm, setCm] = useState(45);
  const [visible, setVisible] = useState(false);
  const { doc, report } = layout;
  const seats = report.seat_access;
  const rows = useMemo(() => visible ? chairClearance(doc, floor, cm / 100) : [], [visible, doc, floor, cm]);
  const names = new Map(doc.objects.map(obj => [obj.id, obj.label]));
  const pick = (id: string) => { dialog.current?.close(); onPick(id); };
  const link = (id: string) => <button type="button" onClick={() => pick(id)}>{names.get(id)} 선택</button>;
  const problems = report.issues.filter(i => i.severity === "error" || i.severity === "warning");
  return <dialog ref={dialog} className="placement-check" aria-labelledby="check-title"
    onFocus={() => setVisible(true)} onClose={() => setVisible(false)}>
    <header><h2 id="check-title">배치 점검 · r{layout.revision}</h2>
      <button type="button" aria-label="점검 닫기" onClick={() => dialog.current?.close()}><X size={18}/></button></header>
    {visible && <>
      <p>저장된 도면 기준입니다. 가구를 선택하면 평면에서 바로 옮길 수 있어요.</p>
      {problems.length > 0 && <section><h3>확인할 항목 {problems.length}건</h3>
        {problems.map((issue, i) => <div key={i}>{issue.message} {issue.ref && names.has(issue.ref) && link(issue.ref)}</div>)}</section>}
      <section><h3>의자 뒤로 빼기</h3>
        {rows.length ? <>
          <label>뒤로 이동할 거리 {cm}cm<input type="range" min={10} max={100} step={5} value={cm}
            onChange={e => setCm(Number(e.target.value))}/></label>
          <p aria-live="polite">{rows.filter(r=>r.status==="clear").length}개 가능 · {rows.filter(r=>r.status==="blocked").length}개 걸림 · {rows.filter(r=>r.status==="unknown").length}개 미판정</p>
          {rows.filter(r=>r.status!=="clear").map(r=><div key={r.objectId}>
            {link(r.objectId)} {r.reason}</div>)}
          <small>의자를 한 개씩 움직일 때의 평면 기준이며 착석자와 뒤쪽 보행 공간은 제외합니다.</small>
        </> : <p>따로 배치한 의자가 없습니다.</p>}
      </section>
      <section><h3>입구에서 좌석까지</h3>
        {seats?.rows.length ? <><p>접근 {seats.reachable}석 · 차단 {seats.blocked}석 · 미판정 {seats.unassessed}석</p>
          {seats.rows.filter(r=>r.status!=="measured" || r.reachable!==r.seats).map(r=><div key={r.object_id}>{link(r.object_id)} {seatStatus(r)}</div>)}
        </> : <p>좌석 접근 기록이 없습니다.</p>}</section>
      <section><h3>문 열림</h3>
        {floor?.openings?.some(o=>o.kind==="door") ? <DoorSweepReport floor={floor} doc={doc} report={report} onSelect={pick}/> : <p>도면에 문이 없어 확인할 수 없습니다.</p>}</section>
    </>}
  </dialog>;
}
