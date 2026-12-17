"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRight, ImagePlus, ScanLine } from "lucide-react";
import Link from "next/link";
import { api, type SizedProjectInput } from "@/lib/api";
import { wallDraft, type Edges } from "@/lib/photoRoom";
import { cornersOf } from "@/lib/wallProjection";
import { FreeCapture } from "./FreeCapture";
import { visibleFloor } from "@/lib/visibleFloor";
import { panoFloor } from "@/lib/panoFloor";
import type { Point } from "@/lib/api";
import { MultiMeasure } from "./MultiMeasure";
import { WallMeasure, type Calibration } from "./WallMeasure";
import { photoAngle } from "@/lib/cameraAngle";
import PublicProjectStart from "./PublicProjectStart";
import dynamic from "next/dynamic";
import "./photo-room.css";
import CaptureGuide from "./CaptureGuide";

const DepthPreview = dynamic(() => import("./DepthPreview"), { ssr:false, loading: () => <p role="status">입체 장면을 여는 중…</p> });

export type Frame = { panoramaSrc?:string; outline:Point[]; edges:Edges; calibration:Calibration; label:string; url: string; depth: number[][]; aspect: number; angle?:number };

async function frameOf(media: HTMLImageElement | HTMLVideoElement) {
  const video = media instanceof HTMLVideoElement;
  const w = video ? media.videoWidth : media.naturalWidth;
  const h = video ? media.videoHeight : media.naturalHeight;
  if (video) {
    media.pause();
    if (media.currentTime === 0 && media.duration > 0) {
      await new Promise<void>((resolve, reject) => {
        const timeout = window.setTimeout(() => reject(new Error("영상에서 다른 장면을 선택하세요.")), 5000);
        media.addEventListener("seeked", () => { window.clearTimeout(timeout); resolve(); }, {once:true});
        media.currentTime = Math.min(.04, media.duration / 2);
      });
    }
  }
  const ratio = Math.min(1, 1440 / Math.max(w,h));
  if (Math.min(w,h) * ratio < 128) throw new Error("해상도가 너무 낮습니다. 더 큰 사진이나 영상을 선택하세요.");
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w*ratio);
  canvas.height = Math.round(h*ratio);
  const bitmap = await createImageBitmap(media);
  canvas.getContext("2d")!.drawImage(bitmap,0,0,canvas.width,canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob>((resolve,reject) => canvas.toBlob(value => value ? resolve(value) :
    reject(new Error("장면을 읽을 수 없습니다.")), "image/jpeg", .91));
  return { blob, aspect:w/h, pixels:canvas.getContext("2d")!.getImageData(0,0,canvas.width,canvas.height) };
}

async function seek(video:HTMLVideoElement, time:number) {
  video.pause();
  if(Math.abs(video.currentTime-time)<.001 && !video.seeking)return;
  await new Promise<void>((resolve,reject)=>{
    const cleanup=()=>{clearTimeout(timer);video.removeEventListener("seeked",done);};
    const done=()=>{cleanup();resolve();};
    const timer=setTimeout(()=>{cleanup();reject(new Error("영상을 탐색할 수 없습니다. 한 장면씩 분석해 주세요."));},10000);
    video.addEventListener("seeked",done);
    video.currentTime=time;
  });
}

