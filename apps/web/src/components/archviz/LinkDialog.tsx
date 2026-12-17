"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Footprints, Images, Layers, Plus, RefreshCw, Ruler, Trees, X } from "lucide-react";
import { api, type PlacePreview, type Point } from "@/lib/api";
import { draftOf } from "../assistant/conversation";
import { assemble, exits, minimumRise, upperLevel } from "./connect-levels";
import { suggestStair } from "./connected-walk";
import type { Connection, Flight, FlightKind, Level, Links, Placement, Upper, Yard } from "./connected-types";
import { minimumRun } from "./flight-geometry";
import LinkPlan from "./LinkPlan";
import { bounds } from "./project-path";
import { columnAlignment } from "./level-scale";
import "./link-dialog.css";

type Props={base:PlacePreview; links?:Links; close:()=>void; apply:(links?:Links,edit?:boolean,level?:number,outside?:boolean)=>void; initialLevel?:number};
type Target=Pick<Upper,"name"|"floor"|"doc"|"rise"|"kind">;
const axes:Point[]=[[0,1],[1,0],[0,-1],[-1,0]];
const routes:Record<FlightKind,string>={
  straight:"직선 계단",turn:"ㄱ자 계단",switchback:"ㄷ자 계단",spiral:"나선형 계단",lift:"엘리베이터",ramp:"경사로",
};
const yardNames={yard:"마당",parking:"주차장",terrace:"테라스",roof:"옥상"};

function recommendation(building:Connection,index:number,target:Target):Placement|undefined {
  const lower=building.levels[index];
  const kind=target.kind??"straight";
  const solution=suggestStair(lower,upperLevel(target,lower),building.flights.slice(0,index),index,undefined,kind);
  if(!solution)return;
  const {flight:{start,end,width,axis,run},offset}=solution;
  return {bottom:[start[0]-lower.offset[0],start[1]-lower.offset[1]],
    top:[end[0]-offset[0],end[1]-offset[1]],run,axis,width,kind};
}

function measure(level:Pick<Level,"floor">){
  const inside=level.floor.spaces.filter(room=>room.kind!=="outdoor");
  const box=bounds((inside.length?inside:level.floor.spaces).flatMap(room=>room.boundary));
  const center:Point=[box.minX+box.width/2,box.minY+box.depth/2];
  return {center,size:+box.width.toFixed(2)+" × "+ +box.depth.toFixed(2)+"m"};
}

function Metres({label,value,change,min,max}:{label:string; value:number; change:(value:number)=>void;min:number;max:number}){
  return <label>{label} (m)<input type="number" min={min} max={max} step="0.01" inputMode="decimal"
    value={Number.isFinite(value)?value:""} onChange={e=>change(e.currentTarget.valueAsNumber)}/></label>;
}

function YardPanel({plan,flights,yard,change,base,original}:{
  plan:Level;flights:Flight[];yard?:Yard|null;change:(value?:Yard)=>void;base:boolean;original?:Yard|null;
}){
  const doors=exits(plan);
  const kinds:(keyof typeof yardNames)[]=base?["yard","parking","terrace"]:["terrace","roof"];
  function edit(fields:Partial<Yard>){
    change({width:6,depth:4,door:doors[0]?.door.id,kind:kinds[0],...yard,...fields});
  }
  return <>
    <h3>{plan.name} 야외 출입구</h3>
    <p>열린 문 바깥에 지정한 크기의 야외 바닥을 연결합니다. 경계와 조경은 예시로 표시됩니다.</p>
    <div className="lc-outside">
      <div className="lc-plan"><LinkPlan level={plan} existing={flights}/></div>
      <div>{(!!doors.length || !!yard) &&
        <label className="lc-check"><input type="checkbox" checked={!!yard}
          onChange={e=>e.target.checked?edit(original??{}):change()}/>야외 공간 연결</label>}
        {!!original?.items?.length && !yard && <p role="status">야외 연결을 해제하면 이곳에 배치한 가구 {original.items.length}개도 함께 사라집니다.</p>}
        {!doors.length ? <p>연결할 수 있는 열린 외부 출입문이 없습니다. 사진에서 추정한 문은 통행에 사용하지 않습니다.</p>
          : yard && <div className="lc-fields">
            <label className="lc-full">야외 유형<select value={yard.kind??kinds[0]} onChange={e=>edit({kind:e.target.value as Yard["kind"]})}>
              {kinds.map(k=><option key={k} value={k}>{yardNames[k]}</option>)}
            </select></label>
            <label className="lc-full">출입구<select value={yard.door} onChange={e=>edit({door:e.target.value})}>
              {!doors.some(({door})=>door.id===yard.door) && <option disabled value={yard.door}>다른 출입구 선택</option>}
              {doors.map(({door,room},i)=><option key={door.id} value={door.id}>{room.name} · 문 {i+1} ({door.width_m}m)</option>)}
            </select></label>
            <Metres label="폭" value={yard.width} min={1.2} max={40} change={width=>edit({width})}/>
            <Metres label="깊이" value={yard.depth} min={1.2} max={40} change={depth=>edit({depth})}/>
          </div>}
        {original && original!==yard && <button onClick={()=>change(original)}>야외 설정 되돌리기</button>}
      </div>
    </div>
  </>;
}

