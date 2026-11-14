"use client";

import { ChevronDown, Pause, Play, SkipBack, X } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";
import { cx } from "@/components/ui/Button";
import { DENSITY_NAMES } from "@/components/ui/Data";

export function CanvasOverlay({ position, padded, children, className }: { position: "tl" | "tr" | "tc" | "bl" | "br" | "bc"; padded?: boolean; children: ReactNode; className?: string }) {
  return <div className={cx("et-float", `et-float--${position}`, padded && "et-float--pad", className)}>{children}</div>;
}

export type HintItem = { keys: string[]; label: string };

/** 조작 힌트. 닫으면 ? 키로 다시 엽니다(여는 쪽은 호출하는 화면이 처리). */
export function ControlHint({ items, onClose }: { items: HintItem[]; onClose?: () => void }) {
  return (
    <div className="et-hint">
      {items.map((item) => (
        <span key={item.label}>
          {item.keys.map((key, index) => (
            <kbd key={`${index}-${key}`} className="et-kbd">
              {key}
            </kbd>
          ))}
          {item.label}
        </span>
      ))}
      {onClose && (
        <button type="button" className="et-toast__close et-hint__close" aria-label="조작 힌트 닫기 (? 키로 다시 열기)" onClick={onClose}>
          <X className="et-ico et-ico--sm" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

const RANGES = ["<0.5", "0.5–1", "1–2", "2–4", "≥4"];

export function DensityLegend({ collapsible = true, note }: { collapsible?: boolean; note?: ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <div className="et-legend">
      <div className="et-legend__title">
        {collapsible ? (
          <button type="button" className="et-legend__toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
            <ChevronDown className="et-ico et-ico--sm et-acc__chev" aria-hidden="true" style={{ transform: open ? undefined : "rotate(-90deg)" }} />
            혼잡도
          </button>
        ) : (
          <span>혼잡도</span>
        )}
        <span className="et-legend__rng">명/㎡</span>
      </div>
      {open && (
        <>
          {DENSITY_NAMES.map((name, i) => (
            <div key={name} className="et-legend__row">
              <span className={`et-legend__sw d${i + 1}`} aria-hidden="true" />
              <span>
                {i + 1} {name}
              </span>
              <span className="et-legend__rng">{RANGES[i]}</span>
            </div>
          ))}
          {note && <p className="et-legend__note">{note}</p>}
        </>
      )}
    </div>
  );
}

/** 재생 바: 처음으로 · 재생/일시정지 · 시각 · 타임라인(최대 혼잡 눈금) · 배속. */
export function PlaybackBar({
  time,
  end,
  progress,
  playing,
  onToggle,
  onRestart,
  onSeek,
  speed,
  speeds,
  onSpeed,
  peakAt,
  ticks,
}: {
  time: string;
  end: string;
  progress: number;
  playing: boolean;
  onToggle: () => void;
  onRestart: () => void;
  onSeek: (fraction: number) => void;
  speed: number;
  speeds: number[];
  onSpeed: (speed: number) => void;
  peakAt?: number | null;
  ticks: string[];
}) {
  const percent = `${Math.min(100, Math.max(0, progress * 100))}%`;
  return (
    <div className="et-play">
      <button type="button" className="et-btn et-btn--icon et-btn--sm" aria-label="처음으로" onClick={onRestart}>
        <SkipBack className="et-ico" aria-hidden="true" />
      </button>
      <button type="button" className="et-play__btn" aria-label={playing ? "일시정지 (Space)" : "재생 (Space)"} onClick={onToggle}>
        {playing ? <Pause className="et-ico" aria-hidden="true" /> : <Play className="et-ico" aria-hidden="true" />}
      </button>
      <span className="et-time">
        {time} <small>/ {end}</small>
      </span>
      <div className="et-scrub">
        <div className="et-scrub__track">
          <div className="et-scrub__done" style={{ width: percent }} />
          {peakAt != null && <i className="et-scrub__mark" style={{ left: `${peakAt * 100}%` }} title="최대 혼잡 시각" />}
          <div className="et-scrub__thumb" style={{ left: percent }} />
          <div className="et-scrub__ticks" aria-hidden="true">
            {ticks.map((tick, i) => (
              <span key={i}>{tick}</span>
            ))}
          </div>
        </div>
        <input
          className="et-scrub__input"
          type="range"
          min={0}
          max={1000}
          value={Math.round(progress * 1000)}
          aria-label="재생 위치"
          onChange={(event) => onSeek(Number(event.target.value) / 1000)}
        />
      </div>
      <select className="et-select et-select--sm" style={{ width: 84 }} value={speed} aria-label="배속" onChange={(event) => onSpeed(Number(event.target.value))}>
        {speeds.map((s) => (
          <option key={s} value={s}>
            {s}×
          </option>
        ))}
      </select>
    </div>
  );
}