export default function PhotoRoom({ startGuided = false }: { startGuided?: boolean }) {
  const [guided, setGuided] = useState(startGuided);
  const [user, setUser] = useState<"ready"|"login"|"loading"|"error">("loading");
  const [media,setMedia]=useState<{url:string; video:boolean; file:File}[]>([]);
  const [frames,setFrames]=useState<Frame[]>([]);
  const [index,setIndex]=useState(0);
  const [progress,setProgress]=useState("");
  const frame=frames[index], source=media[0];
  const [mode,setMode]=useState<"wall"|"free"|"pano">("wall");
  const [times,setTimes]=useState<number[]>([]);
  const [saving,setSaving]=useState(false);
  const [ready,setReady] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [draft,setDraft] = useState<SizedProjectInput>();
  const [tab,setTab] = useState<"depth"|"measure">("depth");
  const box = useRef<HTMLDivElement>(null);
  const resumeAt = useRef<number | null>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    let active = true;
    function checkAccount() { api.account().then(account => {
      if (active) setUser(account.mode === "local" || account.workspaces.some(w => w.id === account.active && w.role !== "viewer") ? "ready" : "login");
    }).catch(() => {if (active) setUser("error");}); }
    checkAccount();
    const refresh = () => { if (new URLSearchParams(location.search).get("guide") === "1") checkAccount(); };
    window.addEventListener("focus",refresh);
    return () => { active = false; controller.current?.abort(); window.removeEventListener("focus",refresh); };
  }, []);
  useEffect(()=>()=>media.forEach(m=>URL.revokeObjectURL(m.url)),[media]);
  useEffect(()=>()=>frames.forEach(f=>URL.revokeObjectURL(f.url)),[frames]);

  function choose(files:File[]) {
    if(!files.length)return;
    if(files.length>6 || (files.length>1 && files.some(f=>f.type.startsWith("video/")))){
      setError("사진은 6장까지, 영상은 하나씩 선택하세요.");return;
    }
    resumeAt.current=null;
    setTimes([]);setError(""); setReady(false); setFrames([]); setIndex(0); setDraft(undefined);
    setMedia(files.map(file=>({url:URL.createObjectURL(file), video:file.type.startsWith("video/"),file})));
  }
  async function scan(sequence=false) {
    const element=box.current?.querySelector("img, video");
    if(!element || busy || !source)return;
    const abort=new AbortController();
    controller.current=abort;
    setBusy(true); setError("");
    const results:Frame[]=[];
    const selected=sequence&&mode==="free"?times:[];
    const count=sequence?(selected.length||3):media.length;
    try {
      for(let i=0;i<count;i++){
        setProgress((i+1)+" / "+count+" 장면 분석 중…");
        const item=media[sequence?0:i];
        let input: HTMLVideoElement|HTMLImageElement;
        if(element instanceof HTMLVideoElement){
          if(sequence)await seek(element,selected[i]??element.duration*(i+.5)/count);
          input=element;
        }else{
          input=new Image(); input.src=item.url; await input.decode();
        }
        const {blob,aspect,pixels}=await frameOf(input);
        const angle=item.video?undefined:photoAngle(new Uint8Array(await item.file.slice(0,262144).arrayBuffer()),aspect);
        if(mode==="pano" && (media.length!==1||item.video||Math.abs(aspect-2)>.02))
          throw new Error("360° 모드는 가로가 세로의 두 배인 전방위 사진 한 장을 사용하세요.");
        const depth=mode==="pano"?[]:await api.estimateDepth(blob,abort.signal);
        abort.signal.throwIfAborted();
        const edges=wallDraft(depth,pixels,count>1);
        const outline=mode==="pano"?panoFloor(pixels,1.5):mode==="free"?visibleFloor(depth):[];
        results.push({outline,panoramaSrc:mode==="pano"?item.url:undefined,url:URL.createObjectURL(blob),depth,aspect,angle,edges,
          label:input instanceof HTMLVideoElement?input.currentTime.toFixed(1)+"초":"사진 "+(i+1),
          calibration:{points:cornersOf(edges),angle:String(angle??68),behind:"0"}});
      }
      setFrames(results);setIndex(0);setTab(count>1?"measure":"depth");
    } catch(e) {
      results.forEach(f=>URL.revokeObjectURL(f.url));
      if(!abort.signal.aborted)setError((results.length+1)+"번째 장면 · "+(e instanceof Error?e.message:"다른 장면으로 다시 시도하세요."));
    } finally {setBusy(false);}
  }
  const problem = () => {setReady(false); setError("이 파일은 재생할 수 없습니다. JPG·PNG 또는 브라우저에서 재생되는 MP4를 선택하세요.");};
  function showGuide(open: boolean) {
    setGuided(open);
    const url = new URL(location.href);
    if (open) url.searchParams.set("guide","1"); else url.searchParams.delete("guide");
    window.history.replaceState(null, "", url);
    window.scrollTo(0,0);
  }
  if (guided) return <CaptureGuide initial={source?.video ? source.file : undefined}
    back={() => showGuide(false)}
    useVideo={user === "ready" ? (file, positions) => {
      choose([file]); resumeAt.current=positions[0]; setMode("free"); setTimes(positions); showGuide(false);
    } : undefined}/>;
  const entry = <button type="button" className="guide-entry" disabled={busy || saving} onClick={()=>showGuide(true)}>
    <ScanLine size={17}/>{source?.video ? "이 영상 점검하기" : "촬영 가이드"} <ArrowRight size={15}/></button>;
  if (user === "loading") return <p role="status">워크스페이스 확인 중…</p>;
  if (user === "error") return <p role="alert">계정을 확인하지 못했습니다. <button onClick={() => location.reload()}>다시 확인</button></p>;
  if (user === "login") return <section className="gp-start-card capture">
    <h2>사진·영상으로 공간 초안 만들기</h2>
    <p>같은 벽을 찍은 사진 1~6장 또는 영상과 뒤쪽 벽의 실측 폭을 준비하세요.</p>
    {entry}
    <Link className="gp-button" href={"/account?next="+encodeURIComponent("/design/new?method=photo")}>로그인하고 편집 팀 선택 <ArrowRight size={17}/></Link>
  </section>;
  return <>
  {draft && <section className="capture">
    <button className="back-photo" onClick={() => setDraft(undefined)}>← 분석 장면으로 돌아가기</button>
    <p>추정한 깊이와 천장 높이를 실측값과 대조해 주세요. 사진 속 가구와 출입구는 따로 배치합니다.</p>
    <PublicProjectStart resume={false} measured={draft}/>
  </section>}
  <section className="gp-start-card capture" hidden={!!draft}>
    <header><h2>{frame ? "공간 초안 확인" : "사진·영상에서 시작"}</h2>
      <label className="choose-media"><ImagePlus size={18}/>{source ? "파일 변경" : "파일 선택"}
        <input type="file" multiple aria-describedby="capture-guide" accept="image/jpeg,image/png,image/webp,video/mp4,video/webm" disabled={busy||saving}
          onChange={e => {choose(Array.from(e.target.files??[])); e.target.value="";}}/>
      </label>
    </header>
    {!frame && <fieldset className="capture-modes" disabled={busy}>
      <legend>복원 방식</legend>
      {([["wall","직사각형"],["free","자유형"],["pano","360° 사진"]] as const).map(([key,name])=>
        <button type="button" key={key} aria-pressed={mode===key} onClick={()=>{setMode(key);setError("");}}>{name}</button>)}
    </fieldset>}
    <p id="capture-guide" hidden={!!frame}>{mode==="wall"?"같은 벽의 네 모서리가 보이는 사진 1~6장이나 영상 하나를 선택하세요.":mode==="free"?
      "바닥이 보이는 사진 1~6장이나 영상을 선택하세요. 이웃한 장면에 같은 바닥 지점 두 곳이 보이면 연결할 수 있어요.":
      "수평을 맞춘 2:1 전방위 사진 한 장을 선택하세요. 이 기기에서 바닥과 벽의 경계를 찾습니다."}</p>
    {!frame && mode !== "pano" && entry}
    <div ref={box} hidden={!!frame}>
      {!source ? <div className="capture-example"><img src="/design/hotel-banquet.jpg" alt="직사각형 연회장 실내 촬영 예시"/>
        <span>실내 사진 또는 영상 · JPG, PNG, WebP, MP4, WebM</span></div>
        : source.video ? <video key={source.url} controls={!busy} playsInline muted src={source.url}
            onLoadedMetadata={e=>{
              if (resumeAt.current !== null) {
                e.currentTarget.currentTime=resumeAt.current;
                resumeAt.current=null;
              }
            }} onLoadedData={e=>setReady(!e.currentTarget.seeking)}
            onSeeking={()=>setReady(false)} onSeeked={()=>setReady(true)} onError={problem}/>
          : <div className={media.length>1?"shot-grid":""}>{media.map((m,i)=><img key={m.url} src={m.url} alt={"분석할 실내 "+(i+1)} onLoad={()=>setReady(true)} onError={problem}/>)}</div>}
      {source?.video && mode==="free" && <div className="capture-actions">
        <button type="button" disabled={!ready||busy||times.length>=6} onClick={()=>{
          const t=box.current?.querySelector("video")?.currentTime;
          if(t==null)return;
          if(times.some(x=>Math.abs(x-t)<.1)){setError("이미 담은 시점입니다. 영상을 이동하세요.");return;}
          setTimes([...times,t]);setError("");
        }}>현재 시점 담기 ({times.length}/6)</button>
        {times.map(t=><button key={t} disabled={busy} onClick={()=>setTimes(times.filter(x=>x!==t))} aria-label={t.toFixed(1)+"초 제거"}>{t.toFixed(1)}초 ×</button>)}
      </div>}
      {source && <div className="capture-actions">
        <p>{mode==="pano"?"사진은 서버로 보내지 않습니다.":"선택한 장면만 서버에서 분석하며 원본은 보관하지 않습니다."}</p>
        <button type="button" disabled={!ready || busy} onClick={()=>scan()}><ScanLine size={18}/>{mode==="pano"?"360° 경계 찾기":source.video?"현재 장면 분석":media.length>1?media.length+"장 함께 분석":"장면 분석"}</button>
        {source.video && mode!=="pano" && <button type="button" disabled={!ready||busy} onClick={()=>scan(true)}>{mode==="free"&&times.length? "담은 "+times.length+"장면 분석":"영상 3장면 함께 분석"}</button>}
      </div>}
      {busy && <><p role="status">{progress}</p><progress aria-label="공간 깊이 분석 중"/></>}
    </div>
    {error && <p role="alert">{error}</p>}
    {frame && mode!=="wall" && <FreeCapture frames={frames} panorama={mode==="pano"} saving={saving} setSaving={setSaving}
      back={()=>{setFrames([]);setIndex(0);setError("");}}/>}
    {frame && mode==="wall" && <>
      <div className="capture-actions">
        <button type="button" onClick={()=>{ setFrames([]);setIndex(0); setError(""); }}>다른 장면 선택</button>
        <button type="button" onClick={()=>setTab(tab==="depth"?"measure":"depth")}>{tab==="depth"?"치수 맞추기":"입체로 보기"}<ArrowRight size={16}/></button>
      </div>
      {tab==="depth" && !draft && <>
        <DepthPreview src={frame.url} depth={frame.depth}/>
        <p>사진에 보이는 표면의 상대 깊이입니다. 가려진 부분과 방 전체의 길이는 측정할 수 없습니다.</p>
      </>}
      <div hidden={tab!=="measure"}>
        {frames.length>1 ? <MultiMeasure frames={frames} index={index} select={setIndex} video={source.video}
          confirm={size=>setDraft({...size,environment:"indoor",name:"여러 시점으로 만든 공간",venue_type:"other",request_id:crypto.randomUUID()})}/>
          : <WallMeasure src={frame.url} aspect={frame.aspect} edges={frame.edges} suggestedAngle={frame.angle}
          onConfirm={size=>setDraft({...size, environment:"indoor", name:"사진으로 만든 공간",
            venue_type:"other",request_id:crypto.randomUUID()})}/>}
      </div>
    </>}
  </section>
  </>;
}
