"use client";

import { Html } from "@react-three/drei";
import { useThree } from "@react-three/fiber";
import { Move, RotateCw } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent as ReactPointer } from "react";
import * as THREE from "three";
import type { Point } from "@/lib/api";

type Mode = "move" | "turn";
type Pose = { center: Point; angle: number };
type Gesture = {
  mode: Mode; pointer: number; start: Point; pose: Pose; current?: Pose;
  projection: THREE.Vector3; width: number; height: number; base: number;
  resume: () => void; moved: boolean;
};
const wrap = (angle: number) => ((angle % 360) + 360) % 360;

// Keep both touch targets inside the viewport for furniture near a side wall.
function handlePosition(object: THREE.Object3D, camera: THREE.Camera, size: { width: number; height: number }) {
  const p = new THREE.Vector3().setFromMatrixPosition(object.matrixWorld).project(camera);
  const x = (1 + p.x) * size.width / 2;
  const y = (1 - p.y) * size.height / 2;
  if (Math.abs(p.x) > 1.1 || Math.abs(p.y) > 1.1) return [-500, -500];
  return [Math.max(84, Math.min(x, size.width - 84)), Math.max(64, y)];
}

export default function SpatialHandles({ center, angle, base, height, canTurn, onPreview, onCommit }: Pose & {
  base: number; height: number; canTurn: boolean;
  onPreview: (pose: Pose | null) => void;
  onCommit: (pose: Pose, turn: boolean) => void;
}) {
  const camera = useThree(s => s.camera);
  const gl = useThree(s => s.gl);
  const controls = useThree(s => s.controls) as unknown as { enabled: boolean } | null;
  const gesture = useRef<Gesture | null>(null);
  const [mode, setMode] = useState<Mode | null>(null);
  const preview = useRef(onPreview);
  preview.current = onPreview;
  function cancel() {
    const g = gesture.current;
    if (!g) return;
    gesture.current = null;
    g.resume();
    preview.current(null);
    setMode(null);
  }
  useEffect(() => {
    function interrupt(e: KeyboardEvent) {
      if (!gesture.current) return;
      if (e.key === "Escape") cancel();
      e.preventDefault();
      e.stopPropagation();
    }
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", interrupt, true);
    return () => {
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", interrupt, true);
      cancel();
    };
  }, []);

  function down(e: ReactPointer<HTMLButtonElement>, kind: Mode) {
    if (gesture.current || e.button !== 0 || !e.isPrimary) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const { width, height } = gl.domElement.getBoundingClientRect();
    const enabled = controls?.enabled;
    if (controls) controls.enabled = false;
    gesture.current = {
      mode: kind, pointer: e.pointerId, start: [e.clientX, e.clientY], pose: { center, angle }, base,
      projection: new THREE.Vector3(center[0], base, -center[1]).project(camera), width, height, moved: false,
      resume: () => { if (controls) controls.enabled = enabled ?? true; },
    };
    setMode(kind);
  }

  function move(e: ReactPointer<HTMLButtonElement>) {
    const g = gesture.current;
    if (!g || e.pointerId !== g.pointer) return;
    const dx = e.clientX - g.start[0], dy = e.clientY - g.start[1];
    if (!g.moved && Math.hypot(dx, dy) < 4) return;
    g.moved = true;
    if (g.mode === "turn") {
      const delta = e.shiftKey ? Math.round(dx) : 15 * Math.round(dx / 12);
      g.current = { ...g.pose, angle: wrap(g.pose.angle - delta) };
    } else {
      // Project the original footprint centre, so grabbing the offset HTML button never jumps.
      const ndc = new THREE.Vector2(g.projection.x + 2 * dx / g.width, g.projection.y - 2 * dy / g.height);
      const caster = new THREE.Raycaster();
      caster.setFromCamera(ndc, camera);
      const hit = caster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -g.base), new THREE.Vector3());
      if (!hit || caster.ray.direction.y > -.02) return;
      const cm = (n: number) => Math.round(n * 100) / 100;
      g.current = { angle: g.pose.angle, center: [cm(hit.x), cm(-hit.z)] };
    }
    onPreview(g.current);
  }

  function up(e: ReactPointer<HTMLButtonElement>) {
    const g = gesture.current;
    if (!g || e.pointerId !== g.pointer) return;
    move(e);
    gesture.current = null;
    g.resume();
    setMode(null);
    const next = !g.moved && g.mode === "turn" ? { ...g.pose, angle: wrap(g.pose.angle - 90) } : g.current;
    if (!next || (next.angle === g.pose.angle && next.center.every((v, i) => v === g.pose.center[i]))) {
      onPreview(null);
      return;
    }
    onCommit(next, g.mode === "turn");
  }

  const events = { onPointerMove: move, onPointerUp: up, onPointerCancel: cancel, onLostPointerCapture: cancel };
  return <Html center position={[center[0], height, -center[1]]} calculatePosition={handlePosition}
    zIndexRange={[3, 2]} wrapperClass="spatial-anchor">
    <div className="spatial-handles" role="group" aria-label="3D 가구 조작">
      <button type="button" {...events} onPointerDown={e => down(e, "move")} data-active={mode === "move"}
        aria-label="3D 가구 이동" title="끌어서 이동 · 방향키 1cm · Shift 10cm">
        <Move size={17} aria-hidden="true" />이동
      </button>
      {canTurn && <button type="button" {...events} onPointerDown={e => down(e, "turn")} data-active={mode === "turn"}
        onClick={e => { if (e.detail === 0) onCommit({ center, angle: wrap(angle - 90) }, true); }}
        aria-label="3D 가구 회전" title="좌우로 끌어 15°씩 회전 · Shift로 1°씩 · 탭하면 90°">
        <RotateCw size={17} aria-hidden="true" />{Math.round(wrap(angle))}°
      </button>}
      {mode && <output>{mode === "turn" ? "좌우로 회전" : center.map(n => n.toFixed(2)).join(" / ") + " m"}</output>}
    </div>
  </Html>;
}
