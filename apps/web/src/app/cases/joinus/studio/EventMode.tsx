import { useEffect, useMemo, useState } from "react";
import { createWorld, isInside, type CollisionDoc } from "../../../../components/walkthrough/collision";
import { designBrief } from "../../../../lib/designBrief";
import type { Furniture } from "./studioLayout";
import { propose, rehearsal, routes, seatsOf, valid, type Conditions } from "./session";
import { eventPreview, type Visitor, type SceneView } from "./eventPreview";
import { defaults, type Look } from "./look";
import dynamic from "next/dynamic";
import ServerAnalysis,{type Connection} from "./ServerAnalysis";
import Plan from "./Plan";
import s from "./studio.module.css";

const Model=dynamic(()=>import("./StudioModel"),{ssr:false});
type Props={onValidity:(valid:boolean)=>void;connection:Connection;items:Furniture[];floor:CollisionDoc;look:Look;warning:string;event:Conditions;
  change:(event:Conditions)=>void;apply:(items:Furniture[])=>void;edit:()=>void};
export default function EventMode({onValidity,connection,items,floor,look=defaults,event,change,apply,edit,warning}:Props){
  const world=useMemo(()=>createWorld(floor),[floor]);
  const [analysis,analyze]=useState(() => !!connection.project &&
    (typeof window === "undefined" || new URLSearchParams(window.location.search).get("step") !== "seating"));
  const [draft,setDraft]=useState(event);
  const [brief,setBrief]=useState("");
  const [notice,tell]=useState("");
  const [choices,setChoices]=useState<ReturnType<typeof propose>>([]);
  const [selected,select]=useState(-1);
  const [time,seek]=useState(0);
  const [playing,play]=useState(false);
  const [three,show3D]=useState(false);
  const [full,setFull]=useState(false);
  const [rate,setRate]=useState(4);
  const [shot,setShot]=useState<SceneView>();
  const proposal=choices[selected];
  const paths=useMemo(()=>routes(floor,items),[floor,items]);
  const current=proposal?.paths??paths;
  const plan=proposal?.items??items;
  const entry=useMemo(()=>rehearsal(current,event),[current,event]);
  const preview=useMemo(()=>full && !analysis ? eventPreview(floor,plan,event) : null,[full,analysis,floor,plan,event]);
  const schedule=preview && !("error" in preview) ? preview : null;
  const run=schedule??entry;
  const missing=current.filter(r=>!r.path.length);
  const invalid=!valid(draft);
  useEffect(()=>{onValidity(!invalid);return ()=>onValidity(true);},[invalid,onValidity]);
  const blocked=!!warning || invalid || !run.duration || (full && !schedule);
  const people=useMemo(()=>schedule?.at(time),[schedule,time]);
  const positions=useMemo(()=>people??(full?[]:entry.at(time)),[people,entry,full,time]);
  const count=(state:Visitor["state"])=>people?.filter(p=>p.state===state).length??0;
  const seated=count("seated");
  const talking=new Set(people?.flatMap(p=>p.chat?[p.chat]:[])).size;
  const solo=people?.filter(p=>p.solo && p.speed>0).length??0;
  const multiplier=full?rate:4;
  useEffect(()=>{
    if(!playing)return;
    const ms=full?40:100;
    const timer=window.setInterval(()=>seek(t=>Math.min(run.duration,t+ms*multiplier/1000)),ms);
    return ()=>window.clearInterval(timer);
  },[playing,run,full,multiplier]);
  useEffect(()=>{if(time>=run.duration)play(false);},[time,run]);
  useEffect(()=>{if(shot && (time<shot.start || time>=shot.end))setShot(undefined);},[time,shot]);
  function reset(){play(false);seek(0);setShot(undefined);}
  function revealStage(){
    if(window.matchMedia("(max-width:760px)").matches)window.scrollTo(0,0);
  }
  function update(next:Conditions){
    reset();tell("");setDraft(next);setChoices([]);select(-1);
    if(valid(next))change(next);
  }
  function choose(n:number){
    reset();select(n);show3D(false);
    if(window.matchMedia("(max-width:760px)").matches)window.scrollTo(0,0);
  }
  const arrived=run.trips.filter(trip=>trip.end<=time).length;
  const activity=talking?`대화 ${talking}그룹`:count("exiting")?`퇴장 중 ${count("exiting")}명`:
    count("circulating")?`이동 중 ${count("circulating")}명`:seated?`착석 ${seated}명`:arrived===event.guests?"퇴장 완료":`장내 ${positions.length}명`;
  return <>
    <div className={s.stage}>
      {three?<Model items={plan} highWalls={false} selected="" onSelect={()=>{}} look={look} visitors={full?undefined:positions} eventPeople={people} seconds={time} shot={shot}/>:
        <Plan items={analysis?plan.filter(p=>p.id!=="prop_chair_56" || isInside(world,p)):plan} floor={floor} together={false} snap={false} select={()=>{}} commit={()=>{}} preview={()=>{}} invalid={new Set()}
          journey={{analysis,desk:schedule?.desk,paths:analysis||full?[]:current,positions:analysis?[]:positions,added:new Set(proposal?.items.slice(items.length).map(p=>p.id))}}/>}
      {!analysis && <section className={s.viewSwitch} aria-label="리허설 보기">
        <button aria-pressed={!three} onClick={()=>show3D(false)}>도면</button>
        <button aria-pressed={three} onClick={()=>show3D(true)}>3D</button>
      </section>}
      {three && shot && <button className={s.overview} onClick={()=>setShot(undefined)}>전체 보기</button>}
      <span className={s.runTag}>{proposal?"미리보기 · ":""}{seatsOf(plan,world)}석 · {analysis?(event.seats>seatsOf(plan,world)?`목표까지 ${event.seats-seatsOf(plan,world)}석 부족`:"운영 지점"):full?activity:positions.length+"명 이동 중"}</span>
    </div>
    <aside className={s.panel+" "+s.eventPanel}>
      <div className={s.panelTop}><strong>행사 리허설</strong><button onClick={edit}>배치 수정</button></div>
      <div className={s.switcher}><button aria-pressed={!analysis} onClick={()=>analyze(false)}>배치·입장</button><button aria-pressed={analysis} onClick={()=>{reset();show3D(false);select(-1);analyze(true);}}>군중 분석</button></div>
      {!analysis && connection.error && <p role="alert">{connection.error}</p>}
      {!analysis && <form onSubmit={e=>{
        e.preventDefault();const b=designBrief(brief);
        if(b.participants===undefined && b.seat_target===undefined){tell("인원이나 좌석을 입력하세요. 예시 70명 65석");return;}
        const guests=b.participants??draft.guests;
        update({...draft,guests,seats:b.seat_target??Math.min(draft.seats,guests)});
        tell("참가자와 좌석 숫자만 반영했습니다.");
      }}><input aria-label="인원과 좌석" placeholder="예시 70명 65석" value={brief} onChange={e=>setBrief(e.target.value)}/><button className={s.outline}>반영</button></form>}
      <div className={s.eventFields}>{([["guests","참가자","명",1,200],["seats","목표 좌석","석",0,Number.isFinite(draft.guests)?Math.max(0,draft.guests):200],["interval","입장 간격","초",1,10]] as const).map(([k,title,unit,min,max])=>
        <label key={k}>{title}<span><input aria-label={title} type="number" min={min} max={max} value={Number.isFinite(draft[k])?draft[k]:""} onChange={e=>update({...draft,[k]:e.target.valueAsNumber})}/>{unit}</span></label>)}</div>
      {invalid && <p role="alert">참가자 1~200명, 좌석 0~참가자 수, 입장 간격 1~10초를 정수로 입력하세요.</p>}
      {warning && <p role="alert">{warning} 배치를 수정하세요.</p>}
      {analysis?<ServerAnalysis connection={{...connection,dirty:connection.dirty||invalid}} event={draft} invalid={invalid} update={next=>update({...draft,desks:next.desks,bar:next.bar})} disabled={invalid||!!warning}/>:<>
      <button className={s.primary} disabled={invalid||!!warning} onClick={()=>{
        reset();select(-1);show3D(false);const result=propose(floor,items,event);setChoices(result);
        if(result.length)window.requestAnimationFrame(()=>document.getElementById("seat-options")?.scrollIntoView({block:"nearest"}));
        tell(result.length?"추가 의자는 녹색입니다. 비교 후 적용하세요.":seatsOf(items,world)>=event.seats?"이미 목표 좌석을 충족합니다.":"통로를 유지할 자리가 부족합니다.");
      }}>자동 배치 · {seatsOf(items,world)}석에서 시작</button>
      {notice && <small role="status">{notice}</small>}
      {!!choices.length && <div id="seat-options" className={s.proposals}>
        <button aria-pressed={!proposal} onClick={()=>choose(-1)}>현재 배치 <b>{seatsOf(items,world)}석</b></button>
        {choices.map((o,i)=><button key={o.label} aria-pressed={selected===i} onClick={()=>choose(i)}>{o.label} <b>+{o.added}석</b></button>)}
        {proposal && <button className={s.primary} onClick={()=>{apply(plan);choose(-1);setChoices([]);tell("배치를 적용했습니다. 실행 취소로 복구할 수 있습니다.");}}>이 안 적용</button>}
      </div>}
      {event.seats>seatsOf(plan,world) && <small>목표까지 {event.seats-seatsOf(plan,world)}석 부족</small>}
      <div className={s.trip}>
        <div className={s.switcher} role="group" aria-label="재생 범위">
          <button aria-pressed={!full} onClick={()=>{if(full){reset();setFull(false);}}}>입장만</button>
          <button aria-pressed={full} onClick={()=>{if(!full){reset();setFull(true);revealStage();}}}>전체 행사</button>
        </div>
        {full ? schedule ? <>
          <strong>착석 {schedule.seats}명 · 입석 {event.guests-schedule.seats}명 · 대화 {schedule.conversations}회</strong>
          <div className={s.moments} role="group" aria-label="장면 이동">
            {schedule.markers.map(m=><button key={m.label} disabled={blocked} aria-current={time===m.time?"time":undefined} onClick={()=>{
              play(false);seek(m.time);revealStage();
              setShot(m.view ? {...m.view}:undefined);
            }}>{m.label}</button>)}
          </div>
          <div>
            <span>장내 {positions.length}명 · 착석 {seated}명{solo>0 && ` · 혼자 걷기 ${solo}명`}</span>
            <button className={s.rate} onClick={()=>setRate(rate===4?1:4)} aria-label={rate===4?"기본 속도로 전환":"4배속으로 전환"}>{rate}배속</button>
          </div>
        </> : <p role="alert">{preview?.error}</p> : <>
        <strong>입구에서 {current.length-missing.length}곳까지 이동 가능</strong>
        {missing.length>0 && <p role="alert">경로 없음 · {missing.map(p=>p.label).join(", ")} 제외</p>}
        <p>{current.filter(p=>p.path.length).map(p=>p.label).join(" · ")}</p>
        </>}
        {(!full||schedule) && <>
        <input type="range" aria-label="리허설 시간" min={0} max={run.duration} step={.1} value={time} disabled={blocked}
          onChange={e=>{play(false);seek(e.target.valueAsNumber);}}/>
        <div><span>{Math.floor(time)} / {run.duration}초</span><span>{full?"퇴장":"도착"} {arrived} / {event.guests}명</span></div>
        <div><button className={s.primary} disabled={blocked} onClick={()=>{if(time>=run.duration)seek(0);if(!playing && !time)show3D(true);if(full && !playing)revealStage();play(!playing);}}>{playing?"일시 정지":full?"행사 재생":"입장 재생 · 4배속"}</button>
          <button onClick={reset}>처음으로</button></div>
        </>}
      </div>
      {full?<small>참가자마다 다른 시간에 자리에 앉아 이야기하거나, 여럿이 모이거나, 혼자 공간을 둘러봅니다. 3D에서 대화나 혼자 걷기 장면을 누르면 가까이 볼 수 있습니다. 이 미리보기는 대기와 사람 간 충돌을 계산하지 않습니다.</small>:
        <small>도면 안의 의자만 집계합니다. 현재 가구와 벽을 피해 목적지별로 균등 분산합니다. 보행 속도 1.2 m/s 기준이며 사람 간 대기와 충돌은 계산하지 않습니다.</small>}
      </>}
    </aside>
  </>;
}
