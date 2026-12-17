import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState } from "react";
import { Box, Check, Copy, Clapperboard, Footprints, Layers, LampCeiling, PanelsTopLeft, Scan, Undo2 } from "lucide-react";
import InteriorPicker, {type InteriorPreview} from "./InteriorPicker";
import {roomFurniture} from "./individualDesign";
import "./detail-editor.css";
import { yardAt } from "./levelEdits";
import type { DraftAction } from "@/lib/api";
import "./level-tools.css";
import { choiceLimit } from "./conversation";
import type {Edition} from "./editions";
import type { EventAssessment, PlacePreview } from "@/lib/api";
import { width, verdict } from "./eventPlanning";
import { basis, dimensions, seats, type SpaceAgent } from "./useSpaceAgent";

const Scene=dynamic(()=>import("../event/LayoutScene"),{ssr:false,loading:()=> <p role="status">3D 공간을 여는 중…</p>});
const DetailEditor=dynamic(()=>import("./DetailEditor"),{ssr:false});
const DesignReview=dynamic(()=>import("./DesignReview"),{ssr:false});
const HandoffDialog=dynamic(()=>import("./HandoffDialog"),{ssr:false});
const EditionDialog=dynamic(()=>import("./EditionDialog"),{ssr:false});
const Tour=dynamic(()=>import("../walkthrough/ApiWalkthrough").then(m=>m.DraftWalkthrough),{ssr:false,loading:()=> <p role="status">둘러보기를 여는 중…</p>});

const Cinema=dynamic(()=>import("../archviz/Tour"),{ssr:false,loading:()=> <p role="status">투어를 준비하고 있습니다…</p>});
const LinkDialog=dynamic(()=>import("../archviz/LinkDialog"),{ssr:false,loading:()=> <p role="status">층별 도면을 여는 중…</p>});
const ReviewDialog=dynamic(()=>import("./ReviewDialog"),{ssr:false,loading:()=> <p role="status">보정 화면을 여는 중…</p>});
const Building=dynamic(()=>import("../archviz/BuildingOverview"),{ssr:false,loading:()=> <p role="status">건물 조감도를 여는 중…</p>});
const furnishings=[["chair","의자"],["table","테이블"],["sofa","소파"],["plant","화분"],["bench","벤치"],
  ["bed","침대"],["bookcase","책장"],["tv","TV"]] as const;

function LevelTools({agent:a}:{agent:SpaceAgent}){
  const links=a.active!.links!,locked=!!a.busy;
  const yard=yardAt(links,a.index);
  const bar=useRef<HTMLDivElement>(null);
  useEffect(()=>{bar.current?.querySelector('button[aria-pressed="true"]')?.scrollIntoView({block:"nearest",inline:"nearest"});},[a.index,a.overview]);
  return <div className="sa-level-tools">
    <div className="sa-levels" ref={bar} role="group" aria-label="편집할 층">
      <button disabled={locked} aria-pressed={a.overview} onClick={a.buildingView}><Layers size={15}/>건물 전체</button>
      {["1층",...links.levels.map(u=>u.name)].map((name,i)=>
        <button key={i} disabled={locked} aria-pressed={!a.overview && a.index===i} onClick={()=>a.selectFloor(i)}>{name}</button>)}
    </div>
    {!a.overview && <div className="sa-floor-actions">
      {yard && <div className="sa-areas" role="group" aria-label="가구를 배치할 구역">
        <button disabled={locked} aria-pressed={!a.outside} onClick={()=>a.selectFloor(a.index)}>실내</button>
        <button disabled={locked} aria-pressed={a.outside} onClick={()=>a.selectFloor(a.index,true)}>야외</button>
      </div>}
      {a.selected ? <>
        <button disabled={locked} onClick={()=>a.quickAction("rotate")}>90° 회전</button>
        <button disabled={locked} onClick={()=>a.quickAction("remove")}>삭제</button>
      </> : <select aria-label="가구 추가" value="" disabled={locked} onChange={e=>a.quickAction("add",e.target.value as DraftAction["kind"])}>
        <option value="" disabled>＋ 가구 추가</option>
        {furnishings.slice(0,a.outside?5:undefined).map(([kind,label])=><option key={kind} value={kind}>{label}</option>)}
      </select>}
    </div>}
  </div>;
}

