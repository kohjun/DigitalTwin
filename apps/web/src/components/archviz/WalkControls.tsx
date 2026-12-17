import { useEffect, useRef } from "react";
import { attachKeyboard, pressed } from "../walkthrough/input";
import { TouchMovement } from "../walkthrough/TouchMovement";
import WalkMinimap from "./WalkMinimap";
import { goToSpot, turn, type Walker } from "./walk-map";
import type { Source } from "./World";

type Controls = { walker: Walker; request: () => void };

export function WalkControls({ walker, source, request }: Controls & { source?: Source }) {
  const drag = useRef<{id: number; x: number; y: number} | null>(null);
  const pulse = useRef<number | undefined>(undefined);
  useEffect(() => {
    const detach = attachKeyboard();
    const stop = () => {
      pressed.clear();
      walker.touch.clear();
      drag.current = null;
      window.clearTimeout(pulse.current);
    };
    window.addEventListener("keydown", request);
    window.addEventListener("blur", stop);
    document.addEventListener("visibilitychange", stop);
    return () => {
      window.removeEventListener("keydown", request);
      window.removeEventListener("blur", stop);
      document.removeEventListener("visibilitychange", stop);
      detach();
      stop();
    };
  }, [walker, request]);

  return <>
    <div className="av-look" aria-hidden="true"
      onPointerDown={e => {
        if (drag.current || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = {id:e.pointerId, x:e.clientX, y:e.clientY};
      }}
      onPointerMove={e => {
        const from = drag.current;
        if (!from || from.id !== e.pointerId) return;
        const k = 2.6 / Math.max(300, Math.min(780, e.currentTarget.clientWidth));
        turn(walker,(e.clientX-from.x)*k,(e.clientY-from.y)*k);
        from.x=e.clientX;
        from.y=e.clientY;
        request();
      }}
      onLostPointerCapture={e => {if (drag.current?.id === e.pointerId) drag.current = null;}}/>
    <div className="av-pad" onClick={request} onPointerDown={e => {
      // Preserve a short tap even if both events arrive between rendered frames.
      const direction = walker.touch.get(e.pointerId);
      if (!direction) return;
      window.clearTimeout(pulse.current);
      walker.touch.set(-2,direction);
      pulse.current = window.setTimeout(()=>walker.touch.delete(-2),135);
      request();
    }}>
      <TouchMovement active={walker.touch}/>
    </div>
    <WalkMinimap source={source} walker={walker}/>
  </>;
}

export function WalkPlaces({ walker, request, onJump }: Controls & {onJump?:()=>void}) {
  return <footer className="av-places">
    <div className={walker.map.spots.length>4?"av-many-places":undefined} role="group" aria-label="지정한 위치에서 둘러보기">
      {walker.map.spots.map((spot,i)=><button key={i} type="button" title={spot.label+"에서 둘러보기"}
        onClick={()=>{goToSpot(walker,spot);onJump?.();request();}}><span>{spot.label}</span></button>)}
    </div>
    <p className="av-key-hint">WASD 이동 · ← → 회전 · 화면을 드래그해 시선 변경</p>
    <p className="av-touch-hint">방향 버튼으로 이동하고 화면을 드래그해 둘러보세요</p>
  </footer>;
}