export default function LinkDialog({base,links,close,apply,initialLevel}:Props){
  const modal=useRef<HTMLDialogElement>(null);
  const pane=useRef<HTMLDivElement>(null);
  const [levels,setLevels]=useState<Upper[]>(links?.levels??[]);
  const [yard,setYard]=useState<Yard|undefined>(links?.yard??undefined);
  // 0 is the base and yard, 1..N are upper floors, N+1 is the upload form.
  const [page,setPage]=useState(levels.length ? Math.min(levels.length,initialLevel??1) : yard?0:1);
  const [panel,setPanel]=useState<"route"|"outside"|"align">("route");
  const [factor,setFactor]=useState("1");
  const [files,setFiles]=useState<{file:File;plan:boolean}[]>([]);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  const [width,setWidth]=useState("");
  const [depth,setDepth]=useState("");
  const {building,errors}=useMemo(()=>assemble(base,{levels,yard}),[base,levels,yard]);
  const index=page-1, current=levels[index], lower=building.levels[index];
  const reference=levels[index-1]??base;
  const lowerStairs=(index===0?base:levels[index-1]?.preview)?.evidence?.stair_candidates;
  const upperStairs=current?.preview?.evidence?.stair_candidates;
  const upper=building.levels[page];
  const kind=current?.kind??"straight";
  const minRun=minimumRun(kind,Number.isFinite(current?.width)?current.width:1);
  const adding=page>levels.length;
  const changed=!!links || levels.length>0 || !!yard;
  const cannotApply=!!errors.length||busy||!changed||!!files.length;
  const canConnect=lower?.floor.spaces.some(room=>room.kind!=="outdoor");
  const yards=levels.filter(item=>item.yard).length+(yard?1:0);
  useEffect(()=>{
    const el=modal.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  useEffect(()=>{pane.current?.scrollTo(0,0);},[page,adding,panel]);
  useEffect(()=>{
    modal.current?.querySelector('nav [aria-pressed="true"]')?.scrollIntoView({block:"nearest",inline:"nearest"});
  },[page,adding]);

  function select(n:number){setMessage("");setPage(n);setPanel("route");setFactor("1");}
  function update(fields:Partial<Upper>){
    setLevels(prev=>prev.map((item,i)=>i===index?{...item,...fields}:item));
    setMessage("");
  }
  function propose(nextKind=kind){
    const next=recommendation(building,index,{...current,kind:nextKind});
    if(next)update(next);
    else {
      if(nextKind!==kind){
        const width=Number.isFinite(current.width)?current.width:1;
        update({kind:nextKind,width,run:Math.max(minimumRun(nextKind,width),current.run||3.6)});
      }
      setMessage("두 층에 공통으로 비어 있는 구간을 찾지 못했습니다. 양쪽 위치와 길이를 조정해 주세요.");
    }
  }
  async function align(turn?:number,scale?:number){
    if(busy || page!==levels.length)return;
    setBusy(true);setMessage("");
    try {
      const result=await api.alignLevel(current.sketch,lower.floor,turn,scale);
      if(!result.turn && result.scale===1){
        setMessage("현재 방향과 크기를 그대로 사용합니다.");return;
      }
      const preview=result.preview,sketch=draftOf(preview).sketch;
      const adjusted={...current,preview,sketch,initialSketch:sketch,floor:preview.floor,doc:preview.doc};
      const placement=recommendation(building,index,adjusted);
      update({...adjusted,...(placement??{bottom:measure(lower).center,top:measure(adjusted).center})});
      setFactor("1");setPanel("route");
      setMessage("반시계 방향 "+result.turn+"° · "+result.scale+"배 적용. "+
        (placement?"다시 추천한 연결 위치를 확인하세요.":"연결 위치를 직접 지정해 주세요."));
    }catch(e){setMessage(e instanceof Error?e.message:"도면을 맞추지 못했습니다.");}
    finally{setBusy(false);}
  }
  async function upload(){
    if(!files.length || busy || errors.length || !canConnect)return;
    setBusy(true);setMessage("");
    try{
      const data=new FormData();
      const name=(page+1)+"층";
      data.set("name",name);
      data.set("category",base.place.category==="outdoor"?"cafe":base.place.category);
      if(width)data.set("width_m",width);
      if(depth)data.set("depth_m",depth);
      for(const {plan,file} of files)data.append(plan?"plans":"files",file);
      const imported=await api.importPlace(data);
      const notes:string[]=[];
      const match=columnAlignment(lower.floor,imported);
      const aligned=await api.alignLevel(draftOf(imported).sketch,lower.floor,match?.turn,match?.scale).catch(e=>{
        notes.push("자동 정렬에 실패해 원래 방향으로 표시합니다. "+(e instanceof Error?e.message:"도면 맞춤에서 다시 시도해 주세요."));
        return undefined;
      });
      const model=aligned?.preview??imported, sketch=draftOf(model).sketch;
      const next={floor:model.floor,doc:model.doc,sketch,initialSketch:sketch,preview:model,name,rise:minimumRise(lower.floor),media:files};
      const suggestion=recommendation(building,index,next);
      const placement:Placement=suggestion??{bottom:measure(lower).center,top:measure(next).center,axis:[0,1],width:1,run:3};
      setLevels([...levels,{...next,...placement}]);
      setFiles([]);setWidth("");setDepth("");
      if(aligned && (aligned.turn || aligned.scale!==1))notes.push("도면을 반시계 방향 "+aligned.turn+"° · "+aligned.scale+"배로 맞췄습니다.");
      if(!suggestion)notes.push("자동 추천이 어려워 두 도면의 중앙을 표시했습니다. 빈 통로를 직접 지정해 주세요.");
      if(imported.evidence?.partial)notes.push("일부 자료만 반영됐습니다. 위층 도면과 연결 위치를 확인해 주세요.");
      setMessage(notes.join(" "));
    }catch(e){setMessage(e instanceof Error ? e.message : "자료를 분석하지 못했습니다. 파일을 확인해 주세요.");}
    finally{setBusy(false);}
  }
  function addFiles(input:HTMLInputElement,plan:boolean){
    const next=[...files,...Array.from(input.files??[],file=>({file,plan}))];
    input.value="";
    if(next.length>12 || next.filter(x=>x.plan).length>2 || next.filter(x=>/\.(mp4|mov|webm)$/i.test(x.file.name)).length>2){
      setMessage("한 층에는 도면 2개, 영상 2개를 포함해 최대 12개까지 첨부할 수 있습니다.");return;
    }
    if(next.some(({file,plan})=>file.size>(plan?12:/\.(mp4|mov|webm)$/i.test(file.name)?32:16)*1024**2)
      || next.reduce((total,x)=>total+x.file.size,0)>80*1024**2){
      setMessage("도면은 각 12MB, 영상은 각 32MB, 사진은 각 16MB, 한 층당 총 80MB까지 첨부하세요.");return;
    }
    setFiles(next);setMessage("");
  }

  return <dialog className="lc" ref={modal} aria-labelledby="lc-title" onCancel={e=>{e.preventDefault();if(!busy)close();}}>
    <header><div><h2 id="lc-title">층·야외 연결</h2><p>{base.place.name} · 1층 {measure(base).size}</p></div>
      <button disabled={busy} onClick={close} aria-label="연결 설정 닫기"><X size={19}/></button></header>
    <nav aria-label="연결할 층">
      <button aria-pressed={page===0} onClick={()=>select(0)} disabled={busy}><Trees size={16}/>1층 · 야외{yard?" ✓":""}</button>
      {levels.map((level,i)=><button key={i} aria-pressed={page===i+1} onClick={()=>select(i+1)} disabled={busy}>
        <Layers size={15}/>{level.name||i+2+"층"}{level.yard && <Trees size={14} aria-label="야외 연결됨"/>}</button>)}
      {levels.length<7 && <button className="lc-more" aria-pressed={adding} disabled={busy||!!errors.length}
        onClick={()=>select(levels.length+1)}><Plus size={16}/>위층 추가</button>}
    </nav>
    <div className="lc-pane" ref={pane} aria-busy={busy}>
      {!!message && <p role="status">{message}</p>}
      {adding && !canConnect ? <p role="status">실내가 없는 야외 공간에는 위층을 연결할 수 없습니다. 실내가 포함된 1층 자료로 시작해 주세요.</p> : adding ? <>
        <h3>{page+1}층 자료 올리기</h3>
        <p>같은 층에서 촬영한 자료를 함께 올리세요. 분석한 도면을 {lower?.name}과 나란히 놓고 계단 위치를 추천합니다.</p>
        <div className="lc-files">
          <label><Ruler size={23}/>도면 선택<small>DXF, PDF, JPG, PNG, WebP</small>
            <input type="file" multiple disabled={busy} accept=".dxf,.pdf,.png,.jpg,.jpeg,.webp" aria-label="위층 도면 선택" onChange={e=>addFiles(e.target,true)}/></label>
          <label><Images size={23}/>사진·영상 선택<small>JPG, PNG, WebP, MP4, MOV, WebM</small>
            <input type="file" multiple disabled={busy} accept=".jpg,.jpeg,.png,.webp,.mp4,.webm,.mov" aria-label="위층 사진·영상 선택" onChange={e=>addFiles(e.target,false)}/></label>
        </div>
        {files.length>0 && <div className="lc-chips">{files.map(({file},i)=><button key={i} disabled={busy}
          onClick={()=>setFiles(files.filter((_,j)=>i!==j))}><span>{file.name}</span><X size={14}/></button>)}</div>}
        <details><summary>사진·영상의 실측 크기 입력 (선택)</summary><div className="lc-fields">
          <label>가로 (m)<input type="number" value={width} min="4" max="80" step=".01" onChange={e=>setWidth(e.target.value)}/></label>
          <label>세로 (m)<input type="number" value={depth} min="4" max="80" step=".01" onChange={e=>setDepth(e.target.value)}/></label>
        </div></details>
        <div className="lc-row"><button className="lc-primary" disabled={busy||!files.length||!!errors.length} onClick={upload}>
          {busy?"층 구조를 분석하는 중…":"분석하고 계단 찾기"}</button></div>
        <p>야외만 연결하려면 <b>1층 · 야외</b>에서 출입구와 바닥 크기를 선택하세요.</p>
      </> : page===0 ? <YardPanel plan={building.levels[0]} flights={building.flights.slice(0,1)} yard={yard}
        change={setYard} original={links?.yard} base/> : current && lower ? <>
        <div className="lc-row lc-modes">
          <h3>{lower.name} → {current.name || page+1+"층"}</h3>
          <div role="group" aria-label="층 설정">
            <button aria-pressed={panel==="route"} disabled={busy} onClick={()=>{setPanel("route");setMessage("");}}>층간 연결</button>
            <button aria-pressed={panel==="outside"} disabled={busy} onClick={()=>{setPanel("outside");setMessage("");}}>
              야외 공간{current.yard?" ✓":""}</button>
            {page===levels.length && <button aria-pressed={panel==="align"} disabled={busy}
              onClick={()=>{setPanel("align");setMessage("");}}>도면 맞춤</button>}
          </div>
        </div>
        {panel==="outside" ?
          <YardPanel plan={upper??upperLevel(current,lower)} flights={building.flights.slice(index,index+2)}
            yard={current.yard} change={yard=>update({yard})} original={links?.levels[index]?.yard} base={false}/> :
          panel==="align" ? <>
            <p>아래층과 외곽을 비교해 방향을 맞춥니다. 실측값이 없는 사진·영상은 아래층 도면의 기둥 배치가 일치할 때 배율도 맞춥니다. 현장 치수와 대조해 주세요.</p>
            <div className="lc-pair">
              <div className="lc-plan"><b>{lower.name} · {measure(lower).size}</b>
                <LinkPlan level={{...lower,floor:reference.floor,doc:reference.doc}} stairs={lowerStairs}/></div>
              <div className="lc-plan"><b>{current.name} · {measure(current).size}</b>
                <LinkPlan level={upperLevel(current,lower)} stairs={upperStairs}/></div>
            </div>
            <div className="lc-row lc-alignment">
              <button disabled={busy} onClick={()=>align()}>방향 자동 맞춤</button>
              <button disabled={busy} onClick={()=>align(90)}>90° 왼쪽 회전</button>
              <div className="lc-fields">
                <label>배율<input aria-label="도면 배율" type="number" min=".5" max="2" step=".01" inputMode="decimal"
                  value={factor} disabled={busy} onChange={e=>setFactor(e.target.value)}/></label>
                <button disabled={busy || !(+factor>=.5 && +factor<=2) || +factor===1}
                  onClick={()=>align(0,+factor)}>배율 적용</button>
              </div>
            </div>
            {busy ? <p role="status">도면을 맞추는 중…</p> :
              <p>배율은 0.5~2배까지 적용되며 가구와 문 폭도 함께 바뀝니다. 도면을 보정하면 연결 위치를 다시 추천합니다.</p>}
          </> : <>
          <div className="lc-fields lc-kind">
            <label>연결 방식<select value={kind} onChange={e=>propose(e.target.value as FlightKind)}>
              {Object.entries(routes).map(([key,label])=><option key={key} value={key}>{label}</option>)}
            </select></label>
            <button onClick={()=>propose()}><RefreshCw size={14}/>위치 다시 추천</button>
          </div>
          <p>두 도면의 빈 공간에 맞춰 위치를 추천합니다. 도면을 눌러 아래층 출발점과 위층 도착점을 각각 옮기세요.</p>
          <div className="lc-pair">
            <div className="lc-plan"><b>{lower.name} 출발점 · {measure(lower).size}</b>
              <LinkPlan level={lower} anchor="bottom" placement={current} invalid={!upper} stairs={lowerStairs}
                existing={index?building.flights.slice(index-1,index):[]} onPick={bottom=>update({bottom})}/></div>
            <div className="lc-plan"><b>{current.name} 도착점 · {measure(current).size}</b>
              <LinkPlan level={upper??upperLevel(current,lower)} anchor="top" placement={current} invalid={!upper} stairs={upperStairs}
                existing={building.flights.slice(index+1,index+2)} onPick={top=>update({top})}/></div>
          </div>
          <div className="lc-fields">
            <label>위층 이름<input maxLength={30} value={current.name} onChange={e=>update({name:e.target.value})}/></label>
            <Metres label="층고" value={current.rise} min={minimumRise(lower.floor)} max={12} change={rise=>update({rise})}/>
            <label>진입 방향<select value={axes.findIndex(([x,y])=>x===current.axis[0]&&y===current.axis[1])}
              onChange={e=>update({axis:axes[+e.target.value]})}>{["↑ 위","→ 오른쪽","↓ 아래","← 왼쪽"].map((l,i)=><option key={l} value={i}>{l}</option>)}</select></label>
            <Metres label={kind==="lift"?"깊이":"경로 길이"} value={current.run} min={minRun} max={15} change={run=>update({run})}/>
            <Metres label="폭" value={current.width} min={.8} max={3} change={width=>update({width})}/>
          </div>
          <div className="lc-row">
            <small>층고는 두 층 바닥 사이의 높이입니다. {kind==="lift"?"깊이":"경로 길이"}는 {minRun}m 이상, 폭은 0.8~3m로 입력하세요.</small>
            {page===levels.length && <button onClick={()=>{setLevels(levels.slice(0,-1));select(page-1);}}>이 층 제외</button>}
          </div>
        </>}
      </> : <p>먼저 아래층의 연결 위치를 조정해 주세요.</p>}
    </div>
    <footer>
      {errors.length?<p role="alert">{errors[0]}</p>:
        files.length && !adding ? <button onClick={()=>select(levels.length+1)}>선택한 자료 {files.length}개 확인</button> :
        <span>{levels.length+1}개 층{yards>0?" · 야외 "+yards+"곳":""} · 층간 연결 {levels.length}개</span>}
      <div className="lc-actions">
        {(levels.length>0 || !!yard) && <button disabled={cannotApply}
          onClick={async()=>{
            const n=Math.min(page,levels.length);
            const current=levels[n-1];
            if(n && !current.preview){
              setBusy(true);
              try{
                const preview=await api.previewPlace(current.sketch);
                const updated=levels.map((u,i)=>i===n-1?{...u,preview,floor:preview.floor,doc:preview.doc}:u);
                apply({levels:updated,yard},true,n,panel==="outside");
              }catch(e){setMessage(e instanceof Error?e.message:"저장한 층을 열 수 없습니다.");}
              finally{setBusy(false);}
            }else apply({levels,yard},true,n,page===0||panel==="outside");
          }}>적용하고 편집</button>}
        <button className="lc-primary" disabled={cannotApply}
          onClick={()=>apply(levels.length||yard?{levels,yard}:undefined)}><Footprints size={16}/>
          {levels.length||yard?"연결하고 걷기":links?"연결 해제":"연결하고 걷기"}</button>
      </div>
    </footer>
  </dialog>;
}
