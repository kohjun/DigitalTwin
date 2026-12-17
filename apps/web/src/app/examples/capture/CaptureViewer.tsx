"use client";

import { SITE_NAME } from "@/lib/brand";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowLeftRight, RotateCcw, FolderOpen } from "lucide-react";
import { cameraOffset, decodeScene, maxSceneBytes } from "@/lib/gaussianScene";
import { createGaussianRenderer } from "@/lib/gaussianRenderer";
import styles from "./capture.module.css";

type Scene = ReturnType<typeof decodeScene>;

export function View({ scene }: { scene: Scene }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ id: number; x: number; value: number } | null>(null);
  const target = useRef(0);
  const redraw = useRef<() => void>(() => {});
  const [value, setValue] = useState(0);
  const [photo, setPhoto] = useState("");
  const [original, setOriginal] = useState(false);
  const [error, setError] = useState("");
  const { meta } = scene;

  function move(next: number) {
    target.current = Math.round(Math.min(100, Math.max(-100, next)));
    setValue(target.current);
    redraw.current();
  }

  useEffect(() => {
    const node = canvas.current!;
    const url = URL.createObjectURL(scene.photo);
    let active = true;
    setPhoto(url);
    let renderer: ReturnType<typeof createGaussianRenderer> | undefined;
    let frame = 0;
    let current = 0;
    let previous = 0;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    function draw(time: number) {
      frame = 0;
      const diff = target.current - current;
      const dt = Math.min(48, time - previous);
      previous = time;
      current = reduced.matches || Math.abs(diff) < 0.15 ? target.current : current + diff * (1 - Math.exp(-dt / 55));
      try {
        renderer?.draw(cameraOffset(meta, current), current !== target.current);
        if (current !== target.current) frame = requestAnimationFrame(draw);
      } catch (e) { setError((e as Error).message); }
    }
    const lost = () => setError("그래픽 연결이 끊겼습니다. 페이지를 다시 열어 주세요.");
    node.addEventListener("webglcontextlost", lost);
    try {
      renderer = createGaussianRenderer(node, scene.splats, meta);
      renderer.draw([0, 0, 0]);
      redraw.current = () => { if (!frame) frame = requestAnimationFrame(draw); };
      createImageBitmap(scene.photo).then(bitmap => {
        try {
          if (active) {
            renderer?.setReference(bitmap);
            redraw.current();
          }
        } finally { bitmap.close(); }
      }).catch(() => { if (active) setError("촬영 원본을 읽을 수 없습니다."); });
    } catch (e) { setError((e as Error).message); }
    return () => {
      cancelAnimationFrame(frame);
      active = false;
      node.removeEventListener("webglcontextlost", lost);
      renderer?.dispose();
      URL.revokeObjectURL(url);
    };
  }, [meta, scene]);

  const still = original || !!error;
  return <>
    <div className={styles.frame} style={{ aspectRatio: meta.width / meta.height, width: `min(100%, var(--height) * ${meta.width / meta.height})` }}>
      <canvas ref={canvas} width={meta.width} height={meta.height} aria-label="촬영 경로를 따라 움직이는 입체 공간"
        style={{ visibility: still ? "hidden" : "visible" }}
        onPointerDown={e => {
          if (!e.isPrimary || e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { id: e.pointerId, x: e.clientX, value: target.current };
        }}
        onPointerMove={e => {
          const start = drag.current;
          if (start?.id === e.pointerId) move(start.value + (e.clientX - start.x) * 200 / e.currentTarget.clientWidth);
        }}
        onLostPointerCapture={() => { drag.current = null; }}
      />
      {still && photo && <img src={photo} alt="기준 위치에서 촬영한 원본 프레임" />}
    </div>
    <div className={styles.controls}>
      {error ? <p role="alert">{error} 촬영 원본을 표시합니다.</p> : <>
        <div className={styles.tabs}>
          <button aria-pressed={!original} onClick={() => setOriginal(false)}>입체 보기</button>
          <button aria-pressed={original} onClick={() => setOriginal(true)}>촬영 원본</button>
        </div>
        <p><ArrowLeftRight size={17} aria-hidden />{original ? "기준 위치에서 촬영한 한 장면입니다." : "화면을 좌우로 밀어 시점을 옮겨 보세요."}</p>
        <input type="range" min={-100} max={100} value={original ? 0 : value} disabled={original}
          aria-label="촬영 경로 시점" aria-valuetext={value === 0 || original ? "기준 위치" : (value < 0 ? "시작 쪽 " : "끝 쪽 ") + Math.abs(value) + "%"}
          onChange={e => move(e.currentTarget.valueAsNumber)} />
        <div className={styles.ends}><span>시작</span>
          <button onClick={() => { setOriginal(false); move(0); }}><RotateCcw size={15} aria-hidden />기준 위치</button>
          <span>끝</span>
        </div>
      </>}
    </div>
  </>;
}

export default function CaptureViewer({ joinus }: { joinus: boolean }) {
  const [scene, setScene] = useState<Scene>();
  const [error, setError] = useState("");
  const [file, setFile] = useState<File>();
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!file && !joinus) return;
    let active = true;
    async function load() {
      setError("");
      setScene(undefined);
      if (file && file.size > maxSceneBytes) throw new Error("96MB 이하의 공간 파일을 선택해 주세요.");
      const source = file ?? await fetch("/examples/capture/local");
      if (source instanceof Response && (!source.ok || source.status === 204)) throw new Error("이 기기에 준비된 조인어스 모델이 없습니다.");
      const buffer = await source.arrayBuffer();
      if (active) setScene(decodeScene(buffer));
    }
    load().catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [file, joinus]);

  return <main className={styles.page}>
    <header>
      <Link href={joinus ? "/cases/joinus" : "/examples"}><ArrowLeft size={18} />{joinus ? "조인어스" : "예제"}</Link>
      <button onClick={() => input.current?.click()}><FolderOpen size={17} />파일 열기</button>
      <input hidden ref={input} type="file" accept=".gscene" onChange={e => {
        const next = e.target.files?.[0];
        if (next) setFile(next);
        e.target.value = "";
      }} />
    </header>
    <section>
      <div className={styles.heading}>
        <small>{SITE_NAME}　/　실촬영 공간</small>
        <Link href={joinus ? "/examples/capture/reconstruction?scene=joinus" : "/examples/capture/reconstruction"}>여러 구간 둘러보기 →</Link>
        <h1>{file ? file.name.replace(/\.gscene$/i, "") : joinus ? "조인어스 파티룸" : "내 공간 둘러보기"}</h1>
        {joinus && !file && <span>메인 홀 · 테이블 사이 통로</span>}
      </div>
      {scene ? <View scene={scene} /> : <div className={styles.notice}>
        {error ? <p role="alert">{error}</p> : joinus || file ? <p role="status">공간을 불러오고 있어요…</p> : null}
        {(!joinus && !file || error) && <><p>기기에서 .gscene 파일을 열어 주세요. 파일은 이 브라우저에서만 처리됩니다.</p>
          <Link href="/design/new?method=photo&guide=1">공간 촬영 가이드 열기</Link></>}
      </div>}
    </section>
  </main>;
}
