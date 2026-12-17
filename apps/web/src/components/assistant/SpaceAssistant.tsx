"use client";

import { SITE_NAME } from "@/lib/brand";
import { useEffect, useRef } from "react";
import { ArrowUpRight, Check, ChevronRight, Cuboid, LoaderCircle, MapPin, Plus, Save, X } from "lucide-react";
import Image from "next/image";
import dynamic from "next/dynamic";
import Link from "next/link";
import HomeAccess from "../workspace/HomeAccess";
import PlaceEvidence from "../venue/PlaceEvidence";
import Composer from "./Composer";
import SpacePreview from "./SpacePreview";
import SaveProject from "./SaveProject";
import ProjectDrawer from "./ProjectDrawer";
import EventDialog from "./EventDialog";
import "./event-planning.css";
import { useSpaceAgent, type SpaceAgent } from "./useSpaceAgent";

const Showcase=dynamic(()=>import("../archviz/Tour").then(m=>m.Showcase),{
  ssr:false,loading:()=><div className="sa-preview-wait" role="status">가든 하우스를 준비하고 있습니다…</div>,
});
const ideas=[
  {image:"garden-pavilion.webp", name:"카페 북토크",prompt:"10 × 8m 카페에서 북토크 20명, 16석, 통로 1.2m로 비교해 줘"},
  {image:"hotel-banquet.jpg", name:"호텔 연회장",prompt:"18 × 12m 연회장 배치 비교해 줘"},
  {image:"two-room-home.jpg", name:"아늑한 거실",prompt:"8 × 6m 거실에 소파를 추가해 줘"},
];

function Ideas({agent}:{agent:SpaceAgent}){
  return <div className="sa-ideas" id="trials">
    <div className="sa-heading"><h2>이렇게 시작해 보세요</h2>
      <Link className="sa-collection" href="/collections">컬렉션 <ChevronRight size={15}/></Link>
      <Link href="/examples">공간 예제 더 보기 <ChevronRight size={15}/></Link></div>
    <div className="sa-cards">
      {ideas.map(idea=><button key={idea.image} disabled={agent.restoring || !!agent.busy} onClick={()=>agent.send(idea.prompt)}>
        <Image src={"/design/"+idea.image} width={420} height={230} alt="" sizes="(max-width:640px) 105px, 280px"/>
        <span><strong>{idea.name} <ArrowUpRight size={17}/></strong>{idea.prompt}</span>
      </button>)}
    </div>
  </div>;
}

function Conversation({agent:a}:{agent:SpaceAgent}){
  const log=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(!log.current)return;
    const prompt=a.pending && !a.busy && log.current.querySelector(".sa-option")?.previousElementSibling;
    if(prompt)prompt.scrollIntoView({block:"start"});
    else log.current.scrollTop=log.current.scrollHeight;
  },[a.messages,a.busy,a.pending]);
  return <div className="sa-log" ref={log} role="log" aria-label="공간 설계 대화">
    {a.loadError && <p role="alert">{a.loadError} <button onClick={()=>window.location.reload()}>다시 시도</button> · <a href="/spaces">내 프로젝트</a></p>}
    {a.project && !a.messages.length && <p className="sa-no-log">{a.project.keep_messages?"이 배치에서 대화를 시작하세요.":"대화 보관이 꺼져 있어요. 저장할 때 다시 켤 수 있어요."}</p>}
    {a.messages.map((m,i)=><div key={i} className={"sa-line sa-"+m.role}>
      {m.role!=="user" && <Cuboid size={19}/>}<p>{m.text}
        {m.role==="agent" && m.choice_key && m.revision!=null && <small className="sa-ref">
          {a.choices.find(c=>c.draft.id===m.choice_key)?.title} · 저장 버전 {m.revision}
        </small>}
      </p>
    </div>)}
    {a.pending && <p>어느 장소를 만들까요? 주소를 확인하고 선택해 주세요.</p>}
    {a.pending?.options.map((item,i)=><button className="sa-option" key={i} disabled={!!a.busy} onClick={()=>a.pick(item)}>
      <MapPin size={16}/><span><strong>{i+1}. {item.name}</strong>{item.address} {item.floor_label}</span><ChevronRight size={17}/>
    </button>)}
    {a.editModel?.evidence?.status==="applied" && <PlaceEvidence evidence={a.editModel.evidence}/>}
    {a.storageError && <p role="alert">탭에 초안을 보관하지 못했어요. 나가기 전에 프로젝트로 저장하세요.</p>}
    {a.busy && <p role="status" className="sa-status"><LoaderCircle className="sa-spin" size={17}/>{a.busy}</p>}
  </div>;
}

