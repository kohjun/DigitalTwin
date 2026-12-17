"use client";

import { SITE_NAME } from "@/lib/brand";
import {api,type JoinusState} from "@/lib/api";
import SeatArrayPanel, {type Arrangement} from "@/components/SeatArrayPanel";
import {distributeSeats,repeatSeats} from "@/lib/seatArray";
import LiveReview from "./LiveReview";
import { passages } from "./passage";
import { seatsOf } from "./session";
import EventMode from "./EventMode";
import { initial, pack, unpack, type Conditions } from "./session";
import { Users, Share2, Copy, MousePointer2, BoxSelect, X } from "lucide-react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useEffect, useMemo, useState } from "react";
import { Footprints, ArrowLeft, Box, Camera, Compass, Check, ChevronDown, DraftingCompass, Grid2X2, Redo2, RotateCcw, RotateCw, Undo2 } from "lucide-react";
import { createWorld, isInside, type CollisionDoc } from "@/components/walkthrough/collision";
import { changes, findSpace, modelAt, validateLayout, restore, moveSelection, copySelection, type Furniture } from "./studioLayout";
import { defaults, isDefault, readDesign, serialize, type Design, type Look } from "./look";
import Lighting from "./Lighting";
import Finishes from "./Finishes";
import CatalogPicker from "./CatalogPicker";
import { catalog, maxAdditions, type Product } from "./catalog";
import Plan from "./Plan";
import Render, { type WalkLighting } from "./Render";
import s from "./studio.module.css";

const ReplayFurniture=dynamic(()=>import("./StudioModel").then(module=>module.Furniture),{ssr:false});
const Replay=dynamic(()=>import("@/components/PlaybackApp"),{ssr:false});
const Model=dynamic(()=>import("./StudioModel"),{ssr:false,loading:()=> <p>3D 모델을 여는 중…</p>});
const storage="joinus-studio:layout:1";
const tabs=[["plan","도면",Grid2X2],["model","3D",Box],["event","행사",Users],["render","실사 렌더",Camera],["walk","걷기",Footprints],["tour","360°",Compass]] as const;

function Field({label,value,unit,step,apply}:{label:string;value:number;unit:string;step:number;apply:(v:number)=>void}) {
  const [text,setText]=useState(String(value));
  useEffect(()=>setText(String(value)),[value]);
  return <label className={s.field}>{label}<span>
    <input type="number" aria-label={label} step={step} value={text}
      onChange={e=>setText(e.target.value)} onKeyDown={e=>{
        if(e.key==="Enter") e.currentTarget.blur();
        if(e.key==="Escape") {setText(String(value));e.currentTarget.value=String(value);e.currentTarget.blur();}
      }} onBlur={e=>{
        const n=e.currentTarget.valueAsNumber;
        setText(String(value));
        if (Number.isFinite(n) && n!==value) apply(n);
      }}/>{unit}</span></label>;
}

