"use client";

import { ChevronLeft, ChevronRight, Minus, Plus, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import "./panorama.css";

export type Pose = { yaw: number; pitch: number; lens: number };
type Props = {
  initial?: Pose;
  onFrame?: (camera: THREE.PerspectiveCamera, pose: Pose) => void;
  onReady?: () => void;
  src: string; onLoad?: () => void; onError?: () => void; heading?:number; shift?:number; photoName?:string };
const lenses = [.8, 1, 1.25, 1.6, 2];
const standard = 1;

export default function Panorama(props: Props) {
  return <Viewer key={props.src} {...props}/>;
}

function Viewer({ initial, onFrame, onReady, src, onLoad, onError, heading=0, shift=.16, photoName }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const move = useRef<(dx?: number, dy?: number) => void>(() => {});
  const adjust = useRef<(level: number) => void>(() => {});
  const pixelAngle = useRef(0);
  const exportPhoto=useRef<()=>void>(()=>{});
  const [exportError,setExportError]=useState(false);
  const [lens, setLens] = useState(initial?.lens ?? standard);
  const callbacks = useRef({onFrame,onReady});
  useEffect(() => { callbacks.current={onFrame,onReady}; }, [onFrame,onReady]);
  const zoom = (step: number) => setLens(n => Math.max(0, Math.min(lenses.length - 1, n + step)));
  function reset() { setLens(standard); move.current(); }
  const drag = useRef<{ x: number; y: number } | null>(null);
  const [photo, setPhoto] = useState<HTMLImageElement>();
  const [fallback, setFallback] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const el = canvas.current;
    if (!photo || !el) return;
    const context = el.getContext("webgl2", { antialias: false });
    if (!context) { setFallback(true); callbacks.current.onReady?.(); return; }
    const renderer = new THREE.WebGLRenderer({ canvas: el, context, antialias: false });
    renderer.toneMapping = THREE.NeutralToneMapping;
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(68, 1, .1, 10);
    const texture = new THREE.Texture(photo);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.needsUpdate = true;
    // Wrap the panorama seam when sampling near the back of the sphere.
    texture.wrapS = THREE.RepeatWrapping;
    const geometry = new THREE.SphereGeometry(5, 80, 48);
    geometry.scale(-1, 1, 1);
    // The JPEG already contains the final lighting and display transform.
    const material = new THREE.MeshBasicMaterial({ map: texture, toneMapped: false });
    scene.add(new THREE.Mesh(geometry, material));

    camera.zoom = lenses[initial?.lens ?? standard];
    let yaw = initial?.yaw ?? heading, pitch = initial?.pitch ?? 0, pending = 0;
    let first = true;
    exportPhoto.current=()=>{
      // Capture the current lens, independent of the editor's thumbnail size.
      // Keep the higher resolution buffer only until the JPEG snapshot is queued.
      setExportError(false);
      const w=el.clientWidth,h=el.clientHeight;
      if(!w||!h)return;
      try {
        renderer.setPixelRatio(2048/Math.max(w,h));
        renderer.setSize(w,h,false);
        renderer.render(scene,camera);
        el.toBlob(blob=>{
          if(!blob){setExportError(true);return;}
          const url=URL.createObjectURL(blob),a=document.createElement("a");
          a.href=url;a.download=photoName||"photo.jpg";a.click();
          window.setTimeout(()=>URL.revokeObjectURL(url),30000);
        },"image/jpeg",.96);
      }catch{setExportError(true);}
      finally {
        renderer.setPixelRatio(Math.min(window.devicePixelRatio,1.75));
        renderer.setSize(w,h,false);
        schedule();
      }
    };
    function draw() {
      pending = 0;
      // Inverting the sphere maps the centre of the photograph to -X.
      camera.lookAt(-Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.sin(yaw) * Math.cos(pitch));
      renderer.render(scene, camera);
      callbacks.current.onFrame?.(camera, {yaw,pitch,lens:lenses.indexOf(camera.zoom)});
      if (first) { first=false; callbacks.current.onReady?.(); }
    }
    function schedule() {
      if (!pending) pending = requestAnimationFrame(draw);
    }
    move.current = (dx, dy = 0) => {
      if (dx == null) { yaw = heading; pitch = 0; }
      else {
        yaw = (yaw + dx) % (2 * Math.PI);
        pitch = THREE.MathUtils.clamp(pitch + dy, -1.51, 1.51);
      }
      schedule();
    };
    function frame() {
      if (!el) return;
      const w = el.clientWidth, h = el.clientHeight;
      if (!w || !h) return;
      // Bound both axes on tall phones and wide desktops. Shift the picture
      // down with an off-axis frustum so upright walls stay parallel at rest.
      const half = Math.min(Math.tan(34 * Math.PI / 180), Math.tan(39 * Math.PI / 180) * h / w);
      camera.fov = Math.atan(half) * 360 / Math.PI;
      camera.setViewOffset(w, h, 0, Math.min(h * .32, w * shift), w, h);
      pixelAngle.current = 2 * half / (camera.zoom * h);
      schedule();
    }
    adjust.current = level => {
      camera.zoom = lenses[level];
      frame();
    };
    const resize = new ResizeObserver(() => {
      const w = el.clientWidth, h = el.clientHeight;
      if (!w || !h) return;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
      renderer.setSize(w, h, false);
      frame();
    });
    resize.observe(el);
    el.addEventListener("webglcontextrestored", schedule);
    return () => {
      el.removeEventListener("webglcontextrestored", schedule);
      resize.disconnect();
      exportPhoto.current=()=>{};
      cancelAnimationFrame(pending);
      move.current = () => {};
      adjust.current = () => {};
      geometry.dispose();
      material.dispose();
      texture.dispose();
      renderer.dispose();
    };
  }, [photo,heading,photoName,shift,initial]);
  useEffect(() => { adjust.current(lens); }, [lens]);

  return <div className="gp-panorama">
    {!photoName&&<small className="gp-panorama-caption">조명과 외부 배경은 연출 예시입니다.</small>}
    {/* The decoded picture doubles as a flat fallback on devices without WebGL. */}
    <img src={src} alt="360도 파노라마 원본" hidden={!fallback} onLoad={e => {
      setPhoto(e.currentTarget);
      onLoad?.();
    }} onError={() => { setFailed(true); onError?.(); }}/>
    {failed ? <p role="alert">파노라마를 불러오지 못했습니다.</p>
      : fallback ? <p>이 기기에서는 파노라마를 펼친 이미지로 표시합니다.</p>
      : <>
        <canvas ref={canvas} tabIndex={0} role="group" aria-label="360도 둘러보기. 드래그 또는 방향키로 이동하고 더하기와 빼기로 확대·축소합니다. Home 키로 처음 구도로 돌아갑니다."
          onPointerDown={e => {
            if (!e.isPrimary || e.button !== 0) return;
            e.currentTarget.focus({ preventScroll: true });
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { x: e.clientX, y: e.clientY };
          }}
          onPointerMove={e => {
            if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
            const k = pixelAngle.current;
            move.current((drag.current.x - e.clientX) * k, (e.clientY - drag.current.y) * k);
            drag.current = { x: e.clientX, y: e.clientY };
          }}
          onLostPointerCapture={() => { drag.current = null; }}
          onKeyDown={e => {
            if (e.altKey || e.metaKey || e.ctrlKey) return;
            switch (e.key) {
              case "ArrowLeft": move.current(-.18); break;
              case "ArrowRight": move.current(.18); break;
              case "ArrowUp": move.current(0, .14); break;
              case "ArrowDown": move.current(0, -.14); break;
              case "+": case "=": zoom(1); break;
              case "-": zoom(-1); break;
              case "Home": reset(); break;
              default: return;
            }
            e.preventDefault();
            e.stopPropagation();
          }}/>
        {photo && <div className="gp-panorama-controls" role="group" aria-label="파노라마 시점">
          <button type="button" aria-label="왼쪽 보기" onClick={() => move.current(-Math.PI/6/lenses[lens])}><ChevronLeft aria-hidden="true" size={20}/></button>
          <button type="button" aria-label="파노라마 축소" disabled={lens===0} onClick={() => zoom(-1)}><Minus aria-hidden="true" size={18}/></button>
          <button type="button" aria-label="처음 방향과 배율로 돌아가기" onClick={reset}><RotateCcw aria-hidden="true" size={16}/><span aria-live="polite">{Math.round(lenses[lens]*100)}%</span></button>
          <button type="button" aria-label="파노라마 확대" disabled={lens===lenses.length-1} onClick={() => zoom(1)}><Plus aria-hidden="true" size={18}/></button>
          <button type="button" aria-label="오른쪽 보기" onClick={() => move.current(Math.PI/6/lenses[lens])}><ChevronRight aria-hidden="true" size={20}/></button>
        </div>}
        {photo&&photoName&&<button type="button" className="pano-save" onClick={()=>exportPhoto.current()}>현재 구도 저장</button>}
        {exportError&&<p role="alert">사진을 저장할 수 없습니다. 다시 시도하세요.</p>}
      </>}
  </div>;
}
