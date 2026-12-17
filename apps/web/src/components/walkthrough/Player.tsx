"use client";

/**
 * 1인칭·3인칭 이동과 카메라. 위치·방향은 venue 좌표(x, y, 방위 = +x에서 반시계 라디안)로 들고,
 * 그릴 때만 Three.js (x, 높이, -y)로 바꿉니다. 충돌은 collision.ts(원 반경 0.35 m)로 처리합니다.
 *
 * 마우스(FPS/TPS 게임 방식): 캔버스를 클릭하면 포인터 락에 들어가 마우스 이동만으로 시점을 돌립니다. ESC로 해제.
 * 해제 상태에서도 드래그로 돌릴 수 있습니다(짧은 클릭 = 락 진입, 끌기 = 드래그 회전).
 *
 * - 1인칭: 눈높이 1.65 m. 마우스로 좌우·상하(피치 ±77°), WASD·방향키로 시선 기준 이동.
 * - 3인칭: 마우스로 아바타 주위 궤도(피치 -69°~+20°), WASD·방향키로 카메라 방위 기준 이동, 아바타는 이동 방향을 봅니다.
 *   카메라는 아바타 가슴에서 2.5–3.0 m 뒤(휠). wall·col·ceiling 메시에 광선 5개를 쏘는 스프링 암으로 벽 뒤로
 *   빠지지 않게 당기고, 많이 막히면 위로 올려 내려다봅니다.
 */

import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useImperativeHandle, useMemo, useRef, type Ref } from "react";
import * as THREE from "three";
import { DEFAULT_RADIUS, buildingSurface, floorLevelAt, isInside, moveCircle, teleport, type BuildingNavigation, type CollisionWorld, type Vec2 } from "./collision";
import { attachKeyboard, axis, pressed } from "./input";
import { requestLook } from "./pointerLock";
import type { TravelDirection } from "./TouchMovement";
import type { TourStop } from "@/lib/api";
import { createWatercolorStandardMaterial } from "@/lib/watercolorMaterial";
import { createHumanFabric } from "../three/humanFabric";
import { humanProfiles, type HumanKind } from "../three/humanProfiles";
import { createPlayerRig } from "./playerRig";
import { AVATAR_HEIGHT_M, EYE_HEIGHT_M, STATIC_LAYER, boundsCenter, headingToYaw, type Mode, type WalkthroughDoc } from "./types";

const PIVOT_HEIGHT_M = 1.5;
const ARM_MIN = 2.5;
const ARM_MAX = 3.0;
const ARM_PADDING = 0.25;
const WALK = 1.5;
const RUN = 3.0;
/** 라디안/픽셀. 포인터 락은 FPS 게임 기본값 근처(약 0.13°/px), 드래그는 화면을 잡아 끄는 느낌이 나게 더 큼 */
const LOCK_SENS = 0.0022;
const DRAG_SENS = 0.0042;
/** 포인터 락 진입 직후 브라우저가 가끔 보내는 비정상적으로 큰 이동값은 버립니다 */
const MAX_MOUSE_STEP_PX = 300;
const CLICK_MAX_PX = 6;
const CLICK_MAX_MS = 400;
const RAY_OFFSETS = [
  [0, 0],
  [0.2, 0],
  [-0.2, 0],
  [0, 0.15],
  [0, -0.15],
] as const;
const CRANE_STEPS = [0.35, 0.7, 1.0];

export interface PlayerApi {
  pose: () => Omit<TourStop, "label">;
  teleport: (pos: Vec2, heading: number, pitch?: number, arrivalMode?: "fp") => boolean;
  respawn: () => void;
}

export interface PlayerStatus {
  x: number;
  y: number;
  heading: number;
  arm: number;
  fps: number;
  calls: number;
  triangles: number;
  dpr: number;
  width: number;
  height: number;
}

export const EMPTY_STATUS: PlayerStatus = { x: 0, y: 0, heading: 0, arm: 0, fps: 0, calls: 0, triangles: 0, dpr: 1, width: 0, height: 0 };