export default function Studio({original,floor,thumbnails,walkMaps}:WalkLighting & {thumbnails:Record<string,string>;original:Furniture[];floor:CollisionDoc}) {
  const [mode,setMode]=useState<typeof tabs[number][0]>("plan");
  const [library,fromLibrary]=useState(false);
  function show(next:typeof tabs[number][0]) {
    arranging(null);setMode(next);
    if(next!=="plan") {setMulti(false);setSelection(ids=>ids.slice(0,1));}
    const url=new URL(location.href);
    if(next==="plan")url.searchParams.delete("view");
    else url.searchParams.set("view",next==="tour"?"360":next);
    window.history.replaceState(null,"",url);
  }
  useEffect(()=>{
    const view=new URLSearchParams(location.search).get("view");
    fromLibrary(new URLSearchParams(location.search).get("from")==="spaces");
    const tab=tabs.find(([id])=>id===(view==="360"?"tour":view));
    if(tab)setMode(tab[0]);
  },[]);
  const [selection,setSelection]=useState<string[]>([]);
  const [arrange,arranging]=useState<Arrangement|null>(null);
  const [multi,setMulti]=useState(false);
  function select(value:string) {arranging(null);setSelection(value?[value]:[]); tell("");}
  function choose(ids:string[]) {arranging(null);setSelection(ids);tell("");}
  type Frame=Design & {selection?:string[]};
  const [together,group]=useState(true);
  const [snap,setSnap]=useState(true);
  const [tool,setTool]=useState<"layout"|"materials"|"lights">("layout");
  const [highWalls,setHigh]=useState(true);
  const [history,setHistory]=useState<{past:Frame[];now:Frame;future:Frame[]}>({past:[],now:{items:original,look:defaults},future:[]});
  const [lightingPreview,previewLight]=useState<Look>();
  const look=history.now.look;
  const [temp,preview]=useState<Furniture[]>();
  const [ready,setReady]=useState(false);
  const [notice,tell]=useState("");
  const [event,change]=useState<Conditions>(initial);
  const [incoming,load]=useState<ReturnType<typeof unpack>>();
  const [fileError,fail]=useState("");
  const [sharing,share]=useState(false);
  const [server,setServer]=useState<JoinusState>();
  const [remote,setRemote]=useState("");
  const [eventValid,setEventValid]=useState(true);
  const [saving,setSaving]=useState(false);
  const [problem,setProblem]=useState("");
  const [opening,setOpening]=useState(true);
  const [loadError,setLoadError]=useState("");
  const [replay,setReplay]=useState("");
  const [saved,setSaved]=useState(false);
  const items=temp??history.now.items;
  const labels=useMemo(()=>{
    const totals=new Map<string,number>();
    const counts=new Map<string,number>();
    const label=(p:Furniture)=>p.sourceId?p.name+" 복제본":p.name;
    for(const p of items) totals.set(label(p),(totals.get(label(p))??0)+1);
    return items.map(p=>{
      const name=label(p);
      const n=(counts.get(name)??0)+1;
      counts.set(name,n);
      return totals.get(name)===1?name:name+" "+n;
    });
  },[items]);
  const selected=items.find(i=>i.id===selection[0]);
  const many=selection.length>1;
  const id=selected?.id??"";
  const world=useMemo(()=>createWorld(floor),[floor]);
  const delta=changes(history.now.items,original);
  const data=serialize(history.now,original);
  const snapshot=JSON.stringify([data,event.guests,event.interval,event.seats,event.desks??2,event.bar??2]);
  const dirty=remote!==snapshot;
  async function persist(run:boolean){
    if(saving || opening || loadError || !eventValid || warning)return;
    setSaving(true);setProblem("");
    try{
      const saved=await api.saveJoinus({layout_id:server?.layout_id??null,revision:server?.revision??0,
        design:JSON.parse(data),event:{...event,desks:event.desks??2,bar:event.bar??2}});
      setRemote(snapshot);setServer(saved);
      const url=new URL(location.href);
      url.searchParams.set("project",saved.layout_id!);url.searchParams.set("from","spaces");
      window.history.replaceState(null,"",url);fromLibrary(true);
      if(run){
        const job=await api.runJoinus(saved.layout_id!,saved.revision);
        setServer({...saved,batch_id:job.id});
      }
    }catch(e){setProblem(e instanceof Error?e.message:"서버 연결을 확인하세요.");}
    finally{setSaving(false);}
  }
  const activeGroup=!many && !multi && together && !!selected?.set && !selected.id.startsWith("prop_chair");
  const moving=new Set(activeGroup ? items.filter(p=>p.set===selected?.set).map(p=>p.id) : selection);
  // A proposal is a visual overlay. Nothing reaches storage or history until Apply.
  const proposal=useMemo(()=>{
    if(!arrange || !selected || mode!=="plan")return;
    try{
      const repeat=typeof arrange!=="string";
      const base=history.now.items;
      const chosen=base.filter(p=>selection.includes(p.id));
      const shapes=repeat ? repeatSeats(selected,arrange) : distributeSeats(chosen,arrange);
      if(repeat && shapes.length+base.filter(p=>p.id.startsWith("new_")).length>maxAdditions)
        throw Error("추가 가구는 최대 60개입니다. 행이나 열을 줄여 주세요.");
      const ghosts=shapes.map((pose,i)=>repeat?{...selected,...pose,sourceId:selected.catalogId?undefined:selected.sourceId??selected.id,set:undefined}:{...chosen[i],...pose});
      const next=repeat?[...base,...ghosts]:base.map(p=>ghosts.find(g=>g.id===p.id)??p);
      const {invalid,warning}=validateLayout(next,original,world);
      const outside=ghosts.some(p=>p.x<.21||p.x>25.204||p.y<.187||p.y>22.399);
      return {ghosts,invalid,next,error:warning||(outside?"도면 범위를 벗어납니다.":"")};
    }catch(e){return {error:e instanceof Error?e.message:"배치 조건을 확인하세요."};}
  },[arrange,selected,mode,history.now,selection,original,world]);
  const [focusRoute,focus]=useState<string>();
  const reviewed=proposal?.next && !proposal.error ? proposal.next : history.now.items;
  const widths=useMemo(()=>passages(floor,reviewed),[floor,reviewed]);
  const bottleneck=tool==="layout" ? widths.find(p=>p.label===focusRoute) : undefined;
  function applyArrangement(){
    if(!arrange || !proposal?.ghosts || proposal.error || !selected)return false;
    if(typeof arrange==="string"){
      commit(items.map(p=>proposal.ghosts.find(g=>g.id===p.id)??p));
    }else{
      const copies=proposal.ghosts.map(p=>({...p,id:"new_"+crypto.randomUUID()}));
      const furniture={...look.furniture};
      const finish=furniture[selected.id];
      if(finish)for(const p of copies)furniture[p.id]=finish;
      commit([...items,...copies],{...look,furniture});
      choose([selected.id,...copies.map(p=>p.id)]);
    }
    return true;
  }
  const offPlan=selected && !isInside(world,selected);
  const {invalid,warning}=validateLayout(items,original,world);
  useEffect(()=>{
    const id=new URLSearchParams(location.search).get("project");
    if(id){
      let live=true;
      api.joinusProject(id).then(next=>{
        if(!live)return;
        const design=readDesign(original,next.design),c=next.event;
        setServer(next);change(c);
        setHistory({past:[],now:design,future:[]});
        setRemote(JSON.stringify([serialize(design,original),c.guests,c.interval,c.seats,c.desks,c.bar]));
        setReady(true);setOpening(false);
      }).catch(e=>{if(live){setLoadError(e.message);setOpening(false);}});
      return ()=>{live=false;};
    }
    setOpening(false);
    try {
      const value=localStorage.getItem(storage);
      if(value) {
        const raw=JSON.parse(value);
        const project=raw?.format?unpack(value,original):{design:readDesign(original,raw),event:initial};
        change(project.event);
        setHistory({past:[],now:project.design,future:[]});
      }
      setReady(true);
    } catch {tell("저장한 배치를 읽지 못했어요. 원본을 열었습니다.");}
  },[original]);
  useEffect(()=>{
    if(!ready || server) return;
    try {localStorage.setItem(storage,pack(history.now,original,event));setSaved(true);} catch {setSaved(false);}
  },[ready,data,event,original,server]);
  useEffect(()=>{
    if(!server || !dirty)return;
    const warn=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue=true;};
    window.addEventListener("beforeunload",warn);
    return ()=>window.removeEventListener("beforeunload",warn);
  },[server,dirty]);

  function commit(next:Furniture[],style:Look=look) {
    const diff=changes(next,original);
    try {restore(original,diff);} catch {tell("가구 중심이 도면 범위를 벗어나 이동을 취소했어요.");return;}
    const design={items:next,look:style};
    if(serialize(design,original)===data) return;
    tell("");setReady(true);
    setHistory({past:[...history.past.slice(-49),{...history.now,selection}],now:design,future:[]});
    setSelection(ids=>ids.filter(key=>next.some(i=>i.id===key)));
  }
  function applyLook(style:Look) {
    previewLight(undefined);
    commit(history.now.items,style);
  }
  function withoutFinish() {
    const furniture={...look.furniture};
    delete furniture[id];
    return {...look,furniture};
  }
  function pick(product:Product,replace:boolean) {
    if (replace && selected) {
      const next=modelAt(product,selected,original.find(p=>p.id===id));
      commit(items.map(p=>p.id===id?next:p),withoutFinish());
      return;
    }
    if(items.filter(p=>p.id.startsWith("new_")).length>=maxAdditions) {
      tell("추가 가구는 최대 "+maxAdditions+"개입니다. 다른 가구를 삭제해 주세요.");return;
    }
    const added=findSpace(product,"new_"+crypto.randomUUID(),items,world,selected);
    if(!added){tell("빈자리가 부족해요. 다른 가구를 옮기거나 삭제해 주세요.");return;}
    commit([...items,added]);
    select(added.id);
  }
  function remove() {
    if(!selected) return;
    const furniture={...look.furniture};
    for(const key of selection) delete furniture[key];
    commit(items.filter(p=>!selection.includes(p.id)),{...look,furniture});
    select("");
    tell((many?selection.length+"개 가구":selected.name)+" 삭제됨 · 실행 취소로 복원할 수 있어요.");
  }
  function step(back:boolean) {
    if(temp || arrange)return;
    const {past,now,future}=history;
    const target=back?past.at(-1):future[0];
    if(!target)return;
    previewLight(undefined);
    const frame={...now,selection};
    setSelection(mode==="plan"?target.selection??[]:target.selection?.slice(0,1)??[]);
    setHistory(back?{past:past.slice(0,-1),now:target,future:[frame,...future]}:
      {past:[...past,frame],now:target,future:future.slice(1)});
    tell("");
  }
  function edit(change:Partial<Pick<Furniture,"x"|"y"|"angle">>) {
    if(!selected)return;
    commit(moveSelection(history.now.items,moving,(change.x??selected.x)-selected.x,
      (change.y??selected.y)-selected.y,(change.angle??selected.angle)-selected.angle,activeGroup?selected:undefined));
  }
  function duplicate() {
    if(!selected || temp)return;
    if(items.filter(p=>p.id.startsWith("new_")).length+moving.size>maxAdditions) {
      tell("추가 가구는 최대 "+maxAdditions+"개입니다. 선택 수를 줄여 주세요.");return;
    }
    const copies=copySelection(items,moving,world,original);
    if(!copies){tell("같은 간격으로 복제할 빈자리가 부족해요. 선택 수를 줄여 주세요.");return;}
    const furniture={...look.furniture};
    const sources=items.filter(p=>moving.has(p.id));
    copies.forEach((copy,i)=>{const finish=furniture[sources[i].id];if(finish)furniture[copy.id]=finish;});
    commit([...items,...copies],{...look,furniture});
    choose(mode==="plan"?copies.map(p=>p.id):[copies[0].id]);
  }
  useEffect(()=>{
    function keydown(e:KeyboardEvent) {
      if(sharing || replay || opening || loadError || e.defaultPrevented || e.isComposing || e.altKey ||
        document.querySelector("dialog[open]") || (e.target instanceof Element &&
        e.target.closest("input,textarea,select,[contenteditable=true]")))return;
      if(mode!=="plan" && mode!=="model")return;
      const key=e.key.toLowerCase();
      if(arrange && key==="escape"){select("");return;}
      if(temp || arrange)return;
      if(e.ctrlKey || e.metaKey) {
        if(key==="z"||key==="y"){e.preventDefault();step(key==="z"&&!e.shiftKey);}
        else if(key==="d" && selected && tool==="layout"){e.preventDefault();if(!e.repeat)duplicate();}
        return;
      }
      if(tool!=="layout")return;
      if(key==="escape"){select("");setMulti(false);return;}
      if(!selected)return;
      if(key==="delete" || key==="backspace"){e.preventDefault();if(!e.repeat)remove();}
      if(key==="r"){e.preventDefault();if(!e.repeat)edit({angle:selected.angle+(e.shiftKey?90:-90)});}
      if(key.startsWith("arrow") && !(e.target instanceof Element && e.target.closest('[role="toolbar"]'))){
        e.preventDefault();
        const step=e.shiftKey ? .1 : .01;
        edit({x:selected.x+step*(Number(key==="arrowright")-Number(key==="arrowleft")),
          y:selected.y+step*(Number(key==="arrowup")-Number(key==="arrowdown"))});
      }
    }
    window.addEventListener("keydown",keydown);
    return ()=>window.removeEventListener("keydown",keydown);
  });

  if(opening)return <main role="status">조인어스 프로젝트를 여는 중…</main>;
  if(loadError)return <main className={s.shell}><p role="alert">{loadError}</p><button onClick={()=>location.reload()}>다시 열기</button><Link href="/spaces">프로젝트 목록</Link></main>;
  return <><main className={s.shell}>
    <header className={s.header}>
      <div className={s.title}><Link href={library?"/spaces":"/#cases"} onClick={e=>{if(server && dirty && !window.confirm("서버에 저장하지 않은 변경을 두고 이동할까요?"))e.preventDefault();}} aria-label={library?"내 프로젝트로":"홈으로"}><ArrowLeft/></Link>
        <div><small>{library?"내 프로젝트":SITE_NAME}　/　{server?"서버 r"+server.revision:"이 기기"}</small><h1>조인어스 파티룸</h1></div>
      </div>
      <div className={s.group} role="toolbar" aria-label="보기 방식" {...{focusgroup:"toolbar wrap"}}
        ref={bar=>{
          if(!bar || "focusGroup" in HTMLElement.prototype || bar.querySelector("[tabindex]")) return;
          const buttons=bar.querySelectorAll("button");
          buttons.forEach((b,i)=>b.tabIndex=i===0?0:-1);
        }}
        onFocus={e=>{
          if(!("focusGroup" in HTMLElement.prototype))
            e.currentTarget.querySelectorAll("button").forEach(b=>b.tabIndex=b===document.activeElement?0:-1);
        }}
        onKeyDown={e=>{
          if("focusGroup" in HTMLElement.prototype || !["ArrowRight","ArrowLeft","Home","End"].includes(e.key))return;
          const buttons=Array.from(e.currentTarget.querySelectorAll("button"));
          const dir=getComputedStyle(e.currentTarget).direction==="rtl"?-1:1;
          const next=buttons.indexOf(e.target as HTMLButtonElement)+(e.key==="ArrowRight"?dir:-dir);
          e.preventDefault();
          buttons[e.key==="Home"?0:e.key==="End"?buttons.length-1:(next+buttons.length)%buttons.length].focus();
        }}>{tabs.map(([key,title,Icon])=>
        <button type="button" key={key} aria-pressed={mode===key} onClick={()=>{if(key==="plan")setTool("layout");show(key);}}><Icon/>{title}</button>)}</div>
      <div className={s.history}>
        <button aria-label="프로젝트 공유" onClick={()=>{share(!sharing);load(undefined);fail("");}} aria-expanded={sharing}><Share2/></button>
        <button className={s.saveServer} disabled={saving||!eventValid||!!warning||(!dirty && !!server)} onClick={()=>persist(false)}>{saving?"저장 중":server?(dirty?"저장":"r"+server.revision+" 저장됨"):"서버 저장"}</button>
        <button aria-label="실행 취소" disabled={!!arrange||!history.past.length} onClick={()=>step(true)}><Undo2/></button>
        <button aria-label="다시 실행" disabled={!!arrange||!history.future.length} onClick={()=>step(false)}><Redo2/></button>
      </div>
    </header>
    {problem && mode!=="event" && <p className={s.warning} role="alert">{problem}</p>}
    {!server && !saved && ready && <p role="alert">기기 저장을 확인하세요. 파일로 내보낼 수 있습니다.</p>}
    {sharing && <section className={s.sharing} aria-label="프로젝트 공유와 불러오기">
      <strong>프로젝트 공유</strong><span>가구·마감·조명·행사 조건을 담은 파일입니다. 같은 조인어스 모델이 필요합니다.</span>
      <button className={s.primary} onClick={()=>{
        const link=document.createElement("a");
        link.download=`조인어스.${SITE_NAME}.json`;
        link.href=URL.createObjectURL(new Blob([pack(history.now,original,event)],{type:"application/json"}));
        link.click();setTimeout(()=>URL.revokeObjectURL(link.href),30000);
      }}>파일 저장</button>
      <label>파일 열기 <input type="file" accept=".json" onChange={async e=>{
        const f=e.target.files?.[0];e.target.value="";load(undefined);fail("");
        if(!f)return;
        try {if(f.size>200000)throw Error();load(unpack(await f.text(),original));}
        catch{fail("조인어스 프로젝트 파일을 읽지 못했습니다. 기존 배치를 유지합니다.");}
      }}/></label>
      {incoming && <button className={s.outline} onClick={()=>{
        commit(incoming.design.items,incoming.design.look);change(incoming.event);load(undefined);share(false);show("plan");
      }}>현재 작업을 불러온 파일로 교체 · {incoming.event.guests}명</button>}
      {fileError && <span role="alert">{fileError}</span>}
      <button onClick={()=>share(false)}>닫기</button>
    </section>}
    <div className={s.body} data-workspace={mode}>
      {mode==="event" && <EventMode onValidity={setEventValid} key={data} items={history.now.items} floor={floor} look={look} event={event} change={change}
        connection={{project:server,dirty,busy:saving,error:problem,save:persist,replay:setReplay}}
        warning={warning} edit={()=>show("plan")} apply={commit}/>}
      {mode!=="event" && mode!=="render" && mode!=="tour" && mode!=="walk" && <>
        <div className={s.stage}>
          {mode==="plan" ? <Plan bottleneck={bottleneck} proposal={proposal?.ghosts} conflicts={proposal?.invalid} items={items} selected={selected} floor={floor} snap={snap} together={together}
            select={select} selection={selection} multi={multi} choose={choose} moving={moving} commit={commit} preview={preview} invalid={invalid}/> :
            <><Model edit={tool==="layout" && selected ? {
              base:history.now.items,ids:moving,preview,snap,warning,commit:next=>{
                const problem=validateLayout(next,original,world).warning;
                if(problem){tell(problem+" 변경을 취소했습니다.");return;}
                commit(next);
              }}:undefined} look={lightingPreview??look} highWalls={tool!=="layout" && highWalls} items={items} selected={id} onSelect={value=>{select(value);tell("");}}/><span className={s.legend}>{selected && tool==="layout"?"이동은 끌기 · 회전은 좌우로 끌기":"빈 곳을 끌어 시점 회전 · 가구를 눌러 선택"}</span></>}
          {mode==="plan" && <div className={s.dock} inert={!!arrange} role="group" aria-label="도면 편집">
            <button aria-label="개별 선택" title="개별 선택" aria-pressed={!multi} onClick={()=>{setMulti(false);setSelection(ids=>ids.slice(0,1));}}><MousePointer2/><span>선택</span></button>
            <button aria-label="다중 선택" title="여러 가구 선택 · Shift + 클릭" aria-pressed={multi} onClick={()=>setMulti(!multi)}><BoxSelect/><span>다중 선택</span></button>
            {selected && <>
            <strong aria-live="polite">{moving.size}개 선택</strong>
            <button disabled={!selected} aria-label="오른쪽으로 90도 회전" title="오른쪽 90° · R" onClick={()=>selected && edit({angle:selected.angle-90})}><RotateCw/><span>회전</span></button>
            <button disabled={!selected} aria-label="복제" title="복제 · Ctrl+D" onClick={duplicate}><Copy/><span>복제</span></button>
            <button disabled={!selected} aria-label="선택 해제" title="선택 해제 · Esc" onClick={()=>select("")}><X/></button>
            </>}
          </div>}
        </div>
        <aside className={s.panel}>
          <div role="group" aria-label="편집 도구" className={s.group+" "+s.editTabs}>
            {([["layout","가구 배치"],["materials","재질"],["lights","조명"]] as const).map(([key,label])=>
              <button key={key} aria-pressed={tool===key} onClick={()=>{
                setTool(key);tell("");if(key!=="layout")show("model");
              }}>{label}</button>)}
          </div>
          {tool==="layout" && <>
          <LiveReview paths={widths} event={event} seats={seatsOf(reviewed,world)} focus={focusRoute} preview={reviewed!==history.now.items}
            onFocus={label=>{
              focus(label);
              if(label && mode!=="plan")show("plan");
              if(label && window.matchMedia("(max-width:760px)").matches)window.scrollTo(0,0);
            }} openEvent={()=>{show("event");window.scrollTo(0,0);}}/>
          <div className={s.panelTop}><strong>{many?"여러 가구 편집":selected?"선택 속성":"가구 라이브러리"}</strong><span>{items.length}개 · {delta.length? "배치 변경 "+delta.length+"건":isDefault(look)?"기본 배치":"마감·조명 편집됨"}</span></div>
          {!selected && <div className={s.shelf}>
            {catalog.filter(p=>["cafe_chair_wood","hotel_upholstered_chair","cafe_party_table","hotel_linen_round","lounge_sofa_linen","terrace_planter"].includes(p.id)).map(p=>
              <button key={p.id} onClick={()=>pick(p,false)} aria-label={p.label+" 추가"}>
                {thumbnails[p.id] && <img src={thumbnails[p.id]} alt=""/>}
                <span>{p.label}</span><small>{p.targetSizeM.slice(0,2).join(" × ")} m</small>
              </button>)}
          </div>}
          <CatalogPicker many={many} selected={selected} thumbnails={thumbnails} pick={pick} remove={remove}/></>}
          {mode==="plan" && tool==="layout" && selected && <SeatArrayPanel onOpenChange={()=>focus(undefined)} key={selection.join(",")} count={selection.length} onPreview={arranging} error={proposal?.error??""} onApply={applyArrangement} busy={saving||!!temp}/>}
          {tool!=="lights" && items.length>0 && <label className={s.choice}><span>{many?"기준 가구 · "+selection.length+"개 선택":selected?"선택한 가구":"도면에서 찾기"}</span>
            <select value={id} aria-label="선택한 가구" onChange={e=>{select(e.target.value);tell("");}}>
              <option value="">목록에서 가구 선택</option>{items.map((p,i)=><option key={p.id} value={p.id}>{labels[i]}</option>)}
            </select><ChevronDown/></label>}
          {tool==="lights" && <Lighting look={lightingPreview??look} preview={previewLight} commit={applyLook}/>}
          {tool==="materials" && <Finishes look={look} change={applyLook} id={id} highWalls={highWalls} setHigh={setHigh}/>}
          {tool==="layout" && (selected ? <>
          <div className={s.dim}><DraftingCompass/>{selected.width.toFixed(2)} × {selected.depth.toFixed(2)} m<span>가로 × 깊이</span></div>
          <div className={s.fields} key={id+selected.catalogId}>
            <Field label="X 위치" value={selected.x} unit="m" step={.1} apply={x=>edit({x})}/>
            <Field label="Y 위치" value={selected.y} unit="m" step={.1} apply={y=>edit({y})}/>
            <Field label="회전" value={selected.angle} unit="°" step={15} apply={angle=>edit({angle})}/>
          </div>
          <div className={s.turns}>{[-15,15,90].map(d=><button key={d} onClick={()=>edit({angle:selected.angle+d})}>
            {d<0?<RotateCw/>:<RotateCcw/>}{d>0?"+":""}{d}°</button>)}</div>
          <div className={s.options}>
            {!many && !multi && selected.set && !selected.id.startsWith("prop_chair") && <label><input type="checkbox" checked={together} onChange={e=>group(e.target.checked)}/>의자 {items.filter(i=>i.set===selected.set).length-1}개 함께 이동</label>}
            {<label><input type="checkbox" checked={snap} onChange={e=>setSnap(e.target.checked)}/>10 cm 간격으로 이동</label>}
          </div>
          </> : null)}
          {tool==="layout" && mode==="plan" && <details className={s.shortcuts}><summary>조작 방법과 단축키</summary>
            <dl>{[["여러 개 선택","Shift + 클릭"],["영역 선택","다중 선택 후 빈 곳 드래그"],["자석 정렬 잠시 끄기","Alt + 드래그"],["간격 표시","가장 가까운 가구 외곽까지"],["격자 크기","한 칸 1 m"],["이동 1 cm / 10 cm","방향키 / Shift + 방향키"],["회전 손잡이 15° / 1°","드래그 / Shift + 드래그"],["오른쪽 / 왼쪽 90°","R / Shift + R"],["복제","Ctrl / ⌘ + D"],["실행 취소","Ctrl / ⌘ + Z"],["다시 실행","Ctrl / ⌘ + Shift + Z"],["선택 해제 · 이동 취소","Esc"]].map(([name,key])=><div key={name}><dt>{name}</dt><dd>{key}</dd></div>)}</dl>
          </details>}
          {(warning || notice || offPlan) && <p role="status" className={warning||(notice && !notice.includes("삭제됨"))||offPlan?s.warning:s.info}>{warning||notice||"원본 가구 중심이 보행 영역 밖에 있습니다."}</p>}
          {(tool!=="layout" || data!=="[]") && <div className={s.actions}>
            {tool==="layout" ? <button className={s.outline} disabled={data==="[]"} onClick={()=>commit(original,defaults)}>전체 초기화</button> :
            <button className={s.outline} disabled={tool==="materials" ? isDefault({...defaults,floor:look.floor,wall:look.wall,furniture:look.furniture}) :
              isDefault({...look,floor:"original",wall:"original",furniture:{}})}
              onClick={()=>applyLook(tool==="materials"?{...look,floor:"original",wall:"original",furniture:{}}:
                {...defaults,floor:look.floor,wall:look.wall,furniture:look.furniture})}>{tool==="materials"?"재질":"조명"} 초기화</button>}
            </div>}
        </aside>
      </>}
      <Render walkMaps={walkMaps} changeMode={show} floor={floor} design={history.now} walking={mode==="walk"} data={data} visible={mode==="render" || mode==="tour" || mode==="walk"} tour={mode==="tour" || mode==="walk"} blocked={!!warning}/>
    </div>
  </main>
    {replay && <dialog className={s.replay} aria-label="조인어스 군중 재생" ref={node=>{if(node && !node.open)node.showModal();}} onClose={()=>setReplay("")}><Replay joinusFurniture={<ReplayFurniture url="/walkthrough/joinus/room_props.glb" items={history.now.items.filter(p=>p.id!=="prop_chair_56" || isInside(world,p))} selected="" onSelect={()=>{}} finishes={look.furniture}/>} title="조인어스 파티룸" runUrl={"/api/v1/simulation-runs/"+replay+"/playback"} onClose={()=>setReplay("")}/></dialog>}
  </>;
}