// Show each alternative in the same world coordinates, without extra WebGL contexts.
export function Plan({model,assessment,region}:{model:PlacePreview;assessment?:EventAssessment;region?:[number[],number[]]}){
  const {floor,doc}=model;
  const route=assessment?.route;
  const boundary=floor.spaces.flatMap(s=>s.boundary);
  const xs=boundary.map(p=>p[0]), ys=boundary.map(p=>p[1]);
  const left=Math.min(...xs),top=Math.max(...ys);
  const size=[left-.3,-top-.3,Math.max(...xs)-left+.6,top-Math.min(...ys)+.6];
  return <svg aria-hidden="true" viewBox={size.join(" ")} className="sa-plan">
    <g transform="scale(1,-1)">
      {floor.spaces.map(s=><polygon key={s.id} points={s.boundary.join(" ")} fill="#fff" stroke="#665d53" strokeWidth=".15"/>)}
      {region && <rect x={region[0][0]} y={region[0][1]} width={region[1][0]-region[0][0]} height={region[1][1]-region[0][1]}
          fill="#edd5b2" stroke="#856036" strokeWidth=".08" strokeDasharray=".21 .09"/>}
      {[...floor.columns??[], ...floor.fixed_objects??[], ...doc.objects??[]].map(({footprint:f},i)=>{
        const fill=i<(floor.columns?.length??0)+(floor.fixed_objects?.length??0)?"#302a24":"#af8050";
        if(f.shape==="polygon")return <polygon key={i} fill={fill} points={f.points.join(" ")}/>;
        const [x,y]=f.center;
        return f.shape==="circle"?<circle key={i} fill={fill} cx={x} cy={y} r={f.radius_m}/>:
          <rect key={i} fill={fill} x={x-f.size[0]/2} y={y-f.size[1]/2} width={f.size[0]} height={f.size[1]}
            transform={"rotate("+f.rotation_deg+" "+x+" "+y+")"}/>;
      })}
      {!!route?.path?.length && <polyline points={route.path.join(" ")} fill="none" stroke="#473324" strokeWidth=".16" strokeDasharray=".32 .13"/>}
      {route?.bottleneck && <circle cx={route.bottleneck[0]} cy={route.bottleneck[1]} r=".23" fill="#d6542e" stroke="white" strokeWidth=".06"/>}
    </g>
  </svg>;
}

