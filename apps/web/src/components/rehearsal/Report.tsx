"use client";

import Link from "next/link";
import { useState } from "react";
import type { DraftReview, MapPlan, RehearsalMetrics, RehearsalStudy, SharedRehearsal } from "@/lib/api";
import "./rehearsal.css";

type Point = [number, number];
type Draft = DraftReview["rows"][number];
type Band = RehearsalMetrics["wait_s"];
const fmt = (n: number, digits = 1) => Number(n.toFixed(digits)).toLocaleString("ko-KR");
const measure = (n: number | null, suffix: string, digits = 1) => n == null ? "미확인" : fmt(n, digits) + suffix;
export const priorities = { balanced: "균형", flow: "이동 흐름", capacity: "좌석 확보", cost: "대여비 절감" };
export const routes = { front: "앞쪽", stage: "무대", counter: "카운터" };

function Plan({ plan, paths, draft, metrics, checkIn, title, trace }: {
  plan: MapPlan; paths: Point[][]; draft?: Draft; metrics?: RehearsalMetrics; checkIn?: Point;
  title: string; trace: boolean;
}) {
  const outline = plan.rooms.flat();
  const xs = outline.map(p => p[0]), ys = outline.map(p => p[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  const w = Math.max(...xs) - x, h = Math.max(...ys) - y;
  const unit = Math.max(w, h, 1) / 100, padding = 5 * unit;
  const view = [x-padding, -y-h-padding, w+2*padding, h+2*padding].join(" ");
  const draw = (points: Point[]) => points.map(([a,b])=>a+","+(-b)).join(" ");
  const pin = (pt: Point, color: string) => <circle cx={pt[0]} cy={-pt[1]} r={unit*1.65} fill={color} stroke="#fff" strokeWidth={unit*.5}/>;
  return <svg className="rh-map" role="img" aria-label={title} viewBox={view}>
    <g strokeLinejoin="round" strokeWidth={unit*.45}>
      {plan.rooms.map((p,i)=><polygon key={i} points={draw(p)} fill="#fff" stroke="#302a24"/>)}
      {plan.obstacles.map((p,i)=><polygon key={i} points={draw(p)} fill="#a58b70" stroke="#665d53"/>)}
      {plan.furniture.map((p,i)=><polygon key={i} points={draw(p)} fill="#dfd0b5" stroke="#a58b70" strokeWidth={unit*.25}/>)}
    </g>
    {draft && draft.aisle.length>1 && <polyline points={draw(draft.aisle)} fill="none" stroke="#705331"
      strokeWidth={unit*.9} strokeDasharray={unit*1.8+" "+unit}/>}
    {paths.map((p,i)=><polyline key={i} points={draw(p)} fill="none" stroke="#473324" strokeWidth={unit*.55}
      strokeOpacity={.67} strokeLinejoin="round" strokeLinecap="round"/>)}
    {trace && paths.map((p,i)=>p.length>1 && <circle key={i} r={unit*.92} fill="#302a24" stroke="white" strokeWidth={unit*.25}>
      <animateMotion path={"M"+draw(p).replaceAll(" "," L")} dur="7s" begin={-i*.8+"s"} repeatCount="indefinite"/>
    </circle>)}
    {metrics?.bottlenecks.map(({bbox:[left,bottom,right,top],occurrence_rate},i)=><g key={i}>
      <rect x={left} y={-top} width={right-left} height={top-bottom} stroke="#b65430" strokeWidth={unit*.45}
        fill="#d7592b" fillOpacity={.12+.38*occurrence_rate}/>
      <circle cx={(left+right)/2} cy={-(top+bottom)/2} r={unit*2.1} fill="#ab431e"/>
      <text x={(left+right)/2} y={-(top+bottom)/2+unit*.95} fontSize={unit*2.8} textAnchor="middle" fill="white">{i+1}</text>
    </g>)}
    {draft?.narrowest && pin(draft.narrowest,"#bd4a21")}
    {checkIn && pin(checkIn,"#705331")}
  </svg>;
}

function Reading({ name, value, unit, digits = 1 }: {name:string; value:Band; unit:string; digits?:number}) {
  return <div><dt>{name}</dt><dd>{fmt(value.mean,digits)}{unit}
    <small>{fmt(value.p10,digits)} – {fmt(value.p90,digits)}</small></dd></div>;
}

function Traffic({ m, base }: { m: RehearsalMetrics; base?: RehearsalMetrics | null }) {
  return <>
    <dl className="rh-vitals">
      <Reading name="평균 총 대기" value={m.wait_s} unit="초" digits={2}/>
      <Reading name="최고 밀도" value={m.density_pm2} unit="명/㎡" digits={2}/>
      <Reading name="병목" value={m.bottleneck_count} unit="곳"/>
    </dl>
    <p className="rh-diff">{base ? <>1안 대비 총 대기 {delta(m.wait_s.mean-base.wait_s.mean,"초")}
      {" · "}최고 밀도 {delta(m.density_pm2.mean-base.density_pm2.mean,"명/㎡")}</> : "기준안 · 대기와 밀도 비교 기준"}</p>
    {m.event && <dl className="rh-vitals">
      <Reading name="착석" value={m.event.seated} unit="명"/>
      <Reading name="입석" value={m.event.standing} unit="명"/>
      <Reading name="행사 중 이동" value={m.event.circulated} unit="명"/>
      <Reading name="대화" value={m.event.conversations} unit="회"/>
      <Reading name="퇴장 완료" value={m.event.exited} unit="명"/>
      {m.exit_s && <Reading name="종료 후 퇴장" value={m.exit_s} unit="초"/>}
      {m.event.seated_conversations && <Reading name="착석 대화" value={m.event.seated_conversations} unit="회"/>}
      {m.event.group_conversations && <Reading name="3인 이상 대화" value={m.event.group_conversations} unit="회"/>}
      {m.event.solo_walkers && <Reading name="혼자 걷기" value={m.event.solo_walkers} unit="명"/>}
    </dl>}
    {m.event?.group_conversations && <p className="rh-note">3명 이상이 앉아서 나눈 대화는 두 항목에 모두 표시하고, 전체 대화에서는 한 번만 셉니다.</p>}
    <dl className="rh-list">
      <div><dt>입장 전 평균 대기</dt><dd>{measure(m.entry_wait_s?.mean??null,"초",2)}</dd></div>
      <div><dt>접수 대기 P90</dt><dd>{measure(m.service_wait_p90_s,"초",2)}</dd></div>
      <div><dt>최대 접수 대기열</dt><dd>{fmt(m.queue_peak.mean)}명</dd></div>
      <div><dt>평균 대기 이탈</dt><dd>{fmt(m.reneged.mean)}명</dd></div>
      {(!m.event || !m.exit_s) && <div><dt>종료 후 퇴장 소요</dt><dd>{measure(m.exit_s?.mean??null,"초")}</dd></div>}
      <div><dt>대표 회차 평균 이동</dt><dd>{measure(m.distance_m,"m")}</dd></div>
    </dl>
    {m.bottlenecks.length>0 && <details className="rh-more" open>
      <summary>병목 구간 {m.bottlenecks.length}곳</summary>
      {m.bottlenecks.map((b,i)=><p key={i}>{i+1}번 · 회차의 {fmt(100*b.occurrence_rate,0)}%에서 발생
        {" · "}누적 지연 평균 {fmt(b.delay_person_s.mean)}인·초</p>)}
    </details>}
    {m.needs_more_runs && <p className="rh-warn">회차별 편차가 커 추가 검증이 필요합니다.</p>}
    {!m.paths.length && <p className="rh-warn">대표 회차의 이동 기록을 불러올 수 없습니다.</p>}
  </>;
}

function delta(n:number,unit:string) {
  return Math.abs(n)<.005?"동일":(n>0?"+":"−")+fmt(Math.abs(n),2)+unit;
}

type Props = {
  draft?: DraftReview | null; study?: RehearsalStudy | null; shared?: SharedRehearsal | null;
  selected?: number; names?: string[];
};

export function recommended(study:RehearsalStudy) {
  const i = study.options.findIndex(o=>o.layout_id===study.ranking?.recommended_id);
  return i<0 ? null : i;
}

export default function Report({draft,study,shared,selected,names}:Props) {
  const [trace,setTrace]=useState(false);
  const simulation=study??shared;
  const spec=simulation?.spec;
  const best=study?recommended(study):shared?.recommended_index??draft?.recommended_index;
  const headline=study?.ranking?.headline??shared?.headline??draft?.headline;
  const rows=draft?.rows??simulation?.options??[];
  const paths=rows.some(row=>"paths" in row?row.paths.length:row.metrics?.paths.length);
  const ready=!!shared||study?.status==="succeeded";
  return <section className="rh-report" aria-label="배치안 비교 결과">
    <div className="rh-summary">
      <div><span className="rh-overline">{draft?"평면 동선 점검":ready?spec?.event_minutes?"전체 행사 시뮬레이션":"입장 시뮬레이션":"시뮬레이션 준비"}</span>
        <h2>{best!=null?(draft?"동선 추천 · ":"추천 · ")+(best+1)+"안":headline?"추천 보류":"배치안별 동선"}</h2>
        {headline && <p>{headline}</p>}
        {draft && <p>{draft.participants}명 · 최소 {draft.seat_target}석 · {draft.route} {draft.aisle_m}m 이상</p>}
        {spec && <p>{spec.participants}명 · {spec.arrival_minutes}분간 입장 · {spec.servers}개 창구에서 1명당 {spec.service_seconds}초 처리
          {!!spec.event_minutes && ` · 본행사 ${spec.event_minutes}분`}
          {" · "}{priorities[spec.priority]} 기준 · 최소 {spec.seat_target}석
          {spec.min_aisle_m>0 && " · "+(spec.route_to?routes[spec.route_to]:"주 통로")+" "+spec.min_aisle_m+"m 이상"}</p>}
      </div>
      {paths && <button type="button" className="rh-btn" aria-pressed={trace} onClick={()=>setTrace(!trace)}>{trace?"동선 표시 멈춤":"동선 따라보기"}</button>}
    </div>
    <div className="rh-key">
      {paths && <span>이동 경로</span>}
      <span className={draft?"rh-dashed":"rh-dot"}>{draft?"점검 통로":"가상 접수처"}</span>
      {(draft || ready) && <span>{draft?"최소 폭 지점":"병목 구간"}</span>}
    </div>
    <p className="rh-note">{draft?
      "평면에서 입구와 좌석을 잇는 경로를 최대 8개 표시합니다. 초안은 대기 시간과 혼잡도를 예측하지 않습니다.":
      ready?`각 안을 같은 조건으로 ${simulation?.repeats}회 실행했습니다. 굵은 값은 회차 평균, 아래 범위는 회차별 하위 10%와 90% 지점입니다. 대표 회차에서 최대 8명의 경로를 표시합니다.`:"모든 안에 같은 위치의 가상 접수처를 배정했습니다."}
      {trace && " 점은 경로를 따라가는 예시이며 실제 이동 속도와 다릅니다."}</p>
    <div className="rh-grid" data-count={rows.length}>
      {rows.map((row,i)=>{
        const option=study?.options[i], publicRow=shared?.options[i], map=draft?.rows[i];
        const score=publicRow??study?.ranking?.rows.find(r=>r.id===option?.layout_id);
        const m=option?.metrics??publicRow?.metrics;
        const title=names?.[i]??option?.title??publicRow?.title;
        const issues=[...new Set([...row.issues,...(score && !score.eligible?score.reasons:[])])];
        return <article className="rh-card" key={i} data-best={best===i}>
          <header><h3>{i+1}안{title && " · "+title}</h3>
            <small>r{row.revision}{best===i && " · 추천"}{selected===i && " · 공유한 안"}</small></header>
          <Plan title={(i+1)+"안 평면과 이동 경로"} plan={row.plan} paths={m?.paths??map?.paths??[]}
            draft={map} metrics={m} checkIn={simulation?.check_in} trace={trace}/>
          <div className="rh-info">
            {score && <strong className="rh-score">{score.score==null?"추천 제외":fmt(score.score,2)+"점"}</strong>}
            {m && <Traffic m={m} base={i?simulation?.options[0].metrics:null}/>}
            <dl className="rh-list">
              <div><dt>접근 가능 / 전체 좌석</dt><dd>{row.accessible} / {row.seats}석</dd></div>
              <div><dt>통로 최소 폭</dt><dd>{measure(row.aisle_m,"m",2)}</dd></div>
              {option && <div><dt>추가 대여비</dt><dd>{fmt(option.cost)}원</dd></div>}
            </dl>
            {issues.length>0?<p className="rh-warn">{issues.join(" · ")}</p>:<p className="rh-ok">배치 조건 충족</p>}
            {map && !map.paths.length && <p className="rh-note">표시할 좌석 접근 경로가 없습니다.</p>}
            {option?.error && <p className="rh-warn">{option.error}</p>}
            {option && option.status!=="preview" && <p className="rh-note">실행 완료 {option.completed} / {study?.repeats}회</p>}
            {option?.batch_id && m && <Link href={"/simulation-batches/"+option.batch_id}>상세 결과와 3D 재생 ↗</Link>}
          </div>
        </article>;
      })}
    </div>
    {simulation && <details className="rh-more"><summary>계산 기준과 해석</summary>
      {simulation.assumptions.map((s,i)=><p key={i}>{s}</p>)}
      <p>추천 점수에는 대기와 이탈, 병목과 퇴장, 최고 밀도, 접근 가능한 좌석, 추가 대여비를 반영합니다. 선택한 우선순위에 따라 가중치가 다릅니다. 점수 차가 1점 미만이거나 회차별 우세가 엇갈리면 추천을 보류합니다.</p>
      <p>접수 대기 P90은 회차별로 접수한 사람의 90%가 이 시간 안에 대기를 마친 지점을 구해 평균한 값입니다.</p>
    </details>}
    {draft && <p className="rh-note">입석은 가구와 통로를 제외한 여유 공간에 1명당 1㎡를 가정했습니다. 동선은 지름 70cm의 보행자를 기준으로 확인합니다. 실제 행사 전 현장에서 다시 확인하세요.</p>}
  </section>;
}
