import { bearing, byId, destinations } from "./tourNavigation";
import type { CollisionDoc } from "@/components/walkthrough/collision";
import stops from "./tourStops.json";
import { photoViews, renderViews, renderState, type Job, type Target } from "./renderState";
import { requestBody, type Design } from "./look";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import { Compass, Footprints, Download, Expand, Shrink, LoaderCircle, Maximize2, RefreshCw } from "lucide-react";
import s from "./studio.module.css";

const Walk=dynamic(()=>import("./FreeWalk"),{ssr:false});
const Tour=dynamic(()=>import("./Tour"),{ssr:false,loading:()=> <p>360° 화면을 여는 중…</p>});
const noop=()=>{};
const endpoint="/cases/joinus/studio/render";
const key="joinus-studio:render:1";
const base={job:"base",data:"[]"};
const views:Record<string,string>=Object.fromEntries(stops.map(p=>[p.id,p.label]));

export type WalkLighting={walkMaps?:{
  lightmaps:import("@/components/walkthrough/types").LightmapManifest["lightmaps"];
  reflection?:string;
  zones?:Record<string,string>;
  surfaces?:import("@/lib/walkScans").ScanManifest;
}};

export default function Render({data,visible,blocked,tour,floor,walking,design,changeMode,walkMaps}:WalkLighting & {changeMode:(mode:"walk"|"tour")=>void;walking:boolean;design:Design;floor:CollisionDoc;tour:boolean;data:string;visible:boolean;blocked:boolean}) {
  const entry=byId("entrance");
  const pose=useRef({x:entry.x,y:entry.y,yaw:bearing(entry),pitch:0});
  // A panorama snaps to a camera, but walking resumes at the exact foot position
  // until the visitor explicitly moves to another panorama.
  const handoff=useRef<{id:string;yaw:number;pitch:number}|undefined>(undefined);
  // Retain only the previous view while the next GPU frame is prepared.
  const [displayed,display]=useState<"walk"|"tour">();
  const mode=walking?"walk":"tour";
  const pending=displayed && displayed!==mode;
  const reveal=useCallback(()=>display(mode),[mode]);
  useEffect(()=>{if(!tour)display(undefined);},[tour]);
  const [result,setResult]=useState<Job>();
  const [target,setTarget]=useState<Target>(base);
  const [photo,setPhoto]=useState("hall");
  const [place,setPlace]=useState("entrance");
  const [original,setOriginal]=useState(false);
  const [sending,setSending]=useState(false);
  const [message,setMessage]=useState("");
  const viewer=useRef<HTMLDivElement>(null);
  const [expanded,expand]=useState(false);
  const [supported,support]=useState(false);
  useEffect(()=>{
    support(!!document.fullscreenEnabled);
    const change=()=>expand(document.fullscreenElement===viewer.current && !!viewer.current);
    document.addEventListener("fullscreenchange",change);
    return ()=>document.removeEventListener("fullscreenchange",change);
  },[]);
  const [attempt,retry]=useState(0);
  useEffect(()=>{
    try {
      const saved=JSON.parse(localStorage.getItem(key)??"null");
      if (saved && typeof saved.data==="string" && /^[0-9a-f-]{36}$/.test(saved.job)) setTarget(saved);
    } catch { /* The base render remains available without persistent storage. */ }
  },[]);
  useEffect(()=>{
    if(!visible && target.job==="base")return;
    let active=true, timer=0;
    const refresh=async()=>{
      try {
        const job:Job=await (await fetch(endpoint+"?job="+target.job)).json();
        if (!active) return;
        setResult(job);
        if (job.status==="running") timer=window.setTimeout(refresh,3000);
      } catch {
        if (active) setMessage("렌더 상태를 확인할 수 없어요. 다시 확인해 주세요.");
      }
    };
    refresh();
    return ()=>{active=false;clearTimeout(timer);};
  },[target,attempt,visible]);
  async function generate() {
    setSending(true); setMessage("");
    try {
      const job:Job=await (await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},
        body:requestBody(data)})).json();
      if (job.status==="error") {setMessage(job.error??"렌더링을 시작하지 못했어요.");return;}
      const next={job:job.job,data};
      setOriginal(false); setTarget(next); setResult(job);
      try {localStorage.setItem(key,JSON.stringify(next));} catch {setMessage("이 창에서만 결과를 확인할 수 있어요.");}
    } catch {setMessage("Blender에 연결하지 못했어요. 다시 시도해 주세요.");}
    finally {setSending(false);}
  }
  const busy=sending || result?.status==="running";
  const [available,setAvailable]=useState<string[]>([]);
  useEffect(()=>{
    if (!visible) {setOriginal(false);handoff.current=undefined;return;}
    let active=true;
    fetch(endpoint).then(r=>r.json()).then((r:Job)=>{if (active) setAvailable(r.views);})
      .catch(()=>{if (active) setMessage("기본 렌더를 읽지 못했어요.");});
    return ()=>{active=false;};
  },[visible,attempt]);
  if (!visible) return null;
  const saved=data!=="[]" && target.data===data && result?.job===target.job && result.status!=="error";
  const rendered=stops.filter(p=>saved && result.views.includes(p.id+"-360")).map(p=>p.id);
  const edited=tour && !original && rendered.length>0;
  const enabled=edited?rendered:stops.filter(p=>available.includes(p.id+"-360")).map(p=>p.id);
  const view=tour?(enabled.includes(place)?place:enabled[0]??place):photo;
  const {asset,current,upgrade,showBase,job}=renderState(data,target,result,view,tour,original);
  const partial=tour && saved && result.status==="ready" && rendered.length<stops.length;
  const url=endpoint+"?view="+asset+"&job="+job+"&retry="+attempt;
  const exists=(showBase?available:result?.views)?.includes(asset);
  function select(id:string){
    setPlace(id);
    if(photoViews.includes(id))setPhoto(id);
  }
  function walkingView(id:string|undefined){
    if(!walking)return;
    if(!id){handoff.current=undefined;return;}
    const {yaw,pitch}=pose.current;
    handoff.current={id,yaw,pitch};
    if(id!==place)setPlace(id);
  }
  function panoramaView(id:string,yaw:number,pitch:number){
    if(walking)return;
    const point=byId(id);
    if(handoff.current?.id!==id){
      handoff.current=undefined;
      pose.current={x:point.x,y:point.y,yaw,pitch};
    }else{
      pose.current={...pose.current,yaw,pitch};
    }
  }
  const locations=<div className={tour?s.group:s.photos} role="group" aria-label="촬영 위치">{(tour?destinations:photoViews).map(id=>{
    const source=renderState(data,target,result,id,false,original);
    const ready=(source.showBase?available:result?.views)?.includes(id);
    return <button key={id} aria-pressed={id===view} disabled={tour && !enabled.includes(id)} onClick={()=>select(id)}>
      {!tour && ready && <img alt="" src={endpoint+"?view="+id+"&job="+source.job+"&retry="+attempt}/>}
      {views[id]}
    </button>;
  })}</div>;
  return <section className={s.gallery}>
    {tour ? <div ref={viewer} className={s.tour}>
      {(walking || (pending && exists)) && <div className={s.scene} inert={!walking} data-behind={!!pending && walking}>
        <Walk walkMaps={walkMaps} floor={floor} design={design} pose={pose} enabled={enabled} baseOnly={data!=="[]" && showBase}
          onReady={walking?reveal:noop} onPosition={walkingView} open={()=>changeMode("tour")}/>
      </div>}
      {(!walking || pending) && <div className={s.scene} inert={walking} data-behind={!!pending && !walking}>
        {exists ? <Tour floor={floor} entry={handoff.current} onReady={walking?noop:reveal} onLook={panoramaView}
          src={url} id={view} enabled={enabled} onMove={select}/> :
          <p className={s.waiting}>360° 사진을 확인하고 있어요.</p>}
      </div>}
      {pending && exists && <div className={s.travel} data-loading="true" role="status">{walking?"보행 화면 준비 중…":"360° 사진 준비 중…"}</div>}
      {!walking && <div className={s.tourLabel} aria-live="polite">{showBase?"기본 배치":"현재 배치"} · {views[view]}</div>}
      {!walking && <button className={s.toWalk} onClick={()=>changeMode("walk")}><Footprints/>여기서 걷기</button>}
      {!walking && expanded && <div className={s.fullLocations}>{locations}</div>}
      {supported && (walking || exists || expanded) && <button className={s.expand} aria-label={expanded?"전체 화면 종료":"전체 화면"} onClick={async()=>{
        try {if(expanded) await document.exitFullscreen();else await viewer.current?.requestFullscreen();}
        catch {setMessage("전체 화면을 열 수 없어요. 현재 화면에서 계속 둘러볼 수 있어요.");}
      }}>{expanded?<Shrink/>:<Expand/>}</button>}
    </div> : <div className={s.photo}>
      {exists ? <img src={url} alt={views[view]+(showBase?" 기본 배치":" 변경 배치")+" Blender 렌더"}/> :
        <p>선택한 시점의 렌더가 아직 준비되지 않았어요.</p>}
      <span>{showBase?"기본 배치":"현재 배치"} · {views[view]}</span>
    </div>}
    {walking ? <p className={s.walkHint}>화면을 끌어 둘러보세요. 화면을 클릭한 뒤 WASD 키로 걷거나 이동 버튼을 길게 누르세요.</p> : <><div className={s.renderBar}>
      {!tour && <h2>촬영 위치</h2>}
      {!expanded && locations}
      {!tour && (showBase?available.includes(view+"-360"):rendered.includes(view)) && <button className={s.primary}
        onClick={()=>{handoff.current=undefined;select(view);setOriginal(showBase && data!=="[]");changeMode("tour");}}>
        <Compass/>{views[view]} 360° 보기</button>}
      {(current || (original && tour && rendered.length>0)) && data!=="[]" && <button className={s.outline} onClick={()=>setOriginal(!original)}>{original?"현재 배치 보기":"기본 배치 비교"}</button>}
      {exists && <><a href={url} target="_blank" rel="noopener"><Maximize2/> 원본 크기</a>
        <a href={url} download={`joinus-${asset}-${job}.jpg`}><Download/> {tour?"360° 원본 저장":"이미지 저장"}</a></>}
      {data!=="[]" && (!current && !(original && rendered.length) || partial) && <button className={s.primary} disabled={busy || blocked} onClick={generate}>
        {busy ? <><LoaderCircle className={s.spin}/>렌더링 중</> : partial?"360° 포함 다시 렌더링":"현재 배치 렌더링"}</button>}
    </div>
    <p role="status">{message || (blocked?"도면에서 벽이나 가구와 겹친 위치를 조정해 주세요.":
      busy?"사진 2장과 360° 파노라마 "+stops.length+"장을 만들고 있어요. "+(result?.views.length??0)+"/"+(result?.total??renderViews.length)+" 완료 · 편집을 계속할 수 있어요.":
      upgrade?"이전 렌더에 360° 사진이 없어 기본 배치를 표시합니다. 다시 렌더링하면 현재 배치로 둘러볼 수 있어요.":
      partial?"이전 결과는 일부 위치만 지원합니다. 다시 렌더링하면 중간 통로까지 둘러볼 수 있어요.":
      result?.status==="error" && target.data===data?result.error:
      data!=="[]" && !current?"기본 배치를 보고 있어요. 현재 배치를 렌더링하면 가구·재질·조명 변경이 반영됩니다.":
      tour?<span className={s.tourHint}>바닥 화살표를 누르거나 화면에서 W 키로 전진하세요. 미니맵을 누르면 크게 볼 수 있어요.</span>:
      null)}
      {(message || !exists) && <button onClick={()=>{setMessage("");retry(x=>x+1);}}><RefreshCw/>다시 확인</button>}</p></>}
  </section>;
}
