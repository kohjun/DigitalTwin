import { useEffect, useRef, type ReactNode } from "react";
import { ArrowRight, SlidersHorizontal, X } from "lucide-react";
import type { EventAssessment, EventBrief } from "@/lib/api";
import { Plan } from "./SpacePreview";
import { itemNames, money, purposeNames, routeNames, summary, verdict, width } from "./eventPlanning";
import type { SpaceAgent } from "./useSpaceAgent";

function BriefForm({agent:a}:{agent:SpaceAgent}) {
  const base=a.eventBase!;
  const raw=base.scenario?.brief;
  const model=base.model;
  const fixed=new Set(raw?.fixed_ids);
  const pinned=model.doc.objects.filter(o=>fixed.has(o.id) || (base===a.active && o.id===a.selected));
  const kinds=[...new Set([...(raw?.keep_kinds??[]),"counter","table"])];
  return <form className="sa-brief" onSubmit={e=>{
    e.preventDefault();
    const input=new FormData(e.currentTarget);
    const number=(key:string)=>input.get(key)===""?null:Number(input.get(key));
    void a.planFromForm({
      purpose:String(input.get("purpose")) as EventBrief["purpose"],
      attendees:number("attendees"),seats:number("seats"),aisle_m:number("aisle"),
      route_to:(input.get("route") || null) as EventBrief["route_to"],
      room_id:String(input.get("room") || "") || null,
      budget_krw:number("budget"),prefer_window:input.has("window"),
      fixed_ids:input.getAll("fixed").map(String),keep_kinds:input.getAll("kind").map(String),
    });
  }}>
    <div className="sa-brief-body">
      <div className="sa-criteria">
        <label>행사 목적<select name="purpose" defaultValue={raw?.purpose??"general"}>
          {Object.entries(purposeNames).map(([key,name])=><option key={key} value={key}>{name}</option>)}
        </select></label>
        <label>행사 인원 (명)<input type="number" name="attendees" min={1} max={1000} defaultValue={raw?.attendees??undefined} placeholder="좌석 수 기준"/></label>
        <label>최소 좌석 (석)<input type="number" name="seats" min={0} max={1000} defaultValue={raw?.seats??undefined} placeholder="목적에 맞춰 제안"/></label>
        <label>최소 통로 폭 (m)<input type="number" name="aisle" step="any" min={0.4} max={20} defaultValue={raw?.aisle_m??model.doc.min_aisle_m}/></label>
        <label>점검 경로<select defaultValue={raw?.route_to??""} name="route">
          <option value="">기존 주 통로</option>
          {Object.entries(routeNames).map(([key,name])=><option key={key} value={key}>입구 → {name}</option>)}
        </select></label>
        <label>추가 가구 예산 (원)<input type="number" name="budget" min={0} max={1e12} defaultValue={raw?.budget_krw??undefined} placeholder="제한 없음"/></label>
        {model.floor.spaces.length>1 && <label>배치할 방<select name="room" defaultValue={raw?.room_id??""}>
          <option value="">전체 공간</option>{model.floor.spaces.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}
        </select></label>}
      </div>
      <fieldset><legend>기존 위치를 유지할 가구</legend>
        {pinned.map(o=><label key={o.id}><input type="checkbox" name="fixed" defaultChecked value={o.id}/>{o.label}</label>)}
        {kinds.map(kind=><label key={kind}><input type="checkbox" name="kind" value={kind} defaultChecked={raw?.keep_kinds?.includes(kind)}/>{itemNames[kind]??kind} 전체</label>)}
      </fieldset>
      <label className="sa-window"><input type="checkbox" name="window" defaultChecked={raw?.prefer_window}/>창가 좌석 우선</label>
      <p className="sa-event-note">기준안의 가구와 벽은 그대로 두고 별도 후보를 만들어요. 한 번에 최대 96석까지 배치할 수 있어요.</p>
    </div>
    <div className="sa-event-bottom">
      {a.compared.length>0 && <button type="button" onClick={()=>a.setEventDialog("results")}>비교로 돌아가기</button>}
      <button className="sa-event-main" type="submit">배치안 만들기 <ArrowRight size={16}/></button>
    </div>
  </form>;
}

