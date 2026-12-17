"use client";

import { Component, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Clapperboard, Download, Footprints, LampCeiling, Layers, Maximize2, Pause, Play, RotateCcw, X } from "lucide-react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import World, { type Source, type Transport } from "./World";
import { chapters, DURATION } from "./direction";
import { WalkControls, WalkPlaces } from "./WalkControls";
import { goToSpot, type Walker } from "./walk-map";
import { guidedPath, maxSeconds, pathChapters, pathStorageKey, poseAt, trace, type TourPath } from "./tour-path";
import {syncSceneKey,type TourRecord} from "@/lib/projectSync";
import {pathScope,samePath} from "./path-sync";
import {useTourPaths} from "./useTourPaths";
import TourPathLibrary from "./TourPathLibrary";
import "./tour.css";

gsap.registerPlugin(ScrollTrigger);
class Guard extends Component<{children:ReactNode}> {
  state={error:false};
  static getDerivedStateFromError(){return {error:true};}
  render(){return this.state.error?<p role="alert">3D 화면을 열지 못했습니다. 브라우저의 그래픽 가속 설정을 확인해 주세요.</p>:this.props.children;}
}

export function Showcase() {
  const clock=useRef<Transport>({progress:1,free:false,poster:true,hidden:0});
  const [show,setShow]=useState<"film"|"walk">();
  const [ready,setReady]=useState(false);
  return <section className="av-feature" aria-label="가든 하우스 예제">
    <div className="av-poster">
      <div className="av-tag"><span/>2층 정원 주택</div>
      {!show && <Guard><World clock={clock} onReady={()=>setReady(true)}/></Guard>}
      {ready && <button className="av-expand" aria-label="정원 주택 투어 열기" onClick={()=>setShow("film")}><Maximize2 size={17}/></button>}
    </div>
    <div className="av-launch">
      <button className="av-demo" onClick={()=>setShow("film")}>
        <span className="av-play"><Play fill="currentColor" size={18}/></span>
        <span>Garden House<small>40초 영상 투어</small></span>
      </button>
      <button className="av-enter" onClick={()=>setShow("walk")}><Footprints size={17}/>직접 둘러보기</button>
    </div>
    {show && <Tour startInside={show==="walk"} onClose={()=>setShow(undefined)}/>}
  </section>;
}

const time = (seconds:number)=>[Math.floor(seconds/60),Math.floor(seconds%60)].map(n=>String(n).padStart(2,"0")).join(":");
type Movie={href:string;name:string};
function mime(){
  if(typeof MediaRecorder==="undefined" || !HTMLCanvasElement.prototype.captureStream)return "";
  return ["video/webm;codecs=vp9","video/webm;codecs=vp8","video/mp4","video/webm"].find(t=>MediaRecorder.isTypeSupported(t))??"";
}

type TourProps={source?:Source;onClose:()=>void;onStyle?:()=>void;startInside?:boolean};

export default function Tour(props:TourProps){
  const {source}=props;
  const legacy=useMemo(()=>pathStorageKey(source?[source.editionId,source.connection??[source.floor,source.doc]]:"garden-1"),[source]);
  const scene=source?.sync?syncSceneKey(source.sync,source,legacy):legacy;
  // Camera refs, recording callbacks and pending requests belong to one scene.
  return <TourSession {...props} key={source?.sync?pathScope(source.sync,scene):scene} scene={scene} legacy={legacy}/>;
}