export default function SpaceAssistant(){
  const a=useSpaceAgent();
  const started=!!a.model || !!a.messages.length || !!a.busy || !!a.loadError;
  const selected=(a.assembled?.building.levels[a.index]?.doc??a.model?.doc)?.objects?.find(o=>o.id===a.selected);
  const suggestions=selected?["오른쪽으로 10cm 이동","90도 회전","삭제해 줘"]:["의자 2개 추가","화분 추가",a.outside?"벤치 추가":"통로 넓게 재배치"];
  return <main className={"gp-home sa"+(started?" sa-started":"")+(a.model?" sa-editing":"")}>
    <header className="gp-header" inert={!!a.styling?.tab}>
      <ProjectDrawer agent={a}/>
      <Link className="gp-brand" href="/" onClick={started?e=>{e.preventDefault();a.startOver();}:undefined} aria-label={`${SITE_NAME} 홈`}><Cuboid aria-hidden="true"/>{SITE_NAME}</Link>
      {started ? <><button className="sa-new" disabled={!!a.busy} onClick={a.startOver} aria-label="새 대화"><Plus size={17}/><span>새 대화</span></button>
        {a.model && <strong className="sa-title">{a.project?.name??a.model.place.name}</strong>}
        {a.model ? <button className="sa-save" title={a.workspace ? a.workspace+"에 저장" : "프로젝트 저장"}
          disabled={!!a.busy} onClick={a.save}>{a.project && !a.dirty?<Check size={17}/>:<Save size={16}/>}
          {a.guest?"로그인 후 저장":!a.project?"프로젝트 저장":a.dirty?"변경사항 저장":"저장됨 · 관리"}</button>:<HomeAccess guest={a.guest}/>}</>:
        <><nav aria-label="주 메뉴"><Link href="/collections">컬렉션</Link><Link href="/examples">공간 예제</Link><Link href="/design/new">직접 설계</Link><Link href="/pricing">요금제</Link></nav>
          <HomeAccess guest={a.guest}/></>}
    </header>
    {a.saveOpen && a.model && <SaveProject agent={a}/>}
    {a.eventDialog && a.eventBase && <EventDialog agent={a}/>}
    <div className="sa-main">
      <section className="sa-chat" inert={!!a.styling?.tab} aria-label="공간 에이전트">
        {!started && <div className="sa-intro">
          <h1>평면도에서 시작하는<br/>나만의 공간 투어</h1>
          <p>도면이나 실내 사진·영상을 넣어 보세요. 대화로 가구를 배치하고, 완성된 공간을 직접 걷거나 40초 영상으로 볼 수 있어요.</p>
        </div>}
        {started && <Conversation agent={a}/>}
        {a.model && <div className="sa-shortcuts">
          {selected && <button className="sa-selected" onClick={()=>a.setSelected(null)} aria-label={selected.label+" 선택 해제"}>{selected.label}<X size={14}/></button>}
          {suggestions.map(q=><button key={q} disabled={!!a.busy} onClick={()=>a.send(q)}>{q}</button>)}
        </div>}
        <Composer agent={a}/>
        {!started && <div className="sa-cinema-option" role="group" aria-label="공간을 만든 후 시작할 화면">
          <span>생성 후</span>
          {([["film","영상 투어"],["walk","직접 둘러보기"],["connect","층·야외 연결"],["edit","배치 편집"]] as const).map(([mode,label])=>
            <button type="button" key={mode} aria-pressed={a.opening===mode}
              onClick={()=>a.setOpening(mode)}>{label}</button>)}
        </div>}
        {!started && a.opening==="connect" && <p className="sa-connect-hint">먼저 1층 자료를 보내세요. 다음 화면에서 위층 자료와 야외 출입구를 연결할 수 있어요.</p>}
      </section>
      {!started && <><Showcase/><Ideas agent={a}/></>}
      {a.model && <SpacePreview key={a.model.place.name} agent={a}/>}
    </div>
    {!started && <footer id="cases"><Link href="/design/new?method=place">장소 검색</Link><Link href="/design/new">직접 설계</Link>
      <Link href="/cases/joinus">조인어스 사례</Link><Link href="/playback?run=joinus">시뮬레이션</Link><Link href="/pricing">요금제</Link></footer>}
  </main>;
}