function Comparison({agent:a}:{agent:SpaceAgent}){
  const list=a.compared;
  const first=list[0].assessment!;
  const brief=first.brief;
  const labels=first.brief.keep_kinds?.map(k=>itemNames[k]??k)??[];
  const fixed=brief.fixed_ids?.length;
  const unique=[...new Set(list.flatMap(c=>[...c.assessment!.unverified]))];
  const rows:[string,(m:EventAssessment,index:number)=>ReactNode][]=[
    ["조건 판정",m=><span className={m.problems.length || m.unverified.length?"sa-miss":"sa-pass"}>{verdict(m)}</span>],
    ["접근 가능 / 전체",m=>m.accessible+" / "+m.seats+"석"],
    ["입석 예상",m=>m.standing+"명"],
    ["입석 여유 면적",m=>m.standing_area_m2+"㎡"],
    ["최소 통로 폭",m=><strong>{width(m)}</strong>],
    ["병목 위치 (m)",m=>m.route.bottleneck?.map(v=>+(v.toFixed(2))).join(", ")??"미확인"],
    ["가구 / 테이블",m=>m.furniture+" / "+m.tables+"개"],
    ["추가 대여비",m=>money(m.extra_cost_krw)],
  ];
  if(brief.prefer_window)rows.push(["창가 좌석",m=>m.window_seats==null?"미확인":m.window_seats+"석"]);
  if(list.some(c=>c.model.report.issues.some(i=>i.code==="L-04")))
    rows.push(["기타 폭 경고",(_,i)=>list[i].model.report.issues.filter(issue=>issue.code==="L-04").length+"건"]);
  return <>
    <div className="sa-results-body">
      <p className="sa-criteria-summary">{summary(brief)}</p>
      {a.eventFeedback?.length && <p className="sa-event-feedback">{a.eventFeedback.join(" ")}</p>}
      {(!!fixed || !!labels.length) && <p className="sa-event-note">위치 고정 · {[...labels,fixed?"선택한 가구 "+fixed+"개":""].filter(Boolean).join(", ")}</p>}
      <div className="sa-table-scroll" tabIndex={0} role="region" aria-label="배치안별 행사 조건 비교">
        <table>
          <caption className="sa-hidden">행사 조건별 기준안과 후보의 차이</caption>
          <thead><tr><th scope="col">비교 항목</th>{list.map(c=><th key={c.draft.id} scope="col">
            <button onClick={()=>a.selectChoice(c)} aria-pressed={a.selectedChoice===c.draft.id}>
              <Plan model={c.model} assessment={c.assessment}/>
              <span>{a.choices.indexOf(c)+1}. {c.title}</span>
              <small>{c.draft.id===c.scenario?.base_key?"기준안":a.selectedChoice===c.draft.id?"현재 선택":"이 안 보기"}</small>
            </button>
          </th>)}</tr></thead>
          <tbody>{rows.map(([name,render])=><tr key={name}><th scope="row">{name}</th>
            {list.map((c,i)=><td key={c.draft.id}>{render(c.assessment!,i)}</td>)}
          </tr>)}</tbody>
        </table>
      </div>
      <div className="sa-notes">
        {list.map(c=>c.assessment!.problems.length>0 && <p key={c.draft.id} className="sa-miss">{c.title} · {c.assessment!.problems.join(" / ")}</p>)}
        {unique.map(s=><p key={s}>{s}</p>)}
        {brief.prefer_window && <p>{first.window_seats==null?"창문 위치가 확인되지 않아 선호 조건에서 제외했어요.":"창가 좌석은 창문에서 중심까지 1.5m 이내인 좌석입니다."}</p>}
        <p>{first.route.label} · 선은 점검 경로, 점은 가장 좁은 위치입니다. {first.route.width_m!=null && first.route.note}</p>
        <p>가구와 주 통로 등을 제외한 면적에서 입석 1인당 1㎡를 가정했습니다. 추가 비용은 기준안보다 늘어난 의자 1개당 3,000원, 테이블 1개당 10,000원으로 계산한 예시입니다.</p>
      </div>
    </div>
    <div className="sa-event-bottom">
      {a.choices.length>1 && <button onClick={()=>{a.setEventDialog(undefined);a.rehearse();}}>
        {a.dirty?"저장 후 리허설":"리허설 비교"} ↗</button>}
      <button className="sa-event-main" onClick={()=>a.setEventDialog("brief")}><SlidersHorizontal size={16}/>조건 조정</button>
    </div>
  </>;
}

export default function EventDialog({agent:a}:{agent:SpaceAgent}) {
  const ref=useRef<HTMLDialogElement>(null);
  const compare=a.eventDialog==="results" && a.compared.length>0;
  useEffect(()=>{
    const el=ref.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  return <dialog className={"sa-event"+(compare?" sa-results":"")} aria-labelledby="sa-event-title" ref={ref}
    onCancel={()=>a.setEventDialog(undefined)}>
    <div className="sa-event-inner">
      <div className="sa-event-head">
        <div><small>{a.model?.place.name} · {compare?"배치안 "+a.compared.length+"개":a.eventBase?.title}</small>
          <h2 id="sa-event-title">{compare?"행사 조건 비교":"행사 조건"}</h2></div>
        <button aria-label="창 닫기" onClick={()=>a.setEventDialog(undefined)}><X size={21}/></button>
      </div>
      {compare?<Comparison agent={a}/>:<BriefForm agent={a}/>}
    </div>
  </dialog>;
}
