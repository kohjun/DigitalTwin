"use client";

/**
 * 고화질 프로필의 실시간 보정광. 실시간 광원은 핵심 스폿 3개 + 반구광 1개뿐입니다(포워드 셰이더 픽셀 부하 최소화).
 *
 * - 환경광: 어두운 펍 천장을 흉내 낸 PMREM(Lightformer). viewer_config.env_emitters를 공간 중심(눈높이 1.6 m) 기준
 *   방향으로 놓고, 수평 거리를 0.4배로 줄여 위쪽 반구에 고르게 퍼지게 했습니다. 구운 메시는 이 빛을 반사로만 받습니다.
 * - 가구 보조광: 전력이 큰 조명 묶음 3곳만 아래 방향 스폿, 나머지 가구 밝기는 환경광과 반구광이 채웁니다.
 * - 가구 발광면 번짐: 광원 대신 바닥·주변 벽에 얹는 가산 블렌딩 방사형 그라데이션 평면(전부 합쳐 드로우콜 1).
 * - 모두 memo로 감쌉니다. drei Environment·ContactShadows는 다시 렌더되면 frames=1이어도 한 번 더 굽기 때문입니다.
 */

import { ContactShadows, Environment, Lightformer } from "@react-three/drei";
import { memo, useEffect, useMemo } from "react";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { STATIC_LAYER, toThree, type Emitter, type EmitterKind, type PropLight } from "../types";
import type { PropEmitter } from "./baked";

const EYE_M = 1.6;
const HORIZONTAL_SQUEEZE = 0.4;
/** Blender 점·스폿 W → Three 광도: I = P / 4π (Cycles와 같은 단위계). 가구는 실제보다 덜 받도록 줄여 둡니다 */
const WATT_TO_INTENSITY = 1 / (4 * Math.PI);
const PROP_LIGHT_BASE = 0.45;
const KEY_SPOTS = 3;
const MAX_SPOTS_PER_SPACE = 2;
const GLOW_GAIN = 0.05;
const UP = new THREE.Vector3(0, 1, 0);

const KINDS: Record<EmitterKind, { form: "circle" | "rect"; intensity: number; boost: number; min: number }> = {
  spot: { form: "circle", intensity: 8, boost: 2.2, min: 0.06 },
  globe: { form: "circle", intensity: 2.5, boost: 1, min: 0.06 },
  edison: { form: "circle", intensity: 14, boost: 2.5, min: 0.04 },
  chandelier: { form: "circle", intensity: 3, boost: 1, min: 0.1 },
  led_blue: { form: "circle", intensity: 8, boost: 2, min: 0.04 },
  panel: { form: "rect", intensity: 2.5, boost: 1, min: 0.1 },
  fill: { form: "rect", intensity: 0.05, boost: 1, min: 0.5 },
  led_strip: { form: "rect", intensity: 6, boost: 1, min: 0.03 },
  screen: { form: "rect", intensity: 0.5, boost: 1, min: 0.1 },
};

export const PubEnvironment = memo(function PubEnvironment({ emitters, center, gain }: { emitters: Emitter[]; center: [number, number]; gain: number }) {
  const [cx, cy] = center;
  const items = useMemo(
    () =>
      emitters.map((e) => {
        const kind = KINDS[e.kind] ?? KINDS.spot;
        const rx = e.pos[0] - cx;
        const ry = e.pos[1] - cy;
        const rh = e.pos[2] - EYE_M;
        const dist = Math.hypot(rx, ry, rh) || 1;
        const position: [number, number, number] = [rx * HORIZONTAL_SQUEEZE, rh, -ry * HORIZONTAL_SQUEEZE];
        const shrink = Math.hypot(...position) / dist;
        const scale: [number, number, number] = [Math.max(e.size[0] * shrink * kind.boost, kind.min), Math.max(e.size[1] * shrink * kind.boost, kind.min), 1];
        return { key: e.name, form: kind.form, intensity: kind.intensity, color: e.color, position, scale };
      }),
    [emitters, cx, cy],
  );
  return (
    <Environment frames={1} resolution={256} near={0.05} far={100}>
      <color attach="background" args={["#060403"]} />
      {/* 월워시로 밝아진 짙은 벽: 수평선 근처의 낮고 따뜻한 띠 */}
      {[0, 1, 2, 3].map((i) => {
        const a = (i * Math.PI) / 2;
        return <Lightformer key={`wall_${i}`} form="rect" intensity={0.12 * gain} color="#5a3d2b" position={[Math.cos(a) * 7, 0.2, Math.sin(a) * 7]} scale={[14, 2.4, 1]} />;
      })}
      {/* 바닥 반사광(가구 아랫면이 완전히 까맣게 죽지 않게) */}
      <Lightformer form="rect" intensity={0.06 * gain} color="#3a281c" position={[0, -3, 0]} scale={[24, 24, 1]} />
      {items.map((item) => (
        <Lightformer key={item.key} form={item.form} intensity={item.intensity * gain} color={item.color} position={item.position} scale={item.scale} />
      ))}
    </Environment>
  );
});