interface PlayerProps {
  kind: HumanKind;
  navigation?: BuildingNavigation;
  initialFloor?: string;
  onFloorChange: (id: string) => void;
  onPassageChange: (id: string | null) => void;
  start?: TourStop;
  mode: Mode;
  world: CollisionWorld;
  walk: WalkthroughDoc;
  colliders: THREE.Mesh[];
  status: { current: PlayerStatus };
  touch: ReadonlyMap<number, TravelDirection>;
  /** 마우스 감도 배율 */
  sensitivity: number;
  ref?: Ref<PlayerApi>;
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** 스폰: API가 준 위치, 없으면 경계 중심 → 첫 다각형 꼭짓점 평균 순서로 보행 영역 안 점을 찾습니다 */
function spawnOf(world: CollisionWorld, walk: WalkthroughDoc): { pos: Vec2; heading: number } {
  if (walk.spawn) {
    const p = teleport(world, { x: walk.spawn.pos[0], y: walk.spawn.pos[1] });
    if (p) return { pos: p, heading: (walk.spawn.heading_deg * Math.PI) / 180 };
  }
  const { center } = boundsCenter(walk);
  const outer = walk.polygons[0]?.outer ?? [];
  const mean = outer.length ? { x: outer.reduce((s, p) => s + p[0], 0) / outer.length, y: outer.reduce((s, p) => s + p[1], 0) / outer.length } : { x: center[0], y: center[1] };
  for (const candidate of [{ x: center[0], y: center[1] }, mean]) {
    if (!isInside(world, candidate)) continue;
    const p = teleport(world, candidate);
    if (p) return { pos: p, heading: Math.PI / 2 };
  }
  return { pos: mean, heading: Math.PI / 2 };
}

export function Player({ mode, kind, world, walk, start, colliders, status, sensitivity, touch, ref, navigation, initialFloor, onFloorChange, onPassageChange }: PlayerProps) {
  const { camera, gl } = useThree();
  const currentFloor = useRef(initialFloor);
  const passage = useRef<string | null>(null);
  const sens = useRef(sensitivity);
  sens.current = sensitivity;
  const spawn = useMemo(() => {
    if (start) {
      const pos = teleport(world, { x: start.pos[0], y: start.pos[1] });
      if (pos) return { pos, heading: start.heading_deg * Math.PI / 180, pitch: start.pitch_deg * Math.PI / 180 };
    }
    return { ...spawnOf(world, walk), pitch: -0.05 };
  }, [world, walk, start]);
  const s = useRef({
    x: spawn.pos.x,
    y: spawn.pos.y,
    heading: spawn.heading,
    pitch: spawn.pitch,
    camHeading: spawn.heading,
    camPitch: -0.3,
    avatarHeading: spawn.heading,
    vx: 0,
    vy: 0,
    armTarget: 2.75,
    arm: 2.75,
    crane: 0,
    fps: 0,
  });
  // Only the visible model and orbit pivot vary. Keep collision, authored stops and first-person eye level unchanged.
  const avatar = useMemo(() => createAvatar(kind), [kind]);
  useEffect(() => () => avatar.dispose(), [avatar]);
  const raycaster = useMemo(() => {
    const r = new THREE.Raycaster();
    r.layers.set(STATIC_LAYER);
    return r;
  }, []);
  const prevMode = useRef<Mode>(mode);

  useImperativeHandle(
    ref,
    () => ({
      pose: () => ({
        pos: [s.current.x, s.current.y],
        heading_deg: wrap(s.current.heading) * (180 / Math.PI),
        pitch_deg: s.current.pitch * (180 / Math.PI),
      }),
      teleport: (pos, heading, pitch = 0, arrivalMode) => {
        const currentWorld = currentFloor.current && navigation?.get(currentFloor.current)?.world;
        const p = teleport(currentWorld || world, pos, DEFAULT_RADIUS);
        if (!p) return false;
        Object.assign(s.current, { x: p.x, y: p.y, heading, pitch, camHeading: heading, avatarHeading: heading, vx: 0, vy: 0 });
        // An authored arrival supplies its own viewing angles for the destination camera.
        if (arrivalMode) prevMode.current = arrivalMode;
        return true;
      },
      respawn: () => {
        if (initialFloor && currentFloor.current !== initialFloor) {
          currentFloor.current = initialFloor;
          onFloorChange(initialFloor);
        }
        Object.assign(s.current, { x: spawn.pos.x, y: spawn.pos.y, heading: spawn.heading, pitch: spawn.pitch, camHeading: spawn.heading, camPitch: -0.3, avatarHeading: spawn.heading, vx: 0, vy: 0 });
      },
    }),
    [world, spawn, initialFloor, navigation, onFloorChange],
  );

  useEffect(() => attachKeyboard(), []);

  // 드로우콜 통계: 자동 초기화를 끄고 프레임 시작마다 직접 초기화해서 한 프레임의 모든 렌더 패스를 셉니다
  const frameStats = useRef({ calls: 0, triangles: 0 });
  useEffect(() => {
    gl.info.autoReset = false;
    return () => {
      gl.info.autoReset = true;
    };
  }, [gl]);
  useFrame(() => {
    frameStats.current = { calls: gl.info.render.calls, triangles: gl.info.render.triangles };
    gl.info.reset();
  }, -1);

  // 시점 전환: 1인칭 ↔ 3인칭은 바라보던 방향을 이어받습니다
  useEffect(() => {
    const st = s.current;
    if (mode === "tp" && prevMode.current === "fp") {
      st.camHeading = st.heading;
      st.avatarHeading = st.heading;
      st.camPitch = -0.3;
    } else if (mode === "fp" && prevMode.current === "tp") {
      st.heading = st.camHeading;
      st.pitch = -0.05;
    }
    prevMode.current = mode;
    const cam = camera as THREE.PerspectiveCamera;
    if (mode !== "dollhouse" && cam.isPerspectiveCamera) {
      cam.fov = mode === "fp" ? 70 : 62;
      cam.near = 0.05;
      cam.updateProjectionMatrix();
      cam.rotation.order = "YXZ";
    }
  }, [mode, camera]);

  // 마우스: 클릭 → 포인터 락(마우스 이동으로 회전), 락 밖에서는 드래그 회전, 3인칭 휠로 거리 조절
  useEffect(() => {
    if (mode === "dollhouse") return;
    const el = gl.domElement;
    let dragging = -1;
    let press = { t: 0, moved: 0, x: 0, y: 0 };
    const rotate = (dx: number, dy: number) => {
      const st = s.current;
      if (mode === "fp") {
        st.heading = wrap(st.heading - dx);
        st.pitch = clamp(st.pitch - dy, -1.35, 1.35);
      } else {
        st.camHeading = wrap(st.camHeading - dx);
        st.camPitch = clamp(st.camPitch - dy, -1.2, 0.35);
      }
    };
    const locked = () => document.pointerLockElement === el;
    const down = (e: PointerEvent) => {
      if (locked() || (e.button !== 0 && e.button !== 2)) return;
      dragging = e.pointerId;
      press = { t: performance.now(), moved: 0, x: e.clientX, y: e.clientY };
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // 캡처할 수 없는 포인터(합성 이벤트 등): 캡처 없이 드래그만 처리
      }
    };
    const drag = (e: PointerEvent) => {
      if (locked() || dragging !== e.pointerId) return;
      const dx = e.clientX - press.x, dy = e.clientY - press.y;
      press.x = e.clientX;
      press.y = e.clientY;
      press.moved += Math.abs(dx) + Math.abs(dy);
      const k = DRAG_SENS * sens.current;
      rotate(dx * k, dy * k);
    };
    const up = (e: PointerEvent) => {
      if (dragging !== e.pointerId) return;
      dragging = -1;
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
      const click = e.button === 0 && press.moved <= CLICK_MAX_PX && performance.now() - press.t <= CLICK_MAX_MS;
      if (click && e.pointerType === "mouse" && e.type === "pointerup") void requestLook(el);
    };
    // 포인터 락 중 이동은 mousemove(movementX/Y)로 받습니다. 락 대상이 캔버스라 이벤트도 캔버스로 옵니다
    const look = (e: MouseEvent) => {
      if (!locked()) return;
      if (Math.abs(e.movementX) > MAX_MOUSE_STEP_PX || Math.abs(e.movementY) > MAX_MOUSE_STEP_PX) return;
      const k = LOCK_SENS * sens.current;
      rotate(e.movementX * k, e.movementY * k);
    };
    const wheel = (e: WheelEvent) => {
      if (mode !== "tp") return;
      e.preventDefault();
      s.current.armTarget = clamp(s.current.armTarget + Math.sign(e.deltaY) * 0.1, ARM_MIN, ARM_MAX);
    };
    const menu = (e: Event) => e.preventDefault();
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", drag);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("mousemove", look);
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("contextmenu", menu);
    return () => {
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", drag);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      el.removeEventListener("mousemove", look);
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("contextmenu", menu);
    };
  }, [mode, gl]);

