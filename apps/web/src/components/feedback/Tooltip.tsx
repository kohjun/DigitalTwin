"use client";

import { cloneElement, isValidElement, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { createPortal } from "react-dom";

const HOVER_DELAY_MS = 300;
const GAP = 8;

/**
 * 호버 300ms 뒤, 키보드 포커스는 바로 열립니다. Esc로 닫힙니다.
 * 스크롤 영역에 잘리지 않도록 body에 고정 위치로 그리고, 위가 모자라면 아래로 뒤집습니다.
 */
export function Tooltip({ content, children }: { content: ReactNode; children: ReactNode }) {
  const id = useId();
  const anchor = useRef<HTMLSpanElement>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{ left: number; top: number; below: boolean } | null>(null);

  const show = useCallback((delay: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(true), delay);
  }, []);
  const hide = useCallback(() => {
    window.clearTimeout(timer.current);
    setOpen(false);
    setPlace(null);
  }, []);

  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && hide();
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", hide, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", hide, true);
    };
  }, [open, hide]);

  useLayoutEffect(() => {
    if (!open || !anchor.current || !bubble.current) return;
    const target = anchor.current.getBoundingClientRect();
    const box = bubble.current.getBoundingClientRect();
    const below = target.top - box.height - GAP < 4;
    const left = Math.min(Math.max(4, target.left + target.width / 2 - box.width / 2), window.innerWidth - box.width - 4);
    setPlace({ left, top: below ? target.bottom + GAP : target.top - box.height - GAP, below });
  }, [open]);

  const trigger = isValidElement(children)
    ? cloneElement(children as ReactElement<{ "aria-describedby"?: string }>, { "aria-describedby": open ? id : undefined })
    : children;

  return (
    <span
      ref={anchor}
      className="et-tip"
      onMouseEnter={() => show(HOVER_DELAY_MS)}
      onMouseLeave={hide}
      onFocus={() => show(0)}
      onBlur={hide}
    >
      {trigger}
      {open &&
        createPortal(
          <div
            ref={bubble}
            id={id}
            role="tooltip"
            className={`et-tip__bubble et-tip__bubble--fixed${place?.below ? " et-tip__bubble--below" : ""}`}
            style={{ left: place?.left ?? -9999, top: place?.top ?? -9999 }}
          >
            {content}
          </div>,
          document.body,
        )}
    </span>
  );
}

/** 점선 밑줄 용어. 정의는 툴팁으로 보여 주되 중요한 내용은 화면에도 따로 씁니다. */
export function Term({ definition, children }: { definition: ReactNode; children: ReactNode }) {
  return (
    <Tooltip content={definition}>
      <span className="et-term" tabIndex={0}>
        {children}
      </span>
    </Tooltip>
  );
}

/** 표 머리 등에 붙이는 물음표 아이콘 버튼. */
export function HelpTip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip content={children}>
      <button type="button" className="et-help-ico" aria-label={`${label} 설명`}>
        <svg className="et-ico et-ico--sm" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="10" />
          <path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3" />
          <path d="M12 17h.01" />
        </svg>
      </button>
    </Tooltip>
  );
}
