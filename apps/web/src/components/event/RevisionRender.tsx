"use client";

import { SITE_NAME } from "@/lib/brand";
import { Camera, ChevronLeft, ChevronRight, Download, RefreshCw, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { api, ApiError, type LayoutRenderState } from "@/lib/api";
import "./revision-render.css";
import Panorama from "./Panorama";

type Snapshot = { layoutId: string; revision: number; stops: string[] };

export default function RevisionRender({ layoutId, revision, stops, disabled }: Snapshot & { disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [panorama, setPanorama] = useState(false);
  return <>
    <button type="button" className="appearance-open" disabled={disabled} aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <Camera size={17} aria-hidden="true" /> 렌더
    </button>
    {open && <RenderDialog key={String(panorama)} panorama={panorama} change={setPanorama}
      layoutId={layoutId} revision={revision} stops={stops} onClose={() => setOpen(false)} />}
  </>;
}

function RenderDialog({ layoutId, revision, stops, onClose, panorama, change }: Snapshot & {
  onClose: () => void; panorama: boolean; change: (value: boolean) => void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [stop,setStop]=useState(0);
  const [starting,setStarting]=useState(false);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const route=panorama && stops.length>1;
  return <dialog ref={dialog} className="revision-render" aria-labelledby={id} onClose={onClose}>
    <header>
      <h1 id={id}>공간 렌더 <small>배치 r{revision}</small></h1>
      <form method="dialog"><button type="submit" aria-label="닫기" autoFocus><X size={20} aria-hidden="true" /></button></form>
    </header>
    <div className="revision-modes" role="group" aria-label="렌더 형식">
      <button type="button" aria-pressed={!panorama} disabled={starting} onClick={() => change(false)}>사진</button>
      <button type="button" aria-pressed={panorama} disabled={starting} onClick={() => change(true)}>360° 파노라마</button>
    </div>
    {route && <nav className="render-route" aria-label="투어 지점 이동">
      <button type="button" aria-label="이전 지점" disabled={starting} onClick={()=>setStop((stop+stops.length-1)%stops.length)}><ChevronLeft size={19}/></button>
      <select aria-label="투어 지점" value={stop} disabled={starting} onChange={e=>setStop(+e.target.value)}>
        {stops.map((name,i)=><option key={i} value={i}>{i+1} / {stops.length} · {name}</option>)}
      </select>
      <button type="button" aria-label="다음 지점" disabled={starting} onClick={()=>setStop((stop+1)%stops.length)}><ChevronRight size={19}/></button>
    </nav>}
    <RenderPoint key={stop} {...{layoutId,revision,panorama,stop,stops,starting,setStarting}}/>
  </dialog>;
}

function RenderPoint({layoutId,revision,panorama,stop,stops,starting,setStarting}:Snapshot & {
  panorama:boolean;stop:number;starting:boolean;setStarting:(value:boolean)=>void;
}) {
  const [result, setResult] = useState<LayoutRenderState>();
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const status = result?.status;
  const image = api.layoutRenderImage(layoutId, revision, panorama,stop);

  useEffect(() => {
    if (starting || error || (status && status !== "running")) return;
    let active = true;
    let timer: number | undefined;
    let reading = false;
    async function refresh() {
      window.clearTimeout(timer);
      if (document.hidden || reading || !active) return;
      reading = true;
      try {
        const state = await api.layoutRenderStatus(layoutId, revision, undefined, panorama,stop);
        if (!active) return;
        setResult(state);
        if (state.status === "running" && status === "running" && !document.hidden) {
          timer = window.setTimeout(refresh, 3000);
        }
      } catch (cause) {
        if (active) setError(cause instanceof ApiError ? cause.message : "렌더 상태를 확인하지 못했습니다.");
      } finally {
        reading = false;
      }
    }
    // A modal can be mounted and immediately discarded by React in development.
    timer = window.setTimeout(refresh, status === "running" ? 3000 : 0);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [layoutId, revision, status, error, starting, panorama,stop]);

  // Starting a GPU job is always an explicit action, separate from status reads and retries.
  async function start() {
    setLoaded(false);
    setStarting(true);
    try {
      setResult(await api.startLayoutRender(layoutId, revision, panorama,stop));
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "렌더 요청을 확인하지 못했습니다.");
    } finally {
      setStarting(false);
    }
  }

  return <div className="render-point" data-ready={status==="ready"&&!error}>
    {result?.legacy && status !== "ready" && <a href={image} download={`${SITE_NAME}-r${revision}-original.jpg`}>기존 이미지 저장</a>}
    {error || status === "unavailable" ? <div className="revision-action">
      <p role="alert">{error || result?.detail || "현재 이 배치의 렌더를 사용할 수 없습니다."}</p>
      <button type="button" onClick={() => { setError(""); setResult(undefined); setLoaded(false); }}>
        <RefreshCw size={16} aria-hidden="true" /> 상태 다시 확인
      </button>
    </div> : starting || !status || status === "running" ? <div className="revision-action" role="status">
      <progress aria-label="렌더 처리 중" />
      <p>{starting ? "렌더를 요청하고 있습니다." : status === "running"
        ? "이미지를 만들고 있습니다. 창을 닫아도 작업은 계속됩니다." : "저장된 렌더를 확인하고 있습니다."}</p>
    </div> : status === "ready" ? <>
      {!loaded && <p role="status">이미지를 불러오고 있습니다.</p>}
      {panorama ? <Panorama src={image} photoName={`${SITE_NAME}-r${revision}-view-${stop+1}.jpg`} onLoad={() => setLoaded(true)} onError={() => setError("360° 이미지를 열지 못했습니다.")}/>
        : <img src={image} alt={`배치 r${revision}의 공간 렌더`} onLoad={() => setLoaded(true)}
          onError={() => setError("렌더 이미지를 불러오지 못했습니다.")} />}
      {loaded && <footer>
        {result?.legacy ? <button type="button" onClick={start}><RefreshCw size={16} aria-hidden="true"/>새 품질로 렌더</button>
          : <small>{panorama && stops.length>1 && "공유 링크에는 첫 지점만 포함됩니다. "}조명과 외부 배경은 연출 예시입니다.</small>}
        <a href={image} download={`${SITE_NAME}-r${revision}${panorama ? "-360-"+(stop+1) : ""}.jpg`}>
        <Download size={17} aria-hidden="true" /> {panorama?"360° 원본":"JPG 저장"}
      </a></footer>}
    </> : <div className="revision-action">
      {status === "failed" ? <p role="alert">{result?.detail || "렌더링을 완료하지 못했습니다."}</p>
        : <p>{panorama ? "선택한 지점의 360° 이미지를 만듭니다. 지점이 없으면 걷기 시작 위치를 사용합니다." : "저장한 가구 배치와 마감으로 공간 이미지를 만듭니다."}</p>}
      <button type="button" onClick={start}><Camera size={17} aria-hidden="true" /> {status === "failed" ? "다시 렌더" : "렌더 시작"}</button>
    </div>}
  </div>;
}
