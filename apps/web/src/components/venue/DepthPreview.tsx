"use client";

import { ChevronLeft, ChevronRight, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import "./depth-preview.css";

type Props = { depth: number[][]; src: string };
const travel = .075;
const relief = .55;

// Back-project each sample along its original camera ray. The network predicts
// relative inverse depth, so the bounded range here has no metric meaning.
function photoSurface(depth: number[][], aspect: number) {
  const h = depth.length, w = depth[0].length;
  const geometry = new THREE.PlaneGeometry(aspect, 1, w - 1, h - 1);
  const p = geometry.getAttribute("position");
  // The view only moves horizontally. Limit local disparity to less than a
  // grid cell at full travel to keep foreground edges from folding over.
  const slope = .72 / ((w - 1) * travel * relief);
  for (let row = 0; row < h; row++) {
    // Blend adjacent rows to keep thin chair legs and pendants continuous.
    const above = depth[Math.max(0, row - 1)];
    const below = depth[Math.min(h - 1, row + 1)];
    const values = depth[row].map((d, x) => (above[x] + 2 * d + below[x]) / 4);
    for (let x = 1; x < w; x++) values[x] = Math.min(values[x], values[x - 1] + slope);
    for (let x = w - 2; x >= 0; x--) values[x] = Math.min(values[x], values[x + 1] + slope);
    for (let x = 0; x < w; x++) {
      const i = row * w + x;
      const distance = 1 / (1 + relief * (values[x] - .5));
      p.setXYZ(i, p.getX(i) * distance, p.getY(i) * distance, -distance);
    }
  }
  return geometry;
}

export default function DepthPreview({ src, depth }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const draw = useRef<(() => void) | null>(null);
  const offset = useRef(0);
  const drag = useRef({ x: 0, width: 1, start: 0 });
  const [status, setStatus] = useState<"loading" | "ready" | "fallback" | "error">("loading");

  useEffect(() => {
    const el = canvas.current!;
    const photo = new Image();
    let dispose: (() => void) | undefined;
    setStatus("loading");
    offset.current = 0;
    photo.onerror = () => setStatus("error");
    photo.onload = () => {
      if (depth.length < 2 || depth[0].length < 2 || depth.some(row =>
        row.length !== depth[0].length || row.some(v => !Number.isFinite(v) || v < 0 || v > 1))) {
        setStatus("error");
        return;
      }
      const context = el.getContext("webgl2", { antialias: false });
      if (!context) { setStatus("fallback"); return; }
      const aspect = photo.naturalWidth / photo.naturalHeight;
      const renderer = new THREE.WebGLRenderer({ canvas: el, context });
      renderer.toneMapping = THREE.NeutralToneMapping;
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(2 * Math.atan(.5) * 180 / Math.PI, aspect, .1, 4);
      const texture = new THREE.Texture(photo);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.needsUpdate = true;
      const material = new THREE.MeshBasicMaterial({ map: texture, toneMapped: false });
      const geometry = photoSurface(depth, aspect);
      scene.add(new THREE.Mesh(geometry, material));
      // A slight crop while moving hides the uncaptured edges. At rest the
      // original frame is preserved. Render only on interaction or resize.
      let frame = 0;
      draw.current = () => {
        if (frame) return;
        frame = requestAnimationFrame(() => {
          frame = 0;
          const shift = travel * offset.current;
          camera.zoom = 1 / (1 - Math.abs(shift) * relief);
          camera.position.x = shift * aspect;
          camera.setViewOffset(aspect, 1, -shift * aspect * camera.zoom, 0, aspect, 1);
          renderer.render(scene, camera);
        });
      };
      const observer = new ResizeObserver(() => {
        const width = Math.floor(Math.min(1920, 1920 * aspect, photo.naturalWidth,
          Math.min(el.clientWidth, el.clientHeight * aspect) * Math.min(2, Math.max(1.5, devicePixelRatio))));
        if (!width) return;
        renderer.setSize(width, Math.max(1, Math.round(width / aspect)), false);
        draw.current?.();
      });
      observer.observe(el);
      el.style.aspectRatio = String(aspect);
      setStatus("ready");
      dispose = () => {
        observer.disconnect();
        cancelAnimationFrame(frame);
        draw.current = null;
        texture.dispose();
        geometry.dispose();
        material.dispose();
        renderer.dispose();
      };
    };
    photo.src = src;
    return () => {
      photo.onload = photo.onerror = null;
      dispose?.();
    };
  }, [src, depth]);

  function move(value: number) {
    offset.current = Math.max(-1, Math.min(1, value));
    draw.current?.();
  }

  return <figure className="depth-preview" aria-label="사진으로 추정한 상대 깊이">
    <div className="depth-preview__stage">
      <canvas ref={canvas} hidden={status !== "ready"} role="img" aria-label="사진의 가까운 곳과 먼 곳을 보여주는 입체 미리보기"
        onPointerDown={e => {
          if (!e.isPrimary || e.button !== 0) return;
          drag.current = { x: e.clientX, start: offset.current, width: e.currentTarget.clientWidth };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={e => {
          if (e.isPrimary && e.currentTarget.hasPointerCapture(e.pointerId)) {
            move(drag.current.start + 3 * (drag.current.x - e.clientX) / drag.current.width);
          }
        }} />
      {status === "fallback" && <img src={src} alt="선택한 원본 사진" />}
      {status === "loading" && <span role="status">입체 사진을 준비하고 있습니다.</span>}
      {status === "error" && <span role="alert">이 사진의 입체 미리보기를 만들 수 없습니다.</span>}
    </div>
    {status === "ready" && <figcaption>
      <span>좌우로 밀어 깊이 보기</span>
      <div role="group" aria-label="사진 시점">
        <button type="button" aria-label="왼쪽에서 보기" onClick={() => move(offset.current - .5)}><ChevronLeft /></button>
        <button type="button" aria-label="정면으로 돌아가기" onClick={() => move(0)}><RotateCcw /></button>
        <button type="button" aria-label="오른쪽에서 보기" onClick={() => move(offset.current + .5)}><ChevronRight /></button>
      </div>
    </figcaption>}
    {status === "fallback" && <figcaption>이 기기는 입체 보기를 지원하지 않아 원본을 표시합니다.</figcaption>}
  </figure>;
}