function TourSession({source,onClose,onStyle,startInside=false,scene,legacy}:TourProps & {scene:string;legacy:string}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const scroll=useRef<HTMLDivElement>(null);
  const clock=useRef<Transport>({progress:0,poster:false,free:false,hidden:0});
  const tween=useRef<gsap.core.Tween|null>(null);
  const manual=useRef(false);
  const [ready,setReady]=useState<boolean>();
  const [playing,setPlaying]=useState(false);
  const [progress,setProgress]=useState(0);
  const [hidden,setHidden]=useState(0);
  const [recording,setRecording]=useState(false);
  const [movie,setMovie]=useState<Movie>();
  const [error,setError]=useState("");
  const [walker,setWalker]=useState<Walker>();
  const capture=useRef<MediaRecorder|null>(null);
  const target=source?.sync;
  const paths=useTourPaths(target,scene,legacy,source?.connection?.levels.length??(source?1:2));
  const {saved}=paths;
  const [library,setLibrary]=useState(false);
  const [guided,setGuided]=useState(false);
  const [peer,showPeer]=useState<TourRecord>();
  const [route,setRoute]=useState<TourPath>();
  const mine=paths.mine?.path;
  const personal=!!route && !peer && !guided;
  const playingMine=useMemo(()=>personal && route && mine && samePath(route,mine),[personal,route,mine]);
  const playingLatest=useMemo(()=>personal && route && saved && samePath(route,saved),[personal,route,saved]);
  const routeTitle=guided?"건물 투어":peer?peer.author+" 경로":
    paths.pending && playingLatest?"저장 대기 경로":"내 경로";
  const currentRoute=useRef<TourPath|undefined>(undefined);
  const autoRoute=useRef<TourPath|undefined>(undefined);
  const recordingPath=useRef<{trail:ReturnType<typeof trace>;start:number;walker:Walker}|undefined>(undefined);
  const [elapsed,setElapsed]=useState<number>();
  const tracing=elapsed!==undefined;
  const duration=route?.duration??DURATION;
  const markers=useMemo(()=>route?pathChapters(route):[],[route]);
  const active=chapters.filter(c=>c.start<=progress).length-1;
  const free=progress===1 && !route;
  const layers=source?["바닥·벽","가구"]:["1층","2층","지붕","정원"];

  function seek(value:number, fromScroll=false) {
    const driver=clock.current, pane=scroll.current;
    const p=Math.max(0,Math.min(1,value));
    driver.progress=p;
    driver.free=p===1 && !capture.current && !currentRoute.current;
    driver.pathView=currentRoute.current ? poseAt(currentRoute.current,p) : undefined;
    driver.request?.();
    setProgress(p);
    if(!fromScroll && pane) {
      manual.current=false;
      pane.scrollTop=(pane.scrollHeight-pane.clientHeight)*p;
    }
  }
  function pause(){
    tween.current?.kill();tween.current=null;
    setPlaying(false);
  }
  function enterWalk(){
    if(capture.current)return;
    if(source?.linkError){pause();setError(source.linkError+" ‘층·야외 연결’에서 확인해 주세요.");return;}
    const visitor=clock.current.enter?.();
    if(!visitor){
      setError("걸을 수 있는 공간을 찾지 못했습니다. 배치 편집에서 통로를 넓혀 주세요.");
      return;
    }
    pause();
    manual.current=false;
    if(clock.current.pathView)goToSpot(visitor,{label:"촬영 위치",...clock.current.pathView});
    clock.current.walker=visitor;
    setWalker(visitor);
    setError("");
    clock.current.request?.();
    dialog.current?.focus();
  }
  function leaveWalk(){
    if(recordingPath.current)return;
    clock.current.walker=undefined;
    setWalker(undefined);
    seek(clock.current.progress);
    dialog.current?.focus();
  }
  function jump(p:number){
    if(capture.current)return;
    pause();seek(p);
  }
  function run(start:number){
    pause();
    setError("");
    setHidden(0);clock.current.hidden=0;
    seek(start);setPlaying(true);
    const timebase={position:start};
    tween.current=gsap.to(timebase,{
      position:1,duration:(1-start)*(currentRoute.current?.duration??DURATION),ease:"none",
      onUpdate:()=>seek(timebase.position),
      onComplete:()=>{tween.current=null;setPlaying(false);seek(1);},
    });
  }
  function toggle(){
    if(ready===undefined || capture.current)return;
    if(tween.current)pause();else run(clock.current.progress===1?0:clock.current.progress);
  }
  function watch(which:"auto"|"saved"|"original",custom=saved,paused=false,team?:TourRecord){
    if(capture.current || recordingPath.current)return;
    let next:TourPath|undefined;
    if(which!=="original"){
      const visitor=clock.current.enter?.();
      if(!visitor){setError("걸을 수 있는 공간을 찾지 못했습니다.");return;}
      next=which==="saved"?custom:(autoRoute.current??=guidedPath(visitor.map));
      if(!next){setError("촬영할 수 있는 연결 경로가 없어요. 통로를 확인해 주세요.");return;}
    }
    clock.current.walker=undefined;
    setWalker(undefined);
    currentRoute.current=next;
    setRoute(next);
    setGuided(which==="auto");
    showPeer(team);
    setMovie(undefined);
    if(paused)jump(0);else run(0);
    dialog.current?.focus();
  }
  function startTrace(){
    if(!walker || recordingPath.current || !paths.canRecord)return;
    const start=performance.now(),trail=trace(walker);
    recordingPath.current={start,trail,walker};
    clock.current.sample=view=>trail.sample(view,(performance.now()-start)/1000);
    setElapsed(0);
    setError("");
    dialog.current?.focus();
  }
  function mark(action:"cut"|"mark"){
    const rec=recordingPath.current;
    if(rec)rec.trail.sample(rec.walker,(performance.now()-rec.start)/1000,action);
  }
  function finishTrace(play=false,cancel=false){
    const rec=recordingPath.current;
    if(!rec)return;
    recordingPath.current=undefined;
    clock.current.sample=undefined;
    setElapsed(undefined);
    if(cancel)return;
    const path=rec.trail.finish(rec.walker,(performance.now()-rec.start)/1000);
    paths.save(path);
    if(play)watch("saved",path);
  }
  useEffect(()=>{
    if(!tracing)return;
    const timer=window.setInterval(()=>{
      const rec=recordingPath.current;
      if(!rec)return;
      const seconds=(performance.now()-rec.start)/1000;
      if(seconds>=maxSeconds)finishTrace();
      else setElapsed(Math.floor(seconds));
    },250);
    const stop=()=>{if(document.hidden)finishTrace();};
    document.addEventListener("visibilitychange",stop);
    return ()=>{window.clearInterval(timer);document.removeEventListener("visibilitychange",stop);};
  },[tracing,scene]);
  useEffect(()=>{
    // A refresh can withdraw the currently selected team path. Do not keep
    // it available as "my path" or overwrite the viewer's own recording.
    const withdrawn=peer && !paths.index?.team.some(r=>r.id===peer.id && r.revision===peer.revision);
    const replaced=target && personal && !playingMine && !playingLatest;
    if(paths.busy || !(withdrawn || replaced))return;
    pause();
    currentRoute.current=undefined;
    setRoute(undefined);showPeer(undefined);setMovie(undefined);seek(0);
  },[paths.index,paths.busy,peer,personal,playingMine,playingLatest,target]);
  function close(){
    if(recordingPath.current)finishTrace();
    onClose();
  }
  function cancelRecording(){
    const rec=capture.current;
    if(!rec)return;
    capture.current=null;
    rec.onstop=null;
    if(rec.state!=="inactive")rec.stop();
    rec.stream.getTracks().forEach(t=>t.stop());
    setRecording(false);pause();seek(clock.current.progress);
  }
  function record(){
    const canvas=clock.current.canvas;
    if(!canvas || capture.current)return;
    const type=mime();
    if(!type){setError("이 브라우저에서 영상 저장을 지원하지 않습니다.");return;}
    pause();setMovie(undefined);setError("");setHidden(0);clock.current.hidden=0;
    let stream:MediaStream|undefined;
    try {
      seek(0);
      const parts:Blob[]=[];
      stream=canvas.captureStream(30);
      const rec=new MediaRecorder(stream,{mimeType:type,videoBitsPerSecond:8_000_000});
      capture.current=rec;
      // Some encoders initialise on their first frame. Hold the plan until
      // recording has actually begun so setup time never eats into the tour.
      let encoding=false;
      rec.onstart=()=>{
        if(capture.current!==rec)return;
        encoding=true;
        setPlaying(true);
        // MediaRecorder timestamps follow wall time. GSAP's lag smoothing
        // would stretch the exported movie when a GPU drops several frames.
        const start=performance.now();
        const draw=()=>{
          if(capture.current!==rec)return;
          const p=(performance.now()-start)/(duration*1000);
          seek(p);
          if(p<1)requestAnimationFrame(draw);
          else requestAnimationFrame(()=>{if(rec.state==="recording")rec.stop();});
        };
        draw();
      };
      rec.ondataavailable=e=>{if(e.data.size)parts.push(e.data);};
      rec.onerror=()=>{cancelRecording();setError("녹화를 마치지 못했습니다. 다시 시도해 주세요.");};
      rec.onstop=()=>{
        rec.stream.getTracks().forEach(track=>track.stop());
        if(capture.current!==rec)return;
        capture.current=null;setRecording(false);setPlaying(false);seek(1);
        if(!parts.length){setError("저장할 장면이 없습니다. 다시 녹화해 주세요.");return;}
        const blob=new Blob(parts,{type:rec.mimeType});
        setMovie({href:URL.createObjectURL(blob),name:"DreyfussLab-"+(route?"walk":"tour")+"."+(type.includes("mp4")?"mp4":"webm")});
      };
      // Start on the first plan frame, never on the user's previous free-orbit pose.
      setRecording(true);
      requestAnimationFrame(()=>requestAnimationFrame(()=>{
        if(capture.current!==rec)return;
        const started=performance.now();
        const prime=()=>{
          if(capture.current!==rec || encoding)return;
          if(performance.now()-started>8000){
            cancelRecording();setError("영상 인코더를 시작하지 못했습니다. 다시 시도해 주세요.");return;
          }
          clock.current.request?.();
          requestAnimationFrame(prime);
        };
        try {rec.start();prime();}
        catch {cancelRecording();setError("녹화를 시작하지 못했습니다.");}
      }));
    } catch {
      stream?.getTracks().forEach(t=>t.stop());capture.current=null;setRecording(false);
      setError("이 기기에서는 영상을 녹화할 수 없습니다.");
    }
  }
  useEffect(()=>()=>{if(movie) URL.revokeObjectURL(movie.href);},[movie]);

  useEffect(()=>{
    const element=dialog.current!, pane=scroll.current!;
    element.showModal();
    element.focus();
    // Open the nested dialog after its parent so team links get focus.
    if(target && source?.openPaths)setLibrary(true);
    const trigger=ScrollTrigger.create({
      trigger:pane.firstElementChild, scroller:pane,start:0,end:()=>pane.scrollHeight-pane.clientHeight,
      onUpdate:instance=>{if(manual.current && !capture.current)seek(instance.progress,true);},
    });
    const freeze=()=>{
      if(!document.hidden)return;
      if(capture.current){cancelRecording();setError("다른 탭으로 전환해 녹화를 중단했습니다.");}
      else pause();
    };
    document.addEventListener("visibilitychange",freeze);
    return ()=>{
      document.removeEventListener("visibilitychange",freeze);
      trigger.kill(); tween.current?.kill();
      const rec=capture.current;capture.current=null;
      if(rec){rec.onstop=null;rec.stream.getTracks().forEach(t=>t.stop());}
      element.close();
    };
  },[]);
  useEffect(()=>{
    if(ready===undefined)return;
    if(startInside)enterWalk();
    else if(library)return;
    else if(source?.connection)watch("auto",undefined,window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    else if(!window.matchMedia("(prefers-reduced-motion: reduce)").matches)run(0);
  },[ready,startInside]);

  function toggleLayer(n:number){
    const mask=hidden^(1<<n);
    if(mask===(1<<layers.length)-1)return;
    clock.current.hidden=mask;
    clock.current.request?.(); setHidden(mask);
  }
  function scrub(){
    if(capture.current)return;
    if(tween.current)pause();
    manual.current=true;
  }
  const request=useCallback(()=>clock.current.request?.(),[]);
  return <dialog aria-label={walker?"직접 둘러보기":"공간 투어"} className="av-dialog" ref={dialog}
    onCancel={e=>{if(e.target===e.currentTarget){e.preventDefault();close();}}}
    onKeyDown={e=>{
      if(walker || e.target instanceof HTMLButtonElement || e.target instanceof HTMLInputElement || e.target instanceof HTMLAnchorElement || recording)return;
      if(e.key===" "){e.preventDefault();toggle();}
      if(e.key==="ArrowLeft"||e.key==="ArrowRight"){e.preventDefault();jump(progress+(e.key==="ArrowLeft"?-1:1)/duration);}
    }}>
    <header className="av-header">
      <div><strong>{source?.title??"Garden House"}</strong>
        <small>{route && !walker ? routeTitle+" · "+((clock.current.pathView?.point.level??0)+1)+"층" :
          source?.connection ? walker ? source.connection.levels.length+"개 층 · 직접 둘러보기" : "1층 영상 투어" :
          source?source.basis??"현재 배치":"2층 정원 주택 · 예제"}</small>
      </div>
      {!recording && !tracing && onStyle && <button className="av-interior" aria-label="인테리어" aria-haspopup="dialog" title="인테리어 스타일" onClick={onStyle}><LampCeiling size={16}/><span>인테리어</span></button>}
      {!recording && !tracing && source?.configure && <button className="av-connect" aria-label="층·야외 연결" title="층·야외 연결" onClick={source.configure}><Layers size={16}/><span>층·야외 연결</span></button>}
      {walker ? tracing ? <button onClick={()=>finishTrace(false,true)}>기록 취소</button> :
        <button className="av-return" onClick={leaveWalk}><Clapperboard size={17}/>영상 투어로</button> : <>
        {!recording && <button className="av-enter" disabled={ready===undefined} onClick={enterWalk}><Footprints size={17}/>직접 둘러보기</button>}
        {movie && <a className="av-save" href={movie.href} download={movie.name} aria-label="다운로드"><Download size={16}/><span>다운로드</span></a>}
        <button className="av-record" disabled={ready===undefined} onClick={recording?cancelRecording:record}
          aria-label={recording?"녹화 취소":"투어 영상 녹화"}><Clapperboard size={17}/><span>{recording?"녹화 취소":movie?"다시 녹화":"영상 저장"}</span></button>
      </>}
      <button className="av-close" onClick={close} aria-label="투어 닫기"><X size={19}/><span>{source && !source.editionId?"배치 편집":"닫기"}</span></button>
    </header>
    <div className="av-screen">
      <Guard><World source={source} clock={clock} onReady={setReady}/></Guard>
      <div aria-hidden="true" className="av-scroll" ref={scroll}
        style={{pointerEvents:free || recording || walker?"none":"auto"}}
        onWheel={scrub} onTouchStart={scrub}><div/></div>
      {walker && !library && <WalkControls walker={walker} request={request} source={source}/>}
      {!recording && (!free || walker || target) && !source?.linkError && ready!==undefined &&
        (target || walker || (source?.connection && (!route || route===saved)) || (saved && route!==saved)) &&
        <div className="av-route-tools" role="group" aria-label="촬영 경로">
          {tracing ? <>
            <span>{time(elapsed)} / {time(maxSeconds)}</span>
            <button onClick={()=>mark("mark")}>지점 추가</button>
            <button className="av-trace" onClick={()=>finishTrace(true)}>저장 · 재생</button>
          </> : <>
            {source?.connection && (walker || !guided) && <button onClick={()=>watch("auto")}>
              <Layers size={15}/>건물 투어</button>}
            {saved && (walker || !playingLatest) && <button onClick={()=>watch("saved")}><Play size={14}/>내 경로</button>}
            {walker && (!target || paths.index?.can_edit) && <button className="av-trace" disabled={!paths.canRecord} onClick={startTrace}
              title={target?"최신 경로를 프로젝트에 비공개로 저장합니다":"이 기기에 마지막으로 걸은 경로를 저장합니다"}>
              <Footprints size={15}/>{saved?"다시 기록":"경로 기록"}</button>}
            {target && <button aria-haspopup="dialog" onClick={()=>{
              pause();setLibrary(true);
              if(!paths.busy)paths.refresh();
            }}>경로 관리</button>}
          </>}
        </div>}
      {free && !recording && !walker && <div className="av-layers" role="group" aria-label="표시할 레이어">
        {layers.map((title,i)=><button key={title} aria-pressed={!(hidden & (1<<i))}
          disabled={(hidden^(1<<i))===(1<<layers.length)-1} onClick={()=>toggleLayer(i)}>{title}</button>)}
      </div>}
      {(error || (!target && paths.warning)) && <p className="av-error" role="alert">{error || paths.warning}</p>}
      {target && !library && !recording && (paths.busy || paths.warning || paths.pending || (tracing && paths.mine?.shared)) &&
        <span className="av-path-state" role="status">{paths.busy?"경로 동기화 중…":tracing && paths.mine?.shared?
          "저장하면 이전 팀 공유가 중지돼요.":paths.pending?"저장 대기 중 · 경로 관리에서 확인하세요.":"경로 관리에서 저장 상태를 확인하세요."}</span>}
    </div>
    {walker ? <WalkPlaces walker={walker} request={request} onJump={()=>mark("cut")}/> : <div className="av-controls">
      <div className="av-panel">
        <button className="av-play" aria-label={playing?"일시정지":progress===1?"처음부터 재생":"재생"} disabled={ready===undefined||recording} onClick={toggle}>
          {playing?<Pause size={18} fill="currentColor"/>:progress===1?<RotateCcw size={19}/>:<Play size={18} fill="currentColor"/>}
        </button>
        <span className="av-clock">{time(progress*duration)} <span>/ {time(duration)}</span></span>
        <input type="range" aria-label="투어 진행 시간" min="0" max={duration} step=".01" value={progress*duration}
          disabled={recording||ready===undefined} onChange={e=>jump(e.target.valueAsNumber/duration)}
          style={{backgroundSize:(progress*100)+"% 100%"}}/>
        <button className="av-free" disabled={recording || ready===undefined} aria-pressed={free}
          onClick={()=>route?watch("original"):jump(free?0:1)}>{route?"40초 영상":free?"평면도로":"자유 탐색"}</button>
      </div>
      <div className="av-chapters" role="group" aria-label="투어 장면">
        {route ? markers.map((m,i)=><button key={i} disabled={recording} className="av-marker"
          aria-pressed={progress>=m.time/duration && (!markers[i+1] || progress<markers[i+1].time/duration)}
          onClick={()=>jump(m.time/duration)}>{m.number}. {m.level+1}층 · {time(m.time)}</button>) :
          chapters.map(({name,at},i)=><button key={name} aria-pressed={active===i} disabled={recording||ready===undefined}
          onClick={()=>jump(at)}><span>0{i+1}</span>{i===2 && ready===false?"실내 조감":name}</button>)}
      </div>
      <p aria-live="polite">{recording?(route?"경로":"40초 투어")+" 녹화 중 · 이 창을 유지해 주세요":ready===undefined?"공간 준비 중…":
        route ? (!target && route===saved?"이 기기의 마지막 경로":
          target && playingMine && !paths.pending && paths.mine?
            "내 경로 · "+(paths.mine.shared?"팀 공유 중":"비공개 저장됨"):routeTitle)+" · 직접 둘러보기로 현재 위치에서 걸어 보세요" :
        free?"드래그로 회전 · 휠이나 두 손가락으로 확대 · 오른쪽 드래그로 이동":"스크롤하거나 장면을 선택해 이동하세요"}</p>
    </div>}
    {target && library && <TourPathLibrary target={target} paths={paths} ready={ready!==undefined && !source?.linkError}
      close={()=>setLibrary(false)} watch={(path,team)=>{setLibrary(false);watch("saved",path,false,team);}}/>}
  </dialog>;
}
