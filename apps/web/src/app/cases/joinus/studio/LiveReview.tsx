import { ChevronDown } from "lucide-react";
import { arrivalLoad } from "./arrivalLoad";
import type { Conditions } from "./session";
import type { Passage } from "./passage";
import s from "./studio.module.css";

export default function LiveReview({seats,event,paths,focus,onFocus,openEvent,preview}:{
  seats:number; event:Conditions; paths:Passage[]; focus?:string; onFocus:(label?:string)=>void;
  openEvent:()=>void;preview:boolean;
}) {
  const {peak,minutes}=arrivalLoad(event);
  const missing=Math.max(0,event.seats-seats);
  const narrow=paths.reduce((a,b)=>a.width<=b.width?a:b);
  const blocked=paths.filter(p=>!p.width).length;
  return <div className={s.live} role="region" aria-label="배치 영향">
    <button type="button" className={s.liveToggle} aria-expanded={!!focus}
      onClick={()=>onFocus(focus?undefined:narrow.label)}>
      <span>{preview?"예상 / 목표":"좌석 / 목표"}<strong data-warn={missing>0}>{seats} / {event.seats}석</strong></span>
      <span>최소 폭 추정<strong data-warn={!!blocked}>{blocked?blocked+"곳 미확인":narrow.width.toFixed(2)+" m"}</strong></span>
      <span>접수 대기 예상<strong>최대 {peak}명</strong></span>
      <ChevronDown aria-hidden="true"/>
    </button>
    {focus && <div className={s.liveDetail}>
      <strong>{preview?"미리보기 · ":""}참가자 {event.guests}명 · {missing?"목표까지 "+missing+"석 부족":"목표 좌석 충족"}</strong>
      <p>입구에서 각 지점까지 가장 넓은 경로의 병목 폭입니다. 25cm 격자에서 지름 70cm가 통과할 길을 찾습니다.</p>
      <div className={s.routeList}>{paths.map(p=><button type="button" key={p.label} aria-pressed={p.label===focus} onClick={()=>onFocus(p.label)}>
        {p.label}<span>{p.width?p.width.toFixed(2)+" m":"경로 미확인"}</span>
      </button>)}</div>
      <p>{paths.find(p=>p.label===focus)?.width?"도면의 파란 원이 선택한 동선의 병목 위치입니다.":"도착 지점과 입구를 가리는 가구를 확인하세요."} 법정 수용 인원이나 피난 판정은 제공하지 않습니다.</p>
      <p>접수 창구 {event.desks??2}곳 · {minutes}분간 균등 도착 · 1인당 약 31초로 계산한 실외 포함 대기 인원입니다. 실제 혼잡은 군중 분석에서 확인하세요.</p>
      {preview?<p>미리보기를 적용하면 행사 조건과 동선을 확인할 수 있습니다.</p>:<button type="button" className={s.outline} onClick={openEvent}>행사 조건과 동선 확인</button>}
    </div>}
  </div>;
}
