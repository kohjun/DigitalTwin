"use client";

import Link from "next/link";
import { useContext, useEffect, useState, type FormEvent } from "react";
import { SITE_NAME } from "@/lib/brand";
import { api, type ProjectLayout, type ProjectSummary, type RehearsalStudy, type RehearsalSpec,
  type DraftReview, type DraftReviewRequest } from "@/lib/api";
import { ReadOnlyWorkspace } from "../workspace/WorkspaceGate";
import Report, { priorities, recommended, routes } from "./Report";
import ShareReport from "./ShareReport";

type Setup = {
  project:ProjectSummary; plans:ProjectLayout[]; spec:RehearsalSpec;
  standard:boolean; latest?:RehearsalStudy|null; warning:string;
};

async function load(layoutId:string):Promise<Setup>{
  const project=(await api.projects()).find(p=>p.layouts.some(l=>l.id===layoutId));
  if(!project)throw new Error("이 팀의 배치안을 찾을 수 없습니다. 프로젝트와 팀을 확인하세요.");
  const origin=project.layouts.find(l=>l.id===layoutId)!;
  const plans=project.layouts.filter(l=>l.floorplan_version===origin.floorplan_version);
  if(plans.length<2)throw new Error("같은 도면에 배치안을 두 개 이상 저장해 주세요.");
  const standard=project.version===origin.floorplan_version && project.fidelity_tier==="standard" && project.status==="approved";
  const fp=new URLSearchParams(window.location.search).get("fingerprint");
  const latest=standard?await api.rehearsal(layoutId,fp??undefined):null;
  if(latest && !latest.stale)return {project,plans,spec:latest.spec,latest,standard,warning:""};
  let warning=latest?.stale?"도면이나 배치가 변경됐습니다. 최신 버전으로 다시 비교하세요.":
    fp?"요청한 비교 기록을 찾지 못했습니다. 새 조건을 확인하세요.":"";
  let chat;
  if(project.conversation){
    try{chat=await api.placeConversation(project.id);}
    catch{warning="저장한 대화 조건을 읽지 못했습니다. 인원과 통로 폭을 직접 확인하세요.";}
  }
  const active=chat?.choices.find(c=>c.layout_id===layoutId);
  const scenario=active?.scenario;
  const brief=active?.assessment?.brief??scenario?.brief;
  const group=chat?.choices.filter(c=>scenario && c.scenario?.base_key===scenario.base_key
    && JSON.stringify(c.scenario.brief)===JSON.stringify(scenario.brief))??[];
  const ids=[...new Set([group.find(c=>c.key===scenario?.base_key)?.layout_id,
    ...group.map(c=>c.layout_id),layoutId,...plans.map(p=>p.id)])];
  const selected=ids.flatMap(id=>plans.filter(p=>p.id===id)).slice(0,Math.min(4,group.length>=2?group.length:4));
  if(!selected.includes(origin))selected[selected.length-1]=origin;
  const spec:RehearsalSpec={
    layouts:selected.map(p=>({layout_id:p.id,revision:p.revision})),
    participants:brief?.attendees??project.declared_capacity??20, seat_target:brief?.seats??0,
    min_aisle_m:brief?.aisle_m??(standard?0:1.2), priority:"balanced",
    route_to:brief?.route_to, room_id:brief?.room_id, budget_krw:brief?.budget_krw,
    arrival_minutes:10,service_seconds:20,servers:2,
  };
  return {project,plans,spec,standard,warning};
}

function draftSpec(spec:RehearsalSpec):DraftReviewRequest {
  const {layouts,participants,seat_target,min_aisle_m,room_id,route_to,budget_krw}=spec;
  return {pins:layouts,participants,seat_target,aisle_m:min_aisle_m,room_id,route_to,budget_krw};
}

function back(project?:ProjectSummary){
  return <header className="rh-top"><Link href="/">{SITE_NAME}</Link>
    <nav>{project?.conversation && <Link href={"/?project="+project.id}>대화로 돌아가기</Link>}
      <Link href="/spaces">내 프로젝트</Link></nav></header>;
}