/** 전력이 큰 묶음부터 고르되 한 공간에서 최대 2개 */
export function keySpots(lights: PropLight[], count = KEY_SPOTS): PropLight[] {
  const picked: PropLight[] = [];
  const perSpace = new Map<string, number>();
  for (const l of [...lights].sort((a, b) => b.power_w - a.power_w)) {
    if (picked.length >= count) break;
    const n = perSpace.get(l.space_id) ?? 0;
    if (n >= MAX_SPOTS_PER_SPACE) continue;
    perSpace.set(l.space_id, n + 1);
    picked.push(l);
  }
  return picked;
}

/** 가구 보조광: 핵심 스폿(아래 방향 원뿔 65°, 그림자 없음) + 반구광(따뜻한 위, 어두운 아래) */
export const PropLights = memo(function PropLights({ lights, gain, fill }: { lights: PropLight[]; gain: number; fill: number }) {
  const spots = useMemo(
    () =>
      keySpots(lights).map((l) => {
        const light = new THREE.SpotLight(l.color, 0, 0, THREE.MathUtils.degToRad(65), 0.85, 2);
        light.position.set(...toThree(l.pos[0], l.pos[1], l.pos[2]));
        light.target.position.set(...toThree(l.pos[0], l.pos[1], 0));
        light.userData.baseIntensity = l.power_w * WATT_TO_INTENSITY * PROP_LIGHT_BASE;
        return light;
      }),
    [lights],
  );
  useEffect(() => {
    for (const light of spots) light.intensity = (light.userData.baseIntensity as number) * gain;
  }, [spots, gain]);
  return (
    <>
      {spots.map((light, i) => (
        <group key={i}>
          <primitive object={light} />
          <primitive object={light.target} />
        </group>
      ))}
      <hemisphereLight args={["#ffcf9e", "#24180f", fill]} />
    </>
  );
});

