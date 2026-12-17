"use client";

import { Camera, Expand, X, ZoomIn, ZoomOut } from "lucide-react";
import Image from "next/image";
import { useEffect, useRef, useState, type ReactNode } from "react";
import "./render-viewer.css";

function RenderViewer({ src, alt, caption, onClose, children }: {
  src: string; alt: string; caption: string; onClose: () => void; children?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(false);
  const [failed, setFailed] = useState("");
  const [loaded, setLoaded] = useState("");

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    const el = frame.current;
    if (!el || !zoom || loaded !== src) return;
    el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
    el.scrollTop = (el.scrollHeight - el.clientHeight) / 2;
  }, [zoom, loaded, src]);

  return <dialog className="render-viewer" aria-label={caption} ref={dialog} onClose={onClose}
    onKeyDown={event => event.stopPropagation()}>
    {failed === src ? <div className="render-feedback" role="alert">
      이미지를 불러오지 못했습니다.
      <button type="button" onClick={() => setFailed("")}>다시 시도</button>
    </div> : <>
      {loaded !== src && <span className="render-feedback" role="status">이미지를 여는 중…</span>}
      <div className="render-frame" ref={frame} data-zoom={zoom} tabIndex={zoom ? 0 : -1}
        role="region" aria-label={zoom ? "확대 사진 · 스크롤로 이동" : "전체 사진"}>
        <img key={src} src={src} alt={alt} draggable={false}
          onLoad={() => setLoaded(src)} onError={() => setFailed(src)} />
      </div>
    </>}
    <div className="render-toolbar">
      <span aria-live="polite">{caption}</span>
      <button type="button" aria-label={zoom ? "전체 사진 보기" : "사진 확대"} disabled={loaded !== src}
        onClick={() => setZoom(!zoom)}>{zoom ? <ZoomOut /> : <ZoomIn />}</button>
      <form method="dialog"><button type="submit" aria-label="닫기" autoFocus><X /></button></form>
    </div>
    {children}
  </dialog>;
}

type View = "hall" | "terrace";

export function HotelRenders({ cm, disabled = false }: { cm: number; disabled?: boolean }) {
  const [view, setView] = useState<View | null>(null);
  const available = !disabled && cm >= 0 && cm <= 60 && cm % 10 === 0;

  useEffect(() => {
    function sync() {
      const value = new URLSearchParams(window.location.search).get("render");
      setView(value === "hall" || value === "terrace" ? value : null);
    }
    sync();
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);

  function show(value: View | null) {
    const url = new URL(window.location.href);
    if (value) url.searchParams.set("render", value);
    else url.searchParams.delete("render");
    window.history.replaceState(window.history.state, "", url);
    setView(value);
  }

  const hall = view === "hall";
  const layout = cm === 0 ? "기본 배치" : `두 번째 원탁 오른쪽 ${cm}cm`;
  return <>
    <button type="button" className="render-launch" disabled={!available} aria-haspopup="dialog"
      onClick={() => show("hall")}><Camera size={17} aria-hidden="true" />실사 렌더</button>
    {available && view && <RenderViewer onClose={() => show(null)}
      src={`/renders/hotel-banquet/${hall ? "hall-" + cm : "terrace"}.webp`}
      caption={hall ? "연회장 · " + layout : "테라스 리셉션"}
      alt={hall ? "호텔 연회장 원탁과 의자 배치 · " + layout : "테라스의 칵테일 테이블 배치"}>
      <div className="render-footer">
        <div className="render-views" role="group" aria-label="렌더 시점">
          <button type="button" aria-pressed={hall} onClick={() => show("hall")}>연회장</button>
          <button type="button" aria-pressed={!hall} onClick={() => show("terrace")}>테라스</button>
        </div>
        <small>마감·조명·테이블 장식은 연출 예시입니다.</small>
      </div>
    </RenderViewer>}
  </>;
}

const house = "/renders/modern-house.png";

export function HouseConcept() {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="render-house" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <Image unoptimized src={house} alt="" width={1672} height={941} />
      <span><small>AI 생성 외관 콘셉트</small>주택 외관 콘셉트</span>
      <Expand aria-hidden="true" />
    </button>
    {open && <RenderViewer src={house} caption="주택 외관 콘셉트 · AI 생성"
      alt="가로수 그림자가 드리운 흰색 2층 주택과 차고" onClose={() => setOpen(false)} />}
  </>;
}