export default function RehearsalStudio({layoutId}:{layoutId:string}){
  const readOnly=useContext(ReadOnlyWorkspace);
  const [setup,setSetup]=useState<Setup>();
  const [error,setError]=useState("");
  useEffect(()=>{
    let live=true;
    if(!readOnly)load(layoutId).then(data=>{if(live)setSetup(data);})
      .catch((e:Error)=>{if(live)setError(e.message);});
    return ()=>{live=false;};
  },[layoutId,readOnly]);
  return <main className="rh-page">
    {back(setup?.project)}
    <div className="rh-shell">
      {setup?<Workspace {...setup}/>:<>
        <h1>행사 리허설</h1>
        {readOnly?<p>비교를 만들려면 편집 권한이 필요합니다. 공유받은 링크에서는 결과를 볼 수 있습니다.</p>:
          error?<p role="alert">{error} <button className="rh-btn" onClick={()=>location.reload()}>다시 열기</button></p>:
          <p role="status">저장한 배치안과 행사 조건을 확인하는 중…</p>}
      </>}
    </div>
  </main>;
}

function Workspace({project,plans,standard,spec:initial,latest,warning}:Setup){
  const initialOrder=initial.layouts.map(p=>p.layout_id);
  const [ids,setIds]=useState(initialOrder);
  const [study,setStudy]=useState(latest);
  const [review,setReview]=useState<{draft:DraftReview;request:DraftReviewRequest}>();
  const [busy,setBusy]=useState("");
  const [error,setError]=useState("");
  const [notice,setNotice]=useState(warning);
  const [open,setOpen]=useState(!latest);
  const [fullEvent,setFullEvent]=useState(!!initial.event_minutes);
  const [retry,setRetry]=useState(0);
  const pending=study?.status==="queued"||study?.status==="running";
  const locked=!!busy||pending;
  const plan=(id:string)=>plans.find(p=>p.id===id)!;
  const pins=study?.spec.layouts??review?.request.pins??[];
  const names=pins.map(p=>plan(p.layout_id)?.name);
  const winner=study?recommended(study):review?.draft.recommended_index;
  const ready=!!review || (study?.status==="succeeded" && !!study.ranking && !study.stale);
  const fingerprint=study?.fingerprint??review?.draft.fingerprint;

  useEffect(()=>{
    if(!pending||!study)return;
    let live=true;
    const timer=window.setTimeout(async()=>{
      try{
        const updated=await api.rehearsal(study.spec.layouts[0].layout_id,study.fingerprint);
        if(!updated)throw new Error("실행 기록을 찾지 못했습니다.");
        if(live)setStudy(updated);
      }catch(e){if(live)setError(e instanceof Error?e.message:"연결을 확인하세요.");}
    },2000);
    return ()=>{live=false;window.clearTimeout(timer);};
  },[pending,study,retry]);

  function clear(){
    setStudy(undefined);setReview(undefined);setError("");setNotice("");
    if(location.search)window.history.replaceState(window.history.state,"",location.pathname);
  }
  async function compare(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(locked||ids.length<2)return;
    const data=new FormData(event.currentTarget);
    const spec:RehearsalSpec={
      layouts:ids.map(id=>({layout_id:id,revision:plan(id).revision})),
      participants:Number(data.get("participants")),seat_target:Number(data.get("seat_target")),
      min_aisle_m:Number(data.get("aisle_m")),budget_krw:data.get("budget")?Number(data.get("budget")):null,
      room_id:data.has("room")?initial.room_id:null,route_to:(data.get("route")||null) as RehearsalSpec["route_to"],
      priority:(data.get("priority")??"balanced") as RehearsalSpec["priority"],
      arrival_minutes:Number(data.get("arrival")??10),servers:Number(data.get("servers")??2),
      service_seconds:Number(data.get("service")??20),
      ...(standard && fullEvent ? { event_minutes:Number(data.get("event_minutes")) } : {}),
    };
    clear();setBusy("공통 조건과 경로를 확인하는 중…");
    try{
      if(standard){
        const preview=await api.previewRehearsal(spec);
        const existing=await api.rehearsal(ids[0],preview.fingerprint);
        setStudy(existing??preview);
        if(existing)setNotice("같은 조건으로 실행한 기록을 불러왔습니다. 추가 사용량은 없습니다.");
      }else{
        const request=draftSpec(spec);
        setReview({draft:await api.reviewAccess(request),request});
      }
      setOpen(false);
    }catch(e){setError(e instanceof Error?e.message:"조건을 확인하세요.");}
    finally{setBusy("");}
  }
  async function start(){
    if(!study || locked || study.status!=="preview")return;
    setBusy("비교 실행을 요청하는 중…");setError("");
    try{
      const next=await api.startRehearsal(study.spec,study.fingerprint);
      setStudy(next);
      window.history.replaceState(window.history.state,"","/rehearsals/"+ids[0]+"?fingerprint="+next.fingerprint);
    }catch(e){setError(e instanceof Error?e.message:"실행 요청을 확인하세요.");}
    finally{setBusy("");}
  }

  return <>
    <div className="rh-intro">
      <div><span className="rh-overline">{project.name} · 도면 v{plans[0].floorplan_version}</span>
        <h1>행사 리허설</h1></div>
      <span className="rh-badge">{standard?"Standard · 시뮬레이션":"초안 · 평면 점검"}</span>
    </div>
    {!standard && <p className="rh-help">좌석까지 갈 수 있는 경로와 통로 폭을 비교합니다. 대기 시간과 혼잡도 예측은 실측 검수를 통과한 Standard 공간에서 사용할 수 있습니다.
      {project.status!=="approved" && <> <Link href={"/venue-versions/"+project.version_id}>도면 검수하기 ↗</Link></>}</p>}
    <form className="rh-setup" onSubmit={compare} onChange={clear}>
      <div className="rh-setup-title"><h2>공통 행사 조건</h2>
        <button type="button" className="rh-btn" aria-expanded={open} disabled={locked} onClick={()=>setOpen(!open)}>
          {open?"접기":"조건 변경"}</button></div>
      <fieldset hidden={!open} disabled={locked}>
        <legend>비교할 배치안 {ids.length} / 4</legend>
        <div className="rh-picks">{[...initialOrder.map(plan),...plans.filter(p=>!initialOrder.includes(p.id))].map(p=>{
          const n=ids.indexOf(p.id);
          return <label key={p.id} data-active={n>=0}>
            <input type="checkbox" checked={n>=0} disabled={n<0 && ids.length>=4}
              onChange={()=>setIds(n<0?[...ids,p.id]:ids.filter(id=>id!==p.id))}/>
            <span>{n>=0 && (n+1)+"안 · "}{p.event_name && p.event_name+" · "}{p.name} <small>r{p.revision}</small></span>
          </label>;
        })}</div>
        <p className="rh-note">같은 층에서 2~4개를 선택하세요. 추가 대여비는 1안의 가구를 기준으로 계산합니다.</p>
        {standard && <div className="rh-program">
          <label>리허설 범위
            <select value={fullEvent?"full":"entry"} onChange={e=>setFullEvent(e.target.value==="full")}>
              <option value="entry">입장·접수</option>
              <option value="full">전체 행사</option>
            </select>
          </label>
          <label hidden={!fullEvent}>본행사 시간 (분)
            <input type="number" name="event_minutes" min="1" max="120" required disabled={!fullEvent}
              defaultValue={initial.event_minutes||10}/>
          </label>
          <p className="rh-note">{fullEvent
            ?"접수 후에는 자리에 앉아 이야기하거나, 여럿이 모여 대화하거나, 혼자 걷습니다. 각자 자리로 돌아와 퇴장하는 과정까지 재생합니다."
            :"접수를 마치면 퇴장합니다. 착석과 행사 중 이동까지 보려면 전체 행사를 선택하세요."}</p>
        </div>}
        <div className="rh-fields">
          <label>행사 인원 (명)<input type="number" name="participants" min="1" max="1000" required defaultValue={initial.participants}/></label>
          <label>최소 좌석 (석)<input type="number" name="seat_target" min="0" max="1000" required defaultValue={initial.seat_target}/></label>
          <label>최소 통로 폭 (m)<input type="number" name="aisle_m" min={standard?0:.4} max="20" step="any" required defaultValue={initial.min_aisle_m}/></label>
          <label>통로 점검 경로<select name="route" defaultValue={initial.route_to??""}>
            <option value="">주 통로</option>{Object.entries(routes).map(([v,t])=><option key={v} value={v}>입구 → {t}</option>)}
          </select></label>
          {standard && <>
            <label>입장 시간 (분)<input type="number" name="arrival" min="1" max="60" required defaultValue={initial.arrival_minutes}/></label>
            <label>1인당 접수 (초)<input type="number" name="service" min="1" max="120" required defaultValue={initial.service_seconds}/></label>
            <label>접수 창구 (개)<input type="number" name="servers" min="1" max="4" required defaultValue={initial.servers}/></label>
            <label>추천 우선순위<select name="priority" defaultValue={initial.priority}>
              {Object.entries(priorities).map(([v,t])=><option value={v} key={v}>{t}</option>)}
            </select></label>
          </>}
          <label>추가 대여 예산 (원)<input type="number" name="budget" min="0" max="1000000000000" placeholder="제한 없음" defaultValue={initial.budget_krw??""}/></label>
          {initial.room_id && <label className="rh-check"><input type="checkbox" name="room" defaultChecked/>대화에서 지정한 방 기준</label>}
        </div>
        <div className="rh-actions">
          <button className="rh-btn primary" disabled={ids.length<2} type="submit">{standard?"실행 조건과 사용량 확인":"동선 비교하기"}</button>
          {ids.length<2?<span role="status">배치안을 2개 이상 선택하세요.</span>:standard && <span>통로 폭 0m는 제한 없음입니다. 미리보기는 사용량에 포함되지 않습니다.</span>}
        </div>
      </fieldset>
    </form>
    {busy && <p role="status">{busy}</p>}
    {notice && <p role="status" className="rh-help">{notice}</p>}
    {error && <p role="alert" className="rh-warn">{error} {pending?<button className="rh-btn" onClick={()=>{setError("");setRetry(retry+1);}}>다시 연결</button>:
      <button className="rh-btn" onClick={()=>location.reload()}>최신 배치 다시 열기</button>}</p>}
    {study?.status==="preview" && <section className="rh-approve">
      <div><h2>예상 사용량 {study.estimated_runs}회</h2>
        <p>배치안 {study.options.length}개 × 공통 시드 {study.repeats}회 · {study.spec.participants}명이 {study.spec.arrival_minutes}분간 입장합니다.</p>
        <p>가상 접수처 창구 {study.spec.servers}개에서 1명당 {study.spec.service_seconds}초간 접수
          {study.spec.event_minutes
            ?` 후 ${study.spec.event_minutes}분간 본행사를 진행합니다. 착석·입석, 중간 이동과 교류, 복귀, 퇴장을 포함합니다.`
            :" 후 퇴장합니다. 착석과 개별 시설 이용은 제외합니다."}</p>
        {study.options.some(o=>o.issues.length>0) && <p className="rh-warn">조건 미충족 안도 실행 횟수에 포함되며 추천에서 제외됩니다.</p>}
      </div>
      <button className="rh-btn primary" disabled={locked} onClick={start}>{study.estimated_runs}회 시뮬레이션 실행</button>
    </section>}
    {pending && study && <section className="rh-approve" role="status"><div>
      <h2>{study.status==="queued"?"실행 대기 중":"이동 시뮬레이션 중"} · {study.options.reduce((sum,o)=>sum+o.completed,0)} / {study.estimated_runs}회</h2>
      <p>창을 닫아도 실행됩니다. 이 프로젝트에서 리허설 비교를 다시 열면 진행 상황을 볼 수 있습니다.</p>
    </div></section>}
    {study?.stale && <p className="rh-warn">실행 후 배치가 수정됐습니다. 최신 버전을 다시 불러와 비교하세요. <a href={location.pathname}>최신 안 열기</a></p>}
    {(study?.status==="failed"||study?.status==="degraded") && <p className="rh-warn">모든 회차가 정상적으로 완료되지 않아 추천과 공유를 보류합니다. 배치별 오류를 확인하고 조건을 조정하세요.</p>}
    {(study||review) && <Report draft={review?.draft} study={study} names={study?undefined:names}/>}
    {ready && fingerprint && <ShareReport key={fingerprint} pins={pins} names={names} initial={winner??0}
      draft={review?.request} fingerprint={fingerprint}/>}
  </>;
}