function glowTexture(): THREE.Texture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const g = canvas.getContext("2d");
  if (g) {
    const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grad.addColorStop(0, "rgb(255,255,255)");
    grad.addColorStop(0.25, "rgb(150,150,150)");
    grad.addColorStop(0.55, "rgb(45,45,45)");
    grad.addColorStop(1, "rgb(0,0,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

interface Glow {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  width: number;
  height: number;
  color: THREE.Color;
  weight: number;
}

/** 발광면 하나가 바닥과 가까운 벽(1.2 m 안)에 남기는 번짐 평면들. 세기 ∝ 휘도 × 면적 / (거리 + 0.3)² */
function glowsFor(e: PropEmitter, colliders: THREE.Mesh[], raycaster: THREE.Raycaster): Glow[] {
  const out: Glow[] = [];
  const flux = e.base * e.width * e.height;
  const color = e.color.clone();
  const peak = Math.max(color.r, color.g, color.b) || 1;
  color.multiplyScalar(1 / peak);
  const n = new THREE.Vector3(e.normal.x, 0, e.normal.z);
  const facingSide = n.lengthSq() > 0.25;
  const h = Math.max(e.position.y, 0);
  if (facingSide && h < 2.2) {
    n.normalize();
    const reach = 0.5 + 0.6 * h;
    const spread = 0.35 + 0.4 * h;
    const center = new THREE.Vector3(e.position.x, 0.006, e.position.z).addScaledVector(n, reach * 0.45);
    // 바닥에 눕힌 평면: 로컬 X = 접선(n × 위), 로컬 Y = 발광면이 보는 방향, 로컬 Z(평면 법선) = 위. 오른손 기저
    const quaternion = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(n, UP), n, UP));
    out.push({ position: center, quaternion, width: e.width + 2 * spread, height: reach, color, weight: flux / (h + 0.3) ** 2 });
  }
  const dirs = facingSide ? [n.clone(), n.clone().negate(), new THREE.Vector3().crossVectors(UP, n), new THREE.Vector3().crossVectors(n, UP)] : [];
  for (const dir of dirs) {
    raycaster.set(e.position, dir);
    raycaster.far = 1.2;
    const hit = raycaster.intersectObjects(colliders, false)[0];
    if (!hit?.face) continue;
    const wallNormal = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
    if (wallNormal.dot(dir) > 0) wallNormal.negate();
    if (Math.abs(wallNormal.y) > 0.5) continue;
    const r = 0.35 + hit.distance * 0.8;
    out.push({
      position: hit.point.clone().addScaledVector(wallNormal, 0.005),
      quaternion: new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), wallNormal),
      width: Math.min(e.width, 1.2) + r,
      height: e.height + r,
      color,
      weight: flux / (hit.distance + 0.3) ** 2,
    });
  }
  return out;
}

/** 글로우 평면들을 정점 색 하나의 지오메트리로 합칩니다(드로우콜 1). 색 = 발광색 × 세기, 전체 배율은 재질 색 */
function mergeGlows(glows: Glow[]): THREE.BufferGeometry | null {
  if (!glows.length) return null;
  const parts = glows.map((g) => {
    const plane = new THREE.PlaneGeometry(g.width, g.height);
    plane.applyMatrix4(new THREE.Matrix4().compose(g.position, g.quaternion, new THREE.Vector3(1, 1, 1)));
    const c = g.color.clone().multiplyScalar(Math.min(g.weight * GLOW_GAIN, 0.85));
    const colors = new Float32Array(plane.attributes.position.count * 3);
    for (let i = 0; i < colors.length; i += 3) colors.set([c.r, c.g, c.b], i);
    plane.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    return plane;
  });
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  return merged;
}

/** 가구 발광면 번짐: 광원 대신 가산 블렌딩 글로우 평면(픽셀 부하는 평면이 덮는 영역뿐) */
export const PropEmitterGlows = memo(function PropEmitterGlows({ emitters, colliders, gain }: { emitters: PropEmitter[]; colliders: THREE.Mesh[]; gain: number }) {
  const texture = useMemo(glowTexture, []);
  const geometry = useMemo(() => {
    const raycaster = new THREE.Raycaster();
    raycaster.layers.set(STATIC_LAYER);
    return mergeGlows(emitters.flatMap((e) => glowsFor(e, colliders, raycaster)));
  }, [emitters, colliders]);
  const material = useMemo(
    () => new THREE.MeshBasicMaterial({ map: texture, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2 }),
    [texture],
  );
  useEffect(() => {
    material.color.setScalar(gain);
  }, [material, gain]);
  useEffect(() => () => geometry?.dispose(), [geometry]);
  useEffect(
    () => () => {
      material.dispose();
      texture.dispose();
    },
    [material, texture],
  );
  if (!geometry) return null;
  return <mesh name="prop_emitter_glows" geometry={geometry} material={material} renderOrder={2} layers={STATIC_LAYER} />;
});

export const PropContactShadows = memo(function PropContactShadows({ center, size }: { center: [number, number]; size: [number, number] }) {
  return <ContactShadows frames={1} position={toThree(center[0], center[1], 0.004)} scale={[size[0] + 1, size[1] + 1]} resolution={2048} far={1.1} blur={2.2} opacity={0.6} color="#000000" />;
});