  const tmp = useMemo(() => ({ pivot: new THREE.Vector3(), look: new THREE.Vector3(), right: new THREE.Vector3(), end: new THREE.Vector3(), dir: new THREE.Vector3() }), []);
  // FPS: 0.5초 창에서 실제 프레임 수를 셉니다(지수 평균보다 끊김을 정직하게 보여 줌)
  const fpsWindow = useRef({ start: 0, frames: 0 });

  useFrame((state, rawDt) => {
    const st = s.current;
    const dt = Math.min(rawDt, 0.25);
    const fw = fpsWindow.current;
    const now = performance.now();
    if (fw.start === 0) fw.start = now;
    fw.frames++;
    if (now - fw.start >= 500) {
      st.fps = (fw.frames * 1000) / (now - fw.start);
      fw.start = now;
      fw.frames = 0;
    }
    state.camera.layers.enable(STATIC_LAYER);
    avatar.group.visible = mode !== "fp";
    const canvasEl = state.gl.domElement;
    status.current = {
      x: st.x,
      y: st.y,
      heading: mode === "tp" ? st.camHeading : st.heading,
      arm: st.arm,
      fps: st.fps,
      ...frameStats.current,
      dpr: state.gl.getPixelRatio(),
      width: canvasEl.width,
      height: canvasEl.height,
    };
    if (mode === "dollhouse") {
      const base = navigation && currentFloor.current ? buildingSurface(navigation, currentFloor.current, st).height : floorLevelAt(walk.walk_levels, st);
      avatar.group.position.set(st.x, base, -st.y);
      avatar.pose(st.avatarHeading, 0, 0, 0, now, 1);
      return;
    }

    // 이동(1인칭은 시선, 3인칭은 카메라 방위 기준). 회전은 마우스로만 합니다
    const basis = mode === "fp" ? st.heading : st.camHeading;
    let fwd = axis(["KeyW", "ArrowUp"], ["KeyS", "ArrowDown"]);
    let strafe = axis(["KeyD", "ArrowRight"], ["KeyA", "ArrowLeft"]);
    for (const direction of touch.values()) {
      if (direction === "forward") fwd++;
      if (direction === "back") fwd--;
      if (direction === "right") strafe++;
      if (direction === "left") strafe--;
    }
    let wx = Math.cos(basis) * fwd + Math.sin(basis) * strafe;
    let wy = Math.sin(basis) * fwd - Math.cos(basis) * strafe;
    const wl = Math.hypot(wx, wy);
    if (wl > 1) {
      wx /= wl;
      wy /= wl;
    }
    const speed = pressed.has("ShiftLeft") || pressed.has("ShiftRight") ? RUN : WALK;
    const previous = { x: st.x, y: st.y };
    const k = 1 - Math.exp(-dt * 12);
    st.vx += (wx * speed - st.vx) * k;
    st.vy += (wy * speed - st.vy) * k;
    if (Math.hypot(st.vx, st.vy) > 1e-3) {
      const currentWorld = currentFloor.current && navigation?.get(currentFloor.current)?.world;
      const r = moveCircle(currentWorld || world, previous, { x: st.vx * dt, y: st.vy * dt });
      if (r.hit && dt > 0) {
        st.vx = (r.x - st.x) / dt;
        st.vy = (r.y - st.y) / dt;
      }
      st.x = r.x;
      st.y = r.y;
      if (wl > 0.1) {
        const target = Math.atan2(wy, wx);
        st.avatarHeading = wrap(st.avatarHeading + wrap(target - st.avatarHeading) * (1 - Math.exp(-dt * 10)));
      }
    }

    const cam = state.camera;
    const surface = navigation && currentFloor.current ? buildingSurface(navigation, currentFloor.current, st, previous) : undefined;
    if (surface && passage.current !== surface.passage) {
      passage.current = surface.passage;
      onPassageChange(surface.passage);
    }
    if (surface && surface.floorId !== currentFloor.current) {
      currentFloor.current = surface.floorId;
      onFloorChange(surface.floorId);
    }
    const ground = surface?.height ?? floorLevelAt(walk.walk_levels, st);
    if (mode === "fp") {
      cam.position.set(st.x, ground + EYE_HEIGHT_M, -st.y);
      cam.rotation.set(st.pitch, headingToYaw(st.heading), 0, "YXZ");
      return;
    }

    // 3인칭 스프링 암: 광선 5개(중심·좌우·상하)로 벽·기둥·천장까지 거리를 재서 암을 줄이고,
    // 좁은 복도처럼 뒤가 막혀 암이 많이 줄면 카메라를 더 내려다보는 각도로 올려(크레인) 가장 긴 암을 고릅니다.
    const { pivot, look, right, end, dir } = tmp;
    pivot.set(st.x, ground + avatar.pivotHeight, -st.y);
    right.set(Math.sin(st.camHeading), 0, Math.cos(st.camHeading));
    const armFor = (pitch: number) => {
      look.set(Math.cos(pitch) * Math.cos(st.camHeading), Math.sin(pitch), -Math.cos(pitch) * Math.sin(st.camHeading));
      let allowed = st.armTarget;
      for (const [ox, oy] of RAY_OFFSETS) {
        end.copy(pivot).addScaledVector(look, -st.armTarget).addScaledVector(right, ox);
        end.y += oy;
        dir.subVectors(end, pivot);
        const len = dir.length();
        dir.divideScalar(len);
        raycaster.set(pivot, dir);
        raycaster.far = len + ARM_PADDING;
        const hit = raycaster.intersectObjects(colliders, false)[0];
        if (hit) allowed = Math.min(allowed, (hit.distance / len) * st.armTarget - ARM_PADDING);
      }
      return Math.max(0.3, allowed);
    };
    let crane = 0;
    let allowed = armFor(st.camPitch);
    if (allowed < st.armTarget * 0.6) {
      for (const extra of CRANE_STEPS) {
        const pitch = Math.max(-1.3, st.camPitch - extra);
        const a = armFor(pitch);
        if (a > allowed + 0.2) {
          allowed = a;
          crane = st.camPitch - pitch;
        }
      }
    }
    st.crane += (crane - st.crane) * (1 - Math.exp(-dt * 6));
    const pitch = st.camPitch - st.crane;
    allowed = Math.min(allowed, armFor(pitch));
    st.arm = allowed < st.arm ? allowed : st.arm + (allowed - st.arm) * (1 - Math.exp(-dt * 4));
    cam.position.copy(pivot).addScaledVector(look, -st.arm);
    cam.rotation.set(pitch, headingToYaw(st.camHeading), 0, "YXZ");
    avatar.group.position.set(st.x, ground, -st.y);
    avatar.pose(st.avatarHeading, st.camHeading - st.avatarHeading, Math.hypot(st.x - previous.x, st.y - previous.y),
      dt, now, clamp((st.arm - 0.45) / 0.6, 0.2, 1));
  });

