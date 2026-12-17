import { useEffect, useId, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { createGaussianRenderer } from "@/lib/gaussianRenderer";
import { stationScene, type Reconstruction } from "@/lib/reconstruction";
import type { Stop } from "@/lib/capturePath";
import base from "../capture.module.css";
import s from "./reconstruction.module.css";

export default function PathView({ model, path, position, move }: {
  model: Reconstruction; path: Stop[]; position: number; move: (position: number) => void;
}) {
  const stop = path[position];
  const { width, height } = model.stations[stop.index];
  const range = useId();
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ id: number; x: number; start: number } | null>(null);
  const [urls, setUrls] = useState<Map<Blob,string>>();
  const [compare, setCompare] = useState(false);
  const [rendered, setRendered] = useState<Stop>();
  const [error, setError] = useState("");
  const last = path.length - 1;

  useEffect(() => {
    const sources = new Map(path.map(p => [p.photo, URL.createObjectURL(p.photo)]));
    setUrls(sources);
    return () => sources.forEach(url => URL.revokeObjectURL(url));
  }, [path]);

  useEffect(() => {
    // Keep decoding local even for large uploads.
    for (const p of [position - 1, position + 1]) {
      const url = path[p] && urls?.get(path[p].photo);
      if (url) new Image().src = url;
    }
  }, [position, path, urls]);

  useEffect(() => {
    setRendered(undefined);
    setError("");
    if (!compare) return;
    const node = canvas.current!;
    const lost = () => setError("그래픽 연결이 끊겼습니다.");
    node.addEventListener("webglcontextlost", lost);
    let active = true;
    let renderer: ReturnType<typeof createGaussianRenderer> | undefined;
    // While scrubbing, show the exact photo immediately. Sort only at rest.
    const timer = window.setTimeout(async () => {
      try {
        const bitmap = await createImageBitmap(stop.photo);
        try {
          if (!active) return;
          const scene = stationScene(model, stop.index, stop.frame);
          renderer = createGaussianRenderer(node, scene.splats, scene.meta);
          renderer.setReference(bitmap);
          renderer.draw([0,0,0]);
          setRendered(stop);
        } finally { bitmap.close(); }
      } catch (e) {
        if (active) setError((e as Error).message);
      }
    }, 140);
    return () => {
      active = false;
      clearTimeout(timer);
      node.removeEventListener("webglcontextlost", lost);
      renderer?.dispose();
    };
  }, [model, stop, compare]);

  const show3D = compare && rendered === stop && !error;
  const url = urls?.get(stop.photo);
  return <>
    <div className={base.frame + " " + s.path} style={{ aspectRatio: width / height, width: `min(100%, var(--height) * ${width / height})` }}
      onPointerDown={e => {
        if (!last || !e.isPrimary || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { id: e.pointerId, x: e.clientX, start: position };
      }}
      onPointerMove={e => {
        const d = drag.current;
        if (d?.id !== e.pointerId) return;
        const steps = Math.round((d.x - e.clientX) / Math.max(20, e.currentTarget.clientWidth / 12));
        move(Math.max(0, Math.min(last, d.start + steps)));
      }}
      onLostPointerCapture={() => { drag.current = null; }}>
      {url && <img src={url} draggable={false} alt={`${stop.index + 1}번째 구간의 촬영 화면`} aria-hidden={show3D}/>}
      <canvas ref={canvas} width={width} height={height} aria-label="현재 촬영 위치의 3D 복원 결과"
        aria-hidden={!show3D} style={{ visibility: show3D ? "visible" : "hidden" }}/>
    </div>
    <div className={base.controls + " " + s.travel}>
      {last > 0 ? <>
        <div className={base.ends}>
          <button type="button" disabled={!position} onClick={() => move(position - 1)}><ChevronLeft size={17}/>이전</button>
          <label htmlFor={range}>촬영 위치　{position + 1} / {path.length}</label>
          <button type="button" disabled={position === last} onClick={() => move(position + 1)}>다음<ChevronRight size={17}/></button>
        </div>
        <input id={range} type="range" min={1} max={path.length} value={position + 1}
          onChange={e => move(e.currentTarget.valueAsNumber - 1)}/>
      </> : <p>구간별 대표 사진만 있는 파일입니다. 위에서 구간을 선택하세요.</p>}
      {model.count > 0 && <div className={base.tabs}>
        <button type="button" aria-pressed={!compare} onClick={() => setCompare(false)}>실제 촬영</button>
        <button type="button" aria-pressed={compare} onClick={() => setCompare(true)}>3D 복원</button>
      </div>}
      {error ? <p role="alert">{error} 촬영 사진을 표시합니다.</p> :
        compare ? <p>{show3D ? "같은 위치에서 복원한 3D 화면입니다." : "촬영 사진 위에 3D 화면을 준비하고 있어요."}</p> :
        last > 0 && <p>{position === last ? "마지막 위치예요. 오른쪽으로 밀어 돌아가세요." : "사진을 왼쪽으로 밀면 다음 위치로 이동해요."}</p>}
    </div>
  </>;
}