export default function SpacePreview({agent:a}:{agent:SpaceAgent}){
  const [show,setShow]=useState<boolean>();
  const strip=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    strip.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({block:"nearest",inline:"nearest"});
  },[a.selectedChoice,a.choices.length]);
  const {model:base,assembled}=a;
  const model=a.editModel??base;
  const [sample,setSample]=useState<InteriorPreview>();
  const [ceiling,setCeiling]=useState(false);
  const [issued,setIssued]=useState<Edition>();
  const [managePaths,setManagePaths]=useState(false);
  const final=a.choices.find(c=>c.designFinal);
  const custom=a.styling?.tab;
  const furniture=useMemo(()=>custom && model && a.styling?.roomId ? roomFurniture(model,a.styling.roomId) : [],
    [custom,model,a.styling?.roomId]);
  const chosenPiece=furniture.find(o=>o.id===a.styling?.itemId)??furniture[0];
  const preview=a.styling ? sample : undefined;
  const view=a.styling ? "render" : a.view;
  const links=a.active?.links;
  const {setLinking,cinema}=a;
  const title=a.project?.name;
  const venue=a.project?.venue_id;
  const active=a.active;
  const sync=useMemo(()=>a.teamSession && venue && active?.layout_id && active.revision!==undefined &&
    !active.modified && !active.linksChanged && !active.pendingLinks && !assembled?.errors.length
      ? {venue,choice:active.draft.id,layout:active.layout_id,revision:active.revision} : undefined,[a.teamSession,venue,active,assembled]);
  const openPaths=managePaths || !!(sync && a.teamRequest?.choice===sync.choice);
  const coverage=base?.evidence?.coverage;
  const source=useMemo(()=>{
    if(!base || !cinema)return;
    const model=base,result=assembled;
    const visibility=coverage?.method==="unregistered"?"카메라 위치 미확정":
      coverage?.method==="floor" && coverage.visible_percent<100?"미확인 "+ +(100-coverage.visible_percent).toFixed(1)+"%":"";
    return {floor:model.floor,doc:model.doc,title:title??model.place.name,start:{index:a.index,outside:a.outside},sync,openPaths,
      configure:()=>setLinking(true),connection:result && !result.errors.length ? result.building : undefined,linkError:result?.errors[0],
      basis:[basis(model)+(model.evidence?.status==="applied"?" 추정":""),dimensions(model),visibility].filter(Boolean).join(" · ")};
  },[base,assembled,cinema,title,coverage,setLinking,a.index,a.outside,sync,openPaths]);
  if(!model || !base)return null;
  const close=()=>{a.clearTeamRequest();setIssued(undefined);a.setPair(undefined);a.setDesignPanel(undefined);};
  if(a.designPanel==="compare")return <DesignReview agent={a} close={close}/>;
  if(a.designPanel==="handoff" && final)return <HandoffDialog choice={final} project={a.project} dirty={a.dirty}
    save={a.save} close={close} published={entry=>{setIssued(entry);a.setDesignPanel("editions");}}/>;
  if(a.designPanel==="editions" && a.project)return <EditionDialog key={a.project.venue_id} id={a.project.venue_id}
    teamSession={a.teamSession} requested={a.teamRequest} initial={issued} count={a.choices.length} close={close}
    fork={(choice,title)=>{a.clearTeamRequest();a.forkEdition(choice,title);setIssued(undefined);}}/>;
  const canStyle=!a.overview && !a.outside && model.floor.spaces.some(s=>s.kind!=="outdoor");
  const closeCinema=()=>{a.clearTeamRequest();setManagePaths(false);a.setCinema(false);};
  const openStyle=()=>{closeCinema();a.setStyling({});};
  if(a.reviewing)return <ReviewDialog agent={a}/>;
  if(a.linking)return <LinkDialog base={base} links={links} initialLevel={a.index||undefined} close={()=>a.setLinking(false)} apply={a.applyLinks}/>;
  if(a.cinema)return <section className="sa-canvas">
    <Cinema startInside={a.cinema==="walk"} source={source} onClose={closeCinema}
      onStyle={canStyle && !links ? openStyle : undefined}/>
  </section>;
  const observed=model.evidence?.coverage;
  const hatch=show ?? (observed?.method==="floor" && observed.visible_percent>0 && observed.visible_percent<100);
  const level=assembled?.building.levels[a.index];
  const whole=a.overview && assembled && !assembled.errors.length;
  const locked=!!a.busy;
  if(a.walk)return <section className="sa-tour" aria-label="공간 둘러보기">
    <Tour model={model} walk={a.walk} onClose={a.closeWalk}/>
  </section>;
  return <section className={"sa-stage"+(links?" sa-linked":"")} aria-label="공간 미리보기">
    {canStyle && a.styling && (custom ?
      <DetailEditor agent={a} model={model} onPreview={setSample} ceiling={ceiling} onCeiling={setCeiling}/> :
      <InteriorPicker agent={a} model={model} onPreview={setSample}/>)}
    {links && !whole && <LevelTools agent={a}/>}
    {!!assembled?.errors.length && <button className="sa-level-warning" onClick={()=>a.setLinking(true)}>{assembled.errors[0]} 연결 설정 열기</button>}
    <div className="sa-viewtools">
      {whole && <button className="sa-back-edit" disabled={locked} onClick={()=>a.selectFloor(a.index,a.outside)}>편집으로</button>}
      {!whole && <button title="실행 취소" aria-label="실행 취소" disabled={locked||!a.canUndo} onClick={()=>a.send("실행 취소")}><Undo2 size={17}/></button>}
      {!whole && <div role="group" aria-label="보기 방식">
        <button aria-pressed={view==="render"} onClick={()=>a.setView("render")}><Box size={16}/>3D</button>
        <button aria-pressed={view==="top"} onClick={()=>a.setView("top")}><Scan size={16}/>평면</button>
      </div>}
      {canStyle && <button className="sa-style-trigger" disabled={locked} aria-haspopup="dialog"
        onClick={openStyle}><LampCeiling size={16}/>인테리어</button>}
      {canStyle && <button className="sa-design-review" disabled={locked} aria-haspopup="dialog" onClick={()=>a.setDesignPanel("compare")}>시안 비교</button>}
      {final && <button className="sa-design-sheet" disabled={locked || !!final.pendingLinks} aria-haspopup="dialog"
        title={final.pendingLinks?"누락된 층을 복구해 주세요":final.title+" · 최종 디자인 사양서"} onClick={()=>a.setDesignPanel("handoff")}>최종 사양서</button>}
      {a.project && <button disabled={locked} aria-haspopup="dialog" onClick={()=>a.setDesignPanel("editions")}>발행 기록</button>}
      <button disabled={locked} onClick={()=>a.send("배치 비교")}><PanelsTopLeft size={16}/>{links?"1층 배치 비교":"배치 비교"}</button>
      {!whole && !a.outside && <button disabled={locked} onClick={()=>a.setReviewing(true)}>사진·실측 보정</button>}
      <button disabled={locked || a.choices.length>=choiceLimit} onClick={a.duplicate} title="현재 배치 복제"><Copy size={16}/>복제</button>
      <button className={links?"sa-connected-walk":undefined} disabled={locked} onClick={()=>a.send("둘러보기")}><Footprints size={16}/>둘러보기</button>
      {sync && <button disabled={locked} aria-haspopup="dialog" onClick={()=>{setManagePaths(true);a.setCinema("walk");}}>경로 관리</button>}
      <button className="sa-link-floors" title="층·야외 연결 설정" disabled={locked} onClick={()=>a.setLinking(true)}><Layers size={16}/>{links?links.levels.length+1+"개 층"+(links.yard||links.levels.some(u=>u.yard)?" · 야외":""):"층·야외 연결"}</button>
      <button className="sa-film" disabled={locked} onClick={()=>a.setCinema("film")}><Clapperboard size={16}/>{links?"층별 영상 투어":"40초 투어"}</button>
    </div>
    {whole ? <div className="sa-canvas"><Building building={assembled.building} onSelect={i=>a.selectFloor(i)}/></div> : <>
    <div className="sa-canvas" aria-label="가구를 선택하고 옮길 수 있는 3D 공간">
      <Scene key={a.index} floor={level?.floor??model.floor} glbUrl={model.glb_url} doc={preview?.doc??level?.doc??model.doc} report={preview?.report??model.report}
        connectedLevel={assembled && level?{building:assembled.building,index:a.index}:undefined}
        checkedRoute={a.index?undefined:a.active?.assessment?.route}
        selectedId={custom ? custom==="furniture" ? chosenPiece?.id??null : null : a.selected}
        showCeiling={custom==="finishes" && ceiling}
        onInspect={custom && !locked ? id=>{
          if(furniture.some(o=>o.id===id)){
            a.setStyling({...a.styling,tab:"furniture",itemId:id});setCeiling(false);
          }
        } : undefined}
        selectedZoneId={null} placing={null} drawingZone={false} view={view}
        autoDecor showLabels={false} showNarrow={view==="top"} placeStructure={!!observed}
        unseen={hatch ? observed?.unseen : undefined} locked={locked || !!custom}
        onSelect={custom?()=>{}:a.setSelected} onMove={a.move} onPlace={()=>{}} onDrawZone={()=>{}}/>
    </div>
    <div className="sa-meta">
      {a.active?.designFinal && <strong>최종안</strong>}
      <strong>{basis(model)}</strong><span>{dimensions(model)}</span>
      <span>{seats(level?{...model,doc:level.doc}:model)}석</span>
      {!a.index && a.choices.length>1 && <button className="sa-layout-link" disabled={locked} onClick={a.rehearse}>
        {a.dirty?"저장 후 리허설":"리허설 비교"} ↗</button>}
      {!a.index && a.active?.layout_id && !a.active.modified && <a className="sa-layout-link" href={"/layouts/"+a.active.layout_id+"?view=render"}>배치 편집 ↗</a>}
      {observed && observed.visible_percent<100 && !!observed.unseen.length && <label>
        <input type="checkbox" checked={hatch} onChange={e=>setShow(e.target.checked)}/>
        사진 미확인 {+(100-observed.visible_percent).toFixed(1)}%
      </label>}
    </div>
    </>}
    {a.choices.length>1 && <div className="sa-compare" ref={strip} role="group" aria-label="배치안 선택">
      {a.choices.map(({draft,title,model:option,assessment},i)=>{
        const active=draft.id===a.selectedChoice;
        const access=option.report.seat_access;
        return <button key={draft.id} disabled={locked} aria-pressed={active} onClick={()=>a.selectChoice(a.choices[i])}>
          <Plan model={option} assessment={assessment}/><span><b title={title}>{i+1}. {a.choices[i].designFinal?"최종 · ":""}{title}</b>{active && <Check size={14}/>}</span>
          {assessment ? <small className={assessment.problems.length || assessment.unverified.length?"sa-warning":undefined}
            title={verdict(assessment)}>접근 {assessment.accessible}석 · {width(assessment)}</small> :
          <small className={access?.blocked?"sa-warning":undefined}>{seats(option)}석{access && seats(option)>0
            ? access.blocked ? " · 접근 곤란 "+access.blocked+"석" : " · 접근 가능 "+access.reachable+"석"
            : " · 가구 "+(option.doc.objects?.length??0)+"개"}</small>}
        </button>;
      })}
    </div>}
  </section>;
}