  return <primitive object={avatar.group} />;
}

function blobTexture(): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d");
  if (g) {
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, "rgba(0,0,0,0.75)");
    grad.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
  }
  return new THREE.CanvasTexture(c);
}

/** 1인칭에서는 숨기고, 벽에 가까워질 때는 스프링 암 길이에 맞춰 투명하게 만듭니다. */
function createAvatar(kind: HumanKind) {
  const group = new THREE.Group();
  const fabric = createHumanFabric();
  const cloth = createWatercolorStandardMaterial({
    vertexColors: true, transparent: true, map: fabric.map, normalMap: fabric.normalMap,
    roughnessMap: fabric.roughnessMap, normalScale: new THREE.Vector2(.45, .45),
  }, { inkRim: .31, poolStrength: .19, washNoise: .08 });
  const skin = createWatercolorStandardMaterial({ vertexColors: true, transparent: true },
    { inkRim: .22, poolStrength: .14, washNoise: .045 });
  const height = humanProfiles[kind].height;
  const size = height / AVATAR_HEIGHT_M;
  const rig = createPlayerRig([cloth, skin], height, kind);
  rig.mesh.layers.set(STATIC_LAYER);
  const blob = blobTexture();
  const shadow = new THREE.Mesh(new THREE.CircleGeometry(.42 * size, 32),
    new THREE.MeshBasicMaterial({ map: blob, transparent: true, depthWrite: false, toneMapped: false }));
  shadow.layers.set(STATIC_LAYER);
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = .006;
  shadow.renderOrder = 1;
  group.add(rig.mesh, shadow);

  function pose(heading: number, lookAngle: number, distance: number, dt: number, now: number, fade: number) {
    // 카메라는 -Z, 인체 모델은 +Z가 정면입니다.
    group.rotation.y = headingToYaw(heading) + Math.PI;
    cloth.opacity = skin.opacity = fade;
    shadow.material.opacity = .82 * fade;
    // 충돌 계산 후 실제 이동 거리만큼 보행 주기를 진행합니다.
    rig.pose(lookAngle, distance, dt > 0 ? distance / dt : 0, now);
  }
  return { group, pose, pivotHeight: PIVOT_HEIGHT_M * size, dispose() {
    rig.dispose();
    cloth.dispose(); skin.dispose(); fabric.dispose();
    shadow.material.dispose(); shadow.geometry.dispose(); blob.dispose();
  } };
}
