"use client";

import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from "lucide-react";
import { useEffect, useRef } from "react";

export type TravelDirection = "forward" | "back" | "left" | "right";
const controls = [
  ["forward", "앞으로 이동", ArrowUp], ["left", "왼쪽으로 이동", ArrowLeft],
  ["back", "뒤로 이동", ArrowDown], ["right", "오른쪽으로 이동", ArrowRight],
] as const;

export function TouchMovement({ active }: { active: Map<number, TravelDirection> }) {
  const pulse = useRef<number | undefined>(undefined);
  useEffect(() => {
    const clear = () => { active.clear(); window.clearTimeout(pulse.current); };
    window.addEventListener("blur", clear);
    document.addEventListener("visibilitychange", clear);
    return () => {
      clear();
      window.removeEventListener("blur", clear);
      document.removeEventListener("visibilitychange", clear);
    };
  }, [active]);
  return <div className="wt-touch-pad" role="group" aria-label="공간 이동">
    {controls.map(([direction, label, Icon]) => <button key={direction} type="button" aria-label={label}
      className={`wt-travel-${direction}`}
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); active.set(e.pointerId, direction); }}
      onLostPointerCapture={(e) => active.delete(e.pointerId)}
      onPointerUp={(e) => active.delete(e.pointerId)}
      onPointerCancel={(e) => active.delete(e.pointerId)}
      onClick={(e) => {
        if (e.detail !== 0) return;
        window.clearTimeout(pulse.current);
        active.set(-1, direction);
        pulse.current = window.setTimeout(() => active.delete(-1), 200);
      }}><Icon aria-hidden="true" size={21} /></button>)}
  </div>;
}
