import Link from "next/link";
import { api, type ApprovedBookingBrief, type ApprovedBookingSource } from "@/lib/api";
import "./approved-booking.css";

function approvalLabel(choice: ApprovedBookingBrief) {
  return `${choice.option ? choice.option.toUpperCase() + "안 · " : ""}${choice.layout_name} r${choice.revision}`;
}

const submitted = (date: string) => new Date(date).toLocaleString("ko-KR", { dateStyle: "short", timeStyle: "short" });

export function BookingSourcePicker({ choices, selected, change }: {
  choices: ApprovedBookingBrief[]; selected: string; change: (value: string) => void;
}) {
  const options = choices.map(choice => ({
    value: choice.share_id, title: approvalLabel(choice),
    detail: `${choice.floor_count}개 층 · ${choice.reviewer} 확정 · ${submitted(choice.submitted_at)}`,
  }));
  options.push({ value: "manual", title: "배치와 버전 직접 선택", detail: "" });
  return <fieldset className="booking-source-picker"><legend>다음 예약에 가져올 배치</legend>
    {options.length <= 5 ? options.map(o => <label key={o.value}>
      <input type="radio" name="booking-source" value={o.value} required checked={selected === o.value}
        onChange={() => change(o.value)} />
      <span><strong>{o.title}</strong>{o.detail && <small>{o.detail}</small>}</span>
    </label>) : <select name="booking-source" aria-label="다음 예약에 가져올 배치" value={selected} required onChange={e => change(e.target.value)}>
      <option value="" disabled>고객 확정안 또는 직접 선택</option>
      {options.map(o => <option key={o.value} value={o.value}>{o.title}{o.detail && " · " + o.detail}</option>)}
    </select>}
  </fieldset>;
}

export function ApprovedBookingDetails({ source }: { source: ApprovedBookingSource }) {
  return <section className="booking-approval" aria-label="고객 확정 배치">
    <div className="booking-approval-head"><span>고객 확정 배치</span><strong>{approvalLabel(source)}</strong>
      <small>{source.venue_name} · {source.reviewer} 확정 · {submitted(source.submitted_at)}</small></div>
    <ul>{source.floors.map(floor => <li key={floor.floor_id}>
      <img src={api.planThumbnail({ id: floor.layout_id, revision: floor.revision })} alt={`${floor.floor_name} r${floor.revision} 확정 평면`}
        width={144} height={100} loading="lazy" />
      <div>
      <strong>{floor.floor_name} · {floor.layout_name} <span>r{floor.revision}</span></strong>
      {floor.measured_items ? <p>현장에서 기록한 항목 {floor.measured_items}개
        <small>허용차 초과 {floor.outside_tolerance ?? 0}개 · 최소 폭 미달 {floor.below_minimum ?? 0}개</small></p>
        : <p>현장 기록 없음</p>}
      {(floor.measured_items ?? 0) > 0 && <Link href={`/layouts/${floor.layout_id}/compare?revision=${floor.revision}#installation-checks`} target="_blank" rel="noopener">
        이전 실측 보기 <span>(새 탭)</span></Link>}
      </div>
    </li>)}</ul>
    <p className="booking-approval-note">새 예약에는 위 배치가 복사됩니다. 집기 배정과 현장 실측은 새 일정에서 기록하세요.</p>
  </section>;
}
