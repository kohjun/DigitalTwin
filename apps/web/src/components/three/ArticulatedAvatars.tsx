"use client";

/**
 * 건축 수채화(Ink & Wash) 관절형 3D 참가자 피규어 & 현장 운영 스태프 시스템.
 *
 * - 11개 InstancedMesh(머리·헤어·상체·양팔·양허벅지·양정강이·손 음료 컵·바닥 수채화 그림자)로 60fps 렌더.
 * - 원색 장난감 톤 대신 유럽 건축 투시도에 들어가는 절제된 파스텔·뮤트 워시 팔레트(테라코타·세이지 올리브·슬레이트 데님·
 *   오커·더스티 로즈·리넨 크림) + 셰이더 내 Fresnel 펜 윤곽(`inkRim`)으로 드로우콜 추가 없이 손그림 인물 실루엣을 표현합니다.
 * - `/avatars/manifest.json`에 Blender 커스텀 .glb가 등록되면 수채화 셰이더를 입혀 자동 교체합니다.
 */

import { Line } from "@react-three/drei";
import { useFrame, useLoader } from "@react-three/fiber";
import type { ThreeEvent } from "@react-three/fiber";
import { Component, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { mergeParts } from "@/components/three/PropModels";
import { isolate } from "@/components/walkthrough/isolate";
import type { AgentJourney, Coord, Manifest, SceneObject, SceneStaff } from "@/lib/playback";
import type { AgentLiveState, StationLiveActivity } from "@/lib/simEvents";
import { WC_PALETTE, createWatercolorStandardMaterial } from "@/lib/watercolorMaterial";

export type PlaybackClock = {
  seconds: number;
  playing: boolean;
  speed: number;
  /** 헤드리스 디렉터 모드에서는 시계가 자동으로 흐르지 않고 setFrame 값만 정확히 따릅니다. */
  manual?: boolean;
};

export interface LiveFrameData {
  seconds: number;
  agents: AgentLiveState[];
  stations: Map<string, StationLiveActivity>;
  djActive: boolean;
}

export interface AvatarManifest {
  participant?: string | null;
  staff?: string | null;
}

export function useAvatarManifest(): AvatarManifest {
  const [manifest, setManifest] = useState<AvatarManifest>({});
  useEffect(() => {
    let active = true;
    fetch("/avatars/manifest.json", { cache: "no-store" })
      .then((res) => (res.ok ? (res.json() as Promise<AvatarManifest>) : {}))
      .then((data) => active && setManifest(data ?? {}))
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  return manifest;
}

class AvatarErrorBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function useNormalizedGlbGeometry(url: string, targetHeight = 1.68): THREE.BufferGeometry | null {
  const gltf = useLoader(GLTFLoader, url);
  const geom = useMemo(() => {
    const iso = isolate(gltf, "custom_avatar");
    iso.root.updateMatrixWorld(true);
    const parts: THREE.BufferGeometry[] = [];
    iso.root.traverse((node) => {
      if (node instanceof THREE.Mesh && node.geometry) {
        const cloned = node.geometry.clone();
        cloned.applyMatrix4(node.matrixWorld);
        const nonIdx = cloned.index ? cloned.toNonIndexed() : cloned;
        if (nonIdx !== cloned) cloned.dispose();
        for (const key of Object.keys(nonIdx.attributes)) {
          if (key !== "position" && key !== "normal") nonIdx.deleteAttribute(key);
        }
        if (!nonIdx.attributes.normal) nonIdx.computeVertexNormals();
        parts.push(nonIdx);
      }
    });
    iso.dispose();
    if (parts.length === 0) return null;
    const merged = parts.length === 1 ? parts[0] : mergeGeometries(parts, false);
    for (const p of parts) if (p !== merged) p.dispose();
    if (!merged) return null;
    merged.computeBoundingBox();
    const box = merged.boundingBox;
    if (box) {
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      box.getSize(size);
      box.getCenter(center);
      const scale = size.y > 1e-3 ? targetHeight / size.y : 1;
      merged.translate(-center.x, -box.min.y, -center.z);
      merged.scale(scale, scale, scale);
    }
    return merged;
  }, [gltf, targetHeight]);

  useEffect(() => () => geom?.dispose(), [geom]);
  return geom;
}

// 유럽 카페 건축 투시도용 절제된 수채화 파스텔·뮤트 인물 의상 팔레트
const WATERCOLOR_OUTFITS = [
  "#6B84A0", // 워시 슬레이트 데님
  "#E5DAC8", // 크림 리넨 셔츠
  "#7D9477", // 세이지 올리브
  "#C87D5E", // 웜 테라코타
  "#9B87A8", // 더스티 라벤더
  "#C4888C", // 앤티크 로즈
  "#709496", // 뮤트 틸
  "#CFA464", // 허니 오커
];

const SKIN_TONES = ["#EED0BA", "#E6C1A6", "#F2DAC7", "#DDB499", "#EAD0BC"];
const HAIR_TONES = ["#3A302B", "#4F3E35", "#654D3E", "#2F343D", "#725540"];
const TROUSER_TONES = [0x4b5563, 0x564b43, 0x3f4956];

const TINT_QUEUE = new THREE.Color("#D49B4B");
const TINT_DJ = new THREE.Color("#5D7FA3");
const TINT_PHOTO = new THREE.Color("#C77D8A");
const TINT_CHECKIN = new THREE.Color("#5D9488");
const TINT_SELECT = new THREE.Color("#3A6B9C");

/** 관절형 건축 수채화 참가자 군중(InstancedMesh 11개 — 60 FPS 유지) */
function ArticulatedCrowdInner({
  manifest,
  liveFrameRef,
  selectedAgent,
  hoveredAgent,
  selectedPosRef,
  onSelectAgent,
  onHoverAgent,
  onHoverEnd,
  customGeometry,
}: {
  manifest: Manifest;
  liveFrameRef: RefObject<LiveFrameData | null>;
  selectedAgent: number | null;
  hoveredAgent: number | null;
  selectedPosRef: RefObject<THREE.Vector3 | null>;
  onSelectAgent: (index: number) => void;
  onHoverAgent: (index: number, clientX: number, clientY: number) => void;
  onHoverEnd: () => void;
  customGeometry?: THREE.BufferGeometry | null;
}) {
  const count = manifest.n_agents;

  const torsoRef = useRef<THREE.InstancedMesh>(null);
  const headRef = useRef<THREE.InstancedMesh>(null);
  const hairRef = useRef<THREE.InstancedMesh>(null);
  const leftArmRef = useRef<THREE.InstancedMesh>(null);
  const rightArmRef = useRef<THREE.InstancedMesh>(null);
  const leftThighRef = useRef<THREE.InstancedMesh>(null);
  const rightThighRef = useRef<THREE.InstancedMesh>(null);
  const leftShinRef = useRef<THREE.InstancedMesh>(null);
  const rightShinRef = useRef<THREE.InstancedMesh>(null);
  const drinkRef = useRef<THREE.InstancedMesh>(null);
  const shadowRef = useRef<THREE.InstancedMesh>(null);

  const guestTraits = useMemo(
    () =>
      Array.from({ length: count }, (_, i) => ({
        outfit: new THREE.Color(WATERCOLOR_OUTFITS[i % WATERCOLOR_OUTFITS.length]),
        skin: new THREE.Color(SKIN_TONES[(i * 3) % SKIN_TONES.length]),
        hair: new THREE.Color(HAIR_TONES[(i * 7) % HAIR_TONES.length]),
        heightScale: 0.94 + ((i * 19) % 13) * 0.01,
        phase: (i * 1.73) % (Math.PI * 2),
      })),
    [count],
  );

  // 건축 수채화 전용 머티리얼 (얇은 펜 실루엣 윤곽 + 물감 고임 + 무광)
  const mats = useMemo(() => {
    const outfitMat = createWatercolorStandardMaterial(
      { color: "#ffffff", roughness: 0.92, metalness: 0.02 },
      { poolStrength: 0.24, inkRim: 0.44, washNoise: 0.13, shadowTintMix: 0.45 },
    );
    const skinMat = createWatercolorStandardMaterial(
      { color: "#ffffff", roughness: 0.92, metalness: 0.0 },
      { poolStrength: 0.18, inkRim: 0.36, washNoise: 0.08, shadowTintMix: 0.38 },
    );
    const hairMat = createWatercolorStandardMaterial(
      { color: "#ffffff", roughness: 0.94, metalness: 0.02 },
      { poolStrength: 0.26, inkRim: 0.38, washNoise: 0.1, shadowTintMix: 0.35 },
    );
    const legMat = createWatercolorStandardMaterial(
      { color: "#ffffff", roughness: 0.94, metalness: 0.02 },
      { poolStrength: 0.2, inkRim: 0.36, washNoise: 0.1, shadowTintMix: 0.48 },
    );
    const drinkMat = createWatercolorStandardMaterial(
      { color: "#E6A954", emissive: "#D4882E", emissiveIntensity: 0.32, roughness: 0.72 },
      { poolStrength: 0.2, inkRim: 0.48, washNoise: 0.08 },
    );
    return { outfitMat, skinMat, hairMat, legMat, drinkMat };
  }, []);

  useEffect(() => {
    return () => {
      Object.values(mats).forEach((m) => m.dispose());
    };
  }, [mats]);

  const geoms = useMemo(() => {
    const chest = new THREE.CylinderGeometry(0.16, 0.132, 0.44, 12);
    chest.scale(1.1, 1, 0.72);
    chest.translate(0, 0.28, 0);
    const shoulders = new THREE.SphereGeometry(0.16, 12, 8);
    shoulders.scale(1.2, 0.46, 0.74);
    shoulders.translate(0, 0.47, 0);
    const hip = new THREE.CylinderGeometry(0.132, 0.142, 0.12, 10);
    hip.scale(1.05, 1, 0.74);
    hip.translate(0, 0.04, 0);
    const torso = mergeParts([chest, shoulders, hip]);

    const neck = new THREE.CylinderGeometry(0.052, 0.058, 0.09, 8);
    neck.translate(0, 0.03, 0);
    const cranium = new THREE.SphereGeometry(0.132, 14, 10);
    cranium.scale(0.95, 1.05, 0.98);
    cranium.translate(0, 0.165, 0.008);
    const head = mergeParts([neck, cranium]);

    const cap = new THREE.SphereGeometry(0.142, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.62);
    cap.scale(0.98, 1.05, 1.03);
    cap.rotateX(-0.32);
    cap.translate(0, 0.18, -0.012);
    const backHair = new THREE.SphereGeometry(0.122, 10, 8);
    backHair.scale(0.96, 0.95, 0.7);
    backHair.translate(0, 0.14, -0.066);
    const hair = mergeParts([cap, backHair]);

    const armUpper = new THREE.CapsuleGeometry(0.046, 0.34, 4, 8);
    armUpper.translate(0, -0.21, 0);
    const hand = new THREE.SphereGeometry(0.044, 8, 6);
    hand.translate(0, -0.43, 0.01);
    const arm = mergeParts([armUpper, hand]);

    const thigh = new THREE.CapsuleGeometry(0.064, 0.28, 4, 8);
    thigh.translate(0, -0.19, 0);

    const calf = new THREE.CapsuleGeometry(0.052, 0.28, 4, 8);
    calf.translate(0, -0.19, 0);
    const shoe = new THREE.BoxGeometry(0.092, 0.065, 0.185);
    shoe.translate(0, -0.37, 0.042);
    const shin = mergeParts([calf, shoe]);

    const glass = new THREE.CylinderGeometry(0.042, 0.03, 0.13, 10);
    glass.translate(0, 0.05, 0);
    const rim = new THREE.TorusGeometry(0.042, 0.006, 6, 10);
    rim.rotateX(Math.PI / 2);
    rim.translate(0, 0.115, 0);
    const drink = mergeParts([glass, rim]);

    // 수채화 바닥 그림자 웅덩이(살짝 타원형)
    const shadow = new THREE.CircleGeometry(0.35, 18);
    shadow.rotateX(-Math.PI / 2);
    shadow.scale(1.12, 1, 0.88);

    return { torso, head, hair, arm, thigh, shin, drink, shadow };
  }, []);

  useEffect(() => {
    return () => {
      Object.values(geoms).forEach((g) => g.dispose());
    };
  }, [geoms]);

  useLayoutEffect(() => {
    const tmp = new THREE.Color();
    for (let i = 0; i < count; i++) {
      const tr = guestTraits[i];
      torsoRef.current?.setColorAt(i, tr.outfit);
      leftArmRef.current?.setColorAt(i, tr.outfit);
      rightArmRef.current?.setColorAt(i, tr.outfit);
      headRef.current?.setColorAt(i, tr.skin);
      hairRef.current?.setColorAt(i, tr.hair);
      tmp.setHex(TROUSER_TONES[i % TROUSER_TONES.length]);
      leftThighRef.current?.setColorAt(i, tmp);
      rightThighRef.current?.setColorAt(i, tmp);
      leftShinRef.current?.setColorAt(i, tmp);
      rightShinRef.current?.setColorAt(i, tmp);
    }
    [torsoRef, headRef, hairRef, leftArmRef, rightArmRef, leftThighRef, rightThighRef, leftShinRef, rightShinRef].forEach((r) => {
      if (r.current?.instanceColor) r.current.instanceColor.needsUpdate = true;
    });
  }, [count, guestTraits]);

  const rootM = useMemo(() => new THREE.Matrix4(), []);
  const localM = useMemo(() => new THREE.Matrix4(), []);
  const partM = useMemo(() => new THREE.Matrix4(), []);
  const thighM = useMemo(() => new THREE.Matrix4(), []);
  const handM = useMemo(() => new THREE.Matrix4(), []);
  const posV = useMemo(() => new THREE.Vector3(), []);
  const sclV = useMemo(() => new THREE.Vector3(), []);
  const quat = useMemo(() => new THREE.Quaternion(), []);
  const euler = useMemo(() => new THREE.Euler(), []);
  const tmpColor = useMemo(() => new THREE.Color(), []);
  const zeroM = useMemo(() => new THREE.Matrix4().makeScale(0, 0, 0), []);
  const animTimeRef = useRef(0);

  useFrame((_, delta) => {
    const frame = liveFrameRef.current;
    const torso = torsoRef.current;
    if (!frame || !torso) return;

    animTimeRef.current += Math.min(delta, 0.05);
    const tReal = animTimeRef.current;
    const tSim = frame.seconds;
    const agents = frame.agents;
    const djBeat = tReal * 12.9;
    let foundSelected = false;

    const setPart = (
      mesh: THREE.InstancedMesh | null,
      i: number,
      parent: THREE.Matrix4,
      lx: number,
      ly: number,
      lz: number,
      rx: number,
      ry: number,
      rz: number,
      sx = 1,
      sy = 1,
      sz = 1,
      outMatrix?: THREE.Matrix4,
    ) => {
      if (!mesh) return;
      euler.set(rx, ry, rz, "YXZ");
      quat.setFromEuler(euler);
      posV.set(lx, ly, lz);
      sclV.set(sx, sy, sz);
      localM.compose(posV, quat, sclV);
      partM.multiplyMatrices(parent, localM);
      mesh.setMatrixAt(i, partM);
      if (outMatrix) outMatrix.copy(partM);
    };

    for (let i = 0; i < count; i++) {
      const a = agents[i];
      const hidden = !a || !a.visible || Number.isNaN(a.x);
      if (hidden) {
        torso.setMatrixAt(i, zeroM);
        headRef.current?.setMatrixAt(i, zeroM);
        hairRef.current?.setMatrixAt(i, zeroM);
        leftArmRef.current?.setMatrixAt(i, zeroM);
        rightArmRef.current?.setMatrixAt(i, zeroM);
        leftThighRef.current?.setMatrixAt(i, zeroM);
        rightThighRef.current?.setMatrixAt(i, zeroM);
        leftShinRef.current?.setMatrixAt(i, zeroM);
        rightShinRef.current?.setMatrixAt(i, zeroM);
        drinkRef.current?.setMatrixAt(i, zeroM);
        shadowRef.current?.setMatrixAt(i, zeroM);
        continue;
      }

      const tr = guestTraits[i];
      const isSel = selectedAgent === i;
      const isHov = hoveredAgent === i;
      const hs = tr.heightScale * (isSel ? 1.07 : isHov ? 1.04 : 1.0);

      const seated = a.action === "seated_talk" && a.seatPose !== null;
      const px = seated && a.seatPose ? a.seatPose.x : a.x;
      const pz = -(seated && a.seatPose ? a.seatPose.y : a.y);
      const yaw = seated && a.seatPose ? a.seatPose.yaw : a.heading;
      const spd = Math.min(a.speedMps, 1.8);
      const walking = !seated && (a.action === "walking" || a.action === "carrying_drink" || a.action === "exiting") && spd > 0.08;

      const stridePhase = tSim * 3.8 + tReal * 5.6 + tr.phase;
      const strideAmp = walking ? Math.min(1, spd * 0.95) : 0;
      const walkBob = walking ? Math.abs(Math.sin(stridePhase)) * 0.045 * strideAmp : 0;
      const djBounce = a.action === "watch_dj" ? Math.abs(Math.sin(djBeat * 0.5 + tr.phase)) * 0.075 : 0;
      const idleBreath = Math.sin(tReal * 2.1 + tr.phase) * 0.012;

      const pelvisY = (seated ? 0.49 : 0.78 + walkBob + djBounce + idleBreath) * hs;
      const torsoPitch = seated ? 0.08 : a.action === "watch_dj" ? -0.06 : walking ? 0.05 : 0;

      if (customGeometry) {
        euler.set(0, yaw, 0);
        quat.setFromEuler(euler);
        posV.set(px, walkBob + djBounce, pz);
        sclV.setScalar(hs);
        rootM.compose(posV, quat, sclV);
        torso.setMatrixAt(i, rootM);
      } else {
        euler.set(torsoPitch, yaw, 0, "YXZ");
        quat.setFromEuler(euler);
        posV.set(px, pelvisY, pz);
        sclV.setScalar(hs);
        rootM.compose(posV, quat, sclV);
        torso.setMatrixAt(i, rootM);

        let headYaw = Math.sin(tReal * 1.4 + tr.phase) * 0.14;
        let headPitch = 0;
        if (a.action === "watch_dj") {
          headPitch = Math.sin(djBeat + tr.phase) * 0.16;
          headYaw = Math.sin(djBeat * 0.25 + tr.phase) * 0.22;
        } else if (a.action === "seated_talk") {
          headYaw = Math.sin(tReal * 1.9 + tr.phase) * 0.32;
          headPitch = Math.sin(tReal * 3.1 + tr.phase) * 0.08;
        } else if (a.action === "checkin_scan" || a.action === "pickup_drink") {
          headPitch = 0.18;
          headYaw = 0;
        } else if (a.action === "photo_pose") {
          headYaw = 0;
          headPitch = -0.08;
        }
        setPart(headRef.current, i, rootM, 0, 0.54, 0, headPitch, headYaw, 0);
        setPart(hairRef.current, i, rootM, 0, 0.54, 0, headPitch, headYaw, 0);

        let lArmX = 0.06;
        let lArmZ = 0.12;
        let rArmX = 0.06;
        let rArmZ = -0.12;

        if (walking) {
          lArmX = Math.sin(stridePhase) * 0.58 * strideAmp;
          rArmX = -Math.sin(stridePhase) * 0.58 * strideAmp;
          if (a.holdingItem === "drink") {
            rArmX = -1.04 + Math.sin(stridePhase) * 0.06;
            rArmZ = -0.14;
          }
        } else if (a.action === "checkin_scan") {
          rArmX = -1.12 + Math.sin(tReal * 4.5 + tr.phase) * 0.12;
          rArmZ = -0.08;
          lArmX = -0.22;
        } else if (a.action === "pickup_drink") {
          const reach = a.progress < 0.55 ? -1.18 : -0.96;
          rArmX = reach + Math.sin(tReal * 3.2) * 0.08;
          rArmZ = -0.1;
          lArmX = -0.28;
        } else if (a.action === "watch_dj") {
          const pump = Math.sin(djBeat + tr.phase) * 0.34;
          lArmX = -2.4 + pump;
          lArmZ = 0.28;
          rArmX = -2.4 - pump * 0.85;
          rArmZ = -0.28;
        } else if (a.action === "photo_pose") {
          rArmX = -2.1 + Math.sin(tReal * 2.5 + tr.phase) * 0.12;
          rArmZ = -0.45;
          lArmX = -0.4;
          lArmZ = 0.3;
        } else if (a.action === "seated_talk") {
          if (seated) {
            lArmX = -0.44 + Math.sin(tReal * 2.1 + tr.phase) * 0.14;
            lArmZ = 0.12;
            rArmX = a.holdingItem === "drink" ? -0.82 + Math.sin(tReal * 1.4 + tr.phase) * 0.1 : -0.42 + Math.cos(tReal * 1.9 + tr.phase) * 0.15;
            rArmZ = -0.12;
          } else {
            lArmX = -0.18 + Math.sin(tReal * 2.0 + tr.phase) * 0.12;
            lArmZ = 0.1;
            rArmX = a.holdingItem === "drink" ? -0.88 + Math.sin(tReal * 1.4 + tr.phase) * 0.08 : -0.2 + Math.cos(tReal * 1.8 + tr.phase) * 0.12;
            rArmZ = -0.1;
          }
        } else if (a.action === "play_game") {
          lArmX = -0.58 + Math.sin(tReal * 5.2 + tr.phase) * 0.14;
          rArmX = -0.68 + Math.cos(tReal * 5.8 + tr.phase) * 0.18;
        } else if (a.action === "order_wait") {
          lArmX = -0.12;
          lArmZ = 0.08;
          rArmX = a.holdingItem === "drink" ? -0.86 : -0.24 + Math.sin(tReal * 1.5 + tr.phase) * 0.06;
          rArmZ = -0.08;
        }

        setPart(leftArmRef.current, i, rootM, 0.22, 0.45, 0, lArmX, 0, lArmZ);
        setPart(rightArmRef.current, i, rootM, -0.22, 0.45, 0, rArmX, 0, rArmZ, 1, 1, 1, handM);

        if (drinkRef.current) {
          if (a.holdingItem === "drink") {
            setPart(drinkRef.current, i, handM, 0, -0.42, 0.05, -rArmX * 0.88, 0, 0);
          } else {
            drinkRef.current.setMatrixAt(i, zeroM);
          }
        }

        if (seated) {
          setPart(leftThighRef.current, i, rootM, 0.092, 0.02, 0.04, -1.46, 0.06, 0, 1, 0.96, 1, thighM);
          setPart(leftShinRef.current, i, thighM, 0, -0.35, 0, 1.44, 0, 0);
          setPart(rightThighRef.current, i, rootM, -0.092, 0.02, 0.04, -1.46, -0.06, 0, 1, 0.96, 1, thighM);
          setPart(rightShinRef.current, i, thighM, 0, -0.35, 0, 1.44, 0, 0);
        } else if (walking) {
          const lLeg = -Math.sin(stridePhase) * 0.56 * strideAmp;
          const rLeg = Math.sin(stridePhase) * 0.56 * strideAmp;
          const lKnee = Math.max(0, Math.cos(stridePhase)) * 0.48 * strideAmp;
          const rKnee = Math.max(0, -Math.cos(stridePhase)) * 0.48 * strideAmp;
          setPart(leftThighRef.current, i, rootM, 0.086, 0.01, 0, lLeg, 0, 0, 1, 1, 1, thighM);
          setPart(leftShinRef.current, i, thighM, 0, -0.36, 0, lKnee, 0, 0);
          setPart(rightThighRef.current, i, rootM, -0.086, 0.01, 0, rLeg, 0, 0, 1, 1, 1, thighM);
          setPart(rightShinRef.current, i, thighM, 0, -0.36, 0, rKnee, 0, 0);
        } else {
          const kneeFlex = a.action === "watch_dj" ? Math.abs(Math.sin(djBeat * 0.5 + tr.phase)) * 0.14 : 0.02;
          setPart(leftThighRef.current, i, rootM, 0.088, 0.01, 0, -kneeFlex, 0.04, 0, 1, 1, 1, thighM);
          setPart(leftShinRef.current, i, thighM, 0, -0.36, 0, kneeFlex * 1.4, 0, 0);
          setPart(rightThighRef.current, i, rootM, -0.088, 0.01, 0, -kneeFlex, -0.04, 0, 1, 1, 1, thighM);
          setPart(rightShinRef.current, i, thighM, 0, -0.36, 0, kneeFlex * 1.4, 0, 0);
        }
      }

      tmpColor.copy(tr.outfit);
      if (isSel) tmpColor.lerp(TINT_SELECT, 0.52);
      else if (a.action === "order_wait") tmpColor.lerp(TINT_QUEUE, 0.36);
      else if (a.action === "checkin_scan") tmpColor.lerp(TINT_CHECKIN, 0.28);
      else if (a.action === "watch_dj") tmpColor.lerp(TINT_DJ, 0.22);
      else if (a.action === "photo_pose") tmpColor.lerp(TINT_PHOTO, 0.25);

      torso.setColorAt(i, tmpColor);
      leftArmRef.current?.setColorAt(i, tmpColor);
      rightArmRef.current?.setColorAt(i, tmpColor);

      // 수채화 바닥 그림자(방향광에 맞춰 살짝 오프셋)
      if (shadowRef.current) {
        posV.set(px - 0.08, 0.015, pz - 0.06);
        quat.identity();
        sclV.setScalar(isSel ? 1.25 : 1.0);
        localM.compose(posV, quat, sclV);
        shadowRef.current.setMatrixAt(i, localM);
      }

      if (isSel) {
        if (!selectedPosRef.current) selectedPosRef.current = new THREE.Vector3();
        selectedPosRef.current.set(px, 0, pz);
        foundSelected = true;
      }
    }

    if (!foundSelected) selectedPosRef.current = null;

    const meshes = [
      torsoRef.current,
      headRef.current,
      hairRef.current,
      leftArmRef.current,
      rightArmRef.current,
      leftThighRef.current,
      rightThighRef.current,
      leftShinRef.current,
      rightShinRef.current,
      drinkRef.current,
      shadowRef.current,
    ];
    for (const m of meshes) {
      if (!m) continue;
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
  });

  const handleClick = (event: ThreeEvent<MouseEvent>) => {
    if (event.instanceId === undefined) return;
    event.stopPropagation();
    onSelectAgent(event.instanceId);
  };

  const handleMove = (event: ThreeEvent<PointerEvent>) => {
    if (event.instanceId === undefined) return;
    event.stopPropagation();
    document.body.style.cursor = "pointer";
    onHoverAgent(event.instanceId, event.clientX, event.clientY);
  };

  const handleOut = () => {
    document.body.style.cursor = "";
    onHoverEnd();
  };

  return (
    <group>
      <instancedMesh
        ref={torsoRef}
        args={[customGeometry ?? geoms.torso, mats.outfitMat, count]}
        frustumCulled={false}
        castShadow
        receiveShadow
        onClick={handleClick}
        onPointerMove={handleMove}
        onPointerOut={handleOut}
      />

      {!customGeometry && (
        <>
          <instancedMesh ref={headRef} args={[geoms.head, mats.skinMat, count]} frustumCulled={false} castShadow raycast={() => null} />
          <instancedMesh ref={hairRef} args={[geoms.hair, mats.hairMat, count]} frustumCulled={false} castShadow raycast={() => null} />
          <instancedMesh ref={leftArmRef} args={[geoms.arm, mats.outfitMat, count]} frustumCulled={false} castShadow raycast={() => null} />
          <instancedMesh ref={rightArmRef} args={[geoms.arm, mats.outfitMat, count]} frustumCulled={false} castShadow raycast={() => null} />
          <instancedMesh ref={leftThighRef} args={[geoms.thigh, mats.legMat, count]} frustumCulled={false} castShadow raycast={() => null} />
          <instancedMesh ref={rightThighRef} args={[geoms.thigh, mats.legMat, count]} frustumCulled={false} castShadow raycast={() => null} />
          <instancedMesh ref={leftShinRef} args={[geoms.shin, mats.legMat, count]} frustumCulled={false} castShadow raycast={() => null} />
          <instancedMesh ref={rightShinRef} args={[geoms.shin, mats.legMat, count]} frustumCulled={false} castShadow raycast={() => null} />
          <instancedMesh ref={drinkRef} args={[geoms.drink, mats.drinkMat, count]} frustumCulled={false} raycast={() => null} />
        </>
      )}

      {/* 맑은 슬레이트 블루 수채화 바닥 그림자 */}
      <instancedMesh ref={shadowRef} args={[geoms.shadow, undefined, count]} frustumCulled={false} raycast={() => null}>
        <meshBasicMaterial color={WC_PALETTE.shadowSlate} transparent opacity={0.3} depthWrite={false} />
      </instancedMesh>
    </group>
  );
}

function CustomGlbCrowd(props: {
  url: string;
  manifest: Manifest;
  liveFrameRef: RefObject<LiveFrameData | null>;
  selectedAgent: number | null;
  hoveredAgent: number | null;
  selectedPosRef: RefObject<THREE.Vector3 | null>;
  onSelectAgent: (index: number) => void;
  onHoverAgent: (index: number, clientX: number, clientY: number) => void;
  onHoverEnd: () => void;
}) {
  const { url, ...rest } = props;
  const customGeometry = useNormalizedGlbGeometry(url, 1.68);
  return <ArticulatedCrowdInner {...rest} customGeometry={customGeometry} />;
}

export function ArticulatedCrowdAvatars(props: {
  manifest: Manifest;
  liveFrameRef: RefObject<LiveFrameData | null>;
  selectedAgent: number | null;
  hoveredAgent: number | null;
  selectedPosRef: RefObject<THREE.Vector3 | null>;
  onSelectAgent: (index: number) => void;
  onHoverAgent: (index: number, clientX: number, clientY: number) => void;
  onHoverEnd: () => void;
  avatarUrl?: string | null;
}) {
  const { avatarUrl, ...rest } = props;
  if (!avatarUrl) return <ArticulatedCrowdInner {...rest} />;
  return (
    <AvatarErrorBoundary fallback={<ArticulatedCrowdInner {...rest} />}>
      <Suspense fallback={<ArticulatedCrowdInner {...rest} />}>
        <CustomGlbCrowd url={avatarUrl} {...rest} />
      </Suspense>
    </AvatarErrorBoundary>
  );
}

function staffFacingYaw(staff: SceneStaff, objects: SceneObject[]): number {
  const target = objects.find((o) => o.id === staff.assigned_object);
  if (!target?.center) return 0;
  const dx = target.center[0] - staff.position[0];
  const dz = -(target.center[1] - staff.position[1]);
  if (target.size && target.size[1] > target.size[0] * 1.5 && Math.abs(dx) > 0.2) {
    return Math.atan2(dx, 0);
  }
  return Math.atan2(dx, dz);
}

/** 수채화 현장 운영 스태프(에스프레소 에이프런 + 테라코타/슬레이트 스태프 스트랩 + 펜 실루엣) */
function AnimatedStaffMember({
  staff,
  yaw,
  liveFrameRef,
}: {
  staff: SceneStaff;
  yaw: number;
  liveFrameRef: RefObject<LiveFrameData | null>;
}) {
  const rootRef = useRef<THREE.Group>(null);
  const headRef = useRef<THREE.Group>(null);
  const leftArmRef = useRef<THREE.Group>(null);
  const rightArmRef = useRef<THREE.Group>(null);

  const isReception = staff.role === "reception" || staff.assigned_object?.includes("reception");
  const isBar = staff.role === "food" || staff.assigned_object?.includes("bar");
  const isDj = staff.role === "stage" || staff.assigned_object?.includes("stage");

  const staffMats = useMemo(() => {
    const vestColor = isDj ? "#46586E" : "#564336";
    const accentColor = isDj ? "#4B769E" : "#C4754B";
    return {
      vest: createWatercolorStandardMaterial({ color: vestColor }, { inkRim: 0.45, poolStrength: 0.25 }),
      shirt: createWatercolorStandardMaterial({ color: "#F1E8D8" }, { inkRim: 0.42, poolStrength: 0.2 }),
      pants: createWatercolorStandardMaterial({ color: "#3D424B" }, { inkRim: 0.36 }),
      skin: createWatercolorStandardMaterial({ color: "#EBC8AF" }, { inkRim: 0.36 }),
      hair: createWatercolorStandardMaterial({ color: "#362C27" }, { inkRim: 0.38 }),
      accent: createWatercolorStandardMaterial({ color: accentColor }, { inkRim: 0.45 }),
      accentHex: accentColor,
    };
  }, [isDj]);

  useEffect(() => {
    return () => {
      staffMats.vest.dispose();
      staffMats.shirt.dispose();
      staffMats.pants.dispose();
      staffMats.skin.dispose();
      staffMats.hair.dispose();
      staffMats.accent.dispose();
    };
  }, [staffMats]);

  useFrame((state) => {
    const t = state.clock.elapsedTime;
    const frame = liveFrameRef.current;
    const stAct = staff.assigned_object ? frame?.stations.get(staff.assigned_object) : undefined;
    const busy = Boolean(stAct && (stAct.activeCount > 0 || stAct.queuedCount > 0));
    const djLive = Boolean(isDj && frame?.djActive);

    if (rootRef.current) {
      const bounce = djLive ? Math.abs(Math.sin(t * 6.4)) * 0.055 : Math.sin(t * 2.2) * 0.008;
      rootRef.current.position.y = bounce;
    }
    if (headRef.current) {
      if (djLive) {
        headRef.current.rotation.x = Math.sin(t * 12.8) * 0.16;
        headRef.current.rotation.y = Math.sin(t * 3.2) * 0.24;
      } else if (busy) {
        headRef.current.rotation.x = 0.12 + Math.sin(t * 3.0) * 0.05;
        headRef.current.rotation.y = Math.sin(t * 1.8) * 0.2;
      } else {
        headRef.current.rotation.x = 0;
        headRef.current.rotation.y = Math.sin(t * 0.9) * 0.18;
      }
    }
    if (leftArmRef.current && rightArmRef.current) {
      if (isReception) {
        rightArmRef.current.rotation.x = busy ? -1.12 + Math.sin(t * 4.2) * 0.22 : -0.4;
        rightArmRef.current.rotation.z = -0.08;
        leftArmRef.current.rotation.x = busy ? -0.58 : -0.18;
      } else if (isBar) {
        if (busy) {
          rightArmRef.current.rotation.x = -1.25 + Math.sin(t * 9.5) * 0.26;
          leftArmRef.current.rotation.x = -1.1 + Math.cos(t * 9.5) * 0.2;
        } else {
          rightArmRef.current.rotation.x = -0.45;
          leftArmRef.current.rotation.x = -0.35;
        }
      } else if (isDj) {
        if (djLive) {
          const hype = Math.sin(t * 1.6) > 0.35;
          leftArmRef.current.rotation.x = -0.92 + Math.sin(t * 8.0) * 0.14;
          rightArmRef.current.rotation.x = hype ? -2.3 + Math.sin(t * 12.8) * 0.28 : -0.96 + Math.cos(t * 8.0) * 0.15;
          rightArmRef.current.rotation.z = hype ? -0.34 : -0.06;
        } else {
          leftArmRef.current.rotation.x = -0.74;
          rightArmRef.current.rotation.x = -0.74;
          rightArmRef.current.rotation.z = -0.08;
        }
      } else {
        rightArmRef.current.rotation.x = busy ? -1.0 + Math.sin(t * 4.8) * 0.22 : -0.45;
        leftArmRef.current.rotation.x = busy ? -0.78 : -0.3;
      }
    }
  });

  return (
    <group position={[staff.position[0], 0, -staff.position[1]]} rotation={[0, yaw, 0]} raycast={() => null}>
      <group ref={rootRef}>
        <mesh position={[0.09, 0.39, 0]} castShadow material={staffMats.pants}>
          <capsuleGeometry args={[0.06, 0.62, 4, 8]} />
        </mesh>
        <mesh position={[-0.09, 0.39, 0]} castShadow material={staffMats.pants}>
          <capsuleGeometry args={[0.06, 0.62, 4, 8]} />
        </mesh>
        <mesh position={[0, 1.06, 0]} castShadow material={staffMats.vest}>
          <cylinderGeometry args={[0.17, 0.138, 0.48, 12]} />
        </mesh>
        <mesh position={[0, 1.22, 0.13]} material={staffMats.accent}>
          <boxGeometry args={[0.14, 0.13, 0.04]} />
        </mesh>

        <group ref={headRef} position={[0, 1.33, 0]}>
          <mesh position={[0, 0.16, 0]} castShadow material={staffMats.skin}>
            <sphereGeometry args={[0.136, 14, 10]} />
          </mesh>
          <mesh position={[0, 0.2, -0.02]} material={staffMats.hair}>
            <sphereGeometry args={[0.144, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.6]} />
          </mesh>
          {isDj && (
            <group position={[0, 0.18, 0]}>
              <mesh>
                <torusGeometry args={[0.152, 0.017, 8, 20, Math.PI]} />
                <meshStandardMaterial color={WC_PALETTE.inkLine} roughness={0.8} />
              </mesh>
              <mesh position={[0.152, -0.02, 0]} rotation={[0, 0, Math.PI / 2]} material={staffMats.accent}>
                <cylinderGeometry args={[0.048, 0.048, 0.038, 12]} />
              </mesh>
              <mesh position={[-0.152, -0.02, 0]} rotation={[0, 0, Math.PI / 2]} material={staffMats.accent}>
                <cylinderGeometry args={[0.048, 0.048, 0.038, 12]} />
              </mesh>
            </group>
          )}
        </group>

        <group ref={leftArmRef} position={[0.225, 1.24, 0]}>
          <mesh position={[0, -0.2, 0]} castShadow material={staffMats.shirt}>
            <capsuleGeometry args={[0.046, 0.34, 4, 8]} />
          </mesh>
        </group>

        <group ref={rightArmRef} position={[-0.225, 1.24, 0]}>
          <mesh position={[0, -0.2, 0]} castShadow material={staffMats.shirt}>
            <capsuleGeometry args={[0.046, 0.34, 4, 8]} />
          </mesh>
          {isReception && (
            <mesh position={[0, -0.43, 0.07]} rotation={[0.4, 0, 0]}>
              <boxGeometry args={[0.06, 0.11, 0.04]} />
              <meshStandardMaterial color="#4D8B80" roughness={0.75} />
            </mesh>
          )}
          {isBar && (
            <mesh position={[0, -0.42, 0.06]}>
              <cylinderGeometry args={[0.04, 0.03, 0.15, 12]} />
              <meshStandardMaterial color="#C8C4BA" roughness={0.65} />
            </mesh>
          )}
        </group>
      </group>

      {/* 스태프 수채 마커 바닥 링 */}
      <mesh position={[0, 0.018, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.3, 0.38, 24]} />
        <meshBasicMaterial color={staffMats.accentHex} transparent opacity={0.62} depthWrite={false} />
      </mesh>
    </group>
  );
}

export function ArticulatedStaff({
  staff,
  objects,
  liveFrameRef,
}: {
  staff: SceneStaff[];
  objects: SceneObject[];
  liveFrameRef: RefObject<LiveFrameData | null>;
}) {
  if (staff.length === 0) return null;
  return (
    <group>
      {staff.map((s) => (
        <AnimatedStaffMember key={s.id} staff={s} yaw={staffFacingYaw(s, objects)} liveFrameRef={liveFrameRef} />
      ))}
    </group>
  );
}

/**
 * 건축 도면 스타일 선택 피드백:
 * - 블루프린트 잉크(#3A6186) 얇은 제도선 와이어프레임 + 수채 마커 바닥 워시 + 과거/예정 이동 동선
 */
export function AgentSelectionFX({
  posRef,
  journey,
}: {
  posRef: RefObject<THREE.Vector3 | null>;
  journey: AgentJourney | null;
}) {
  const groupRef = useRef<THREE.Group>(null);
  const pulseRef = useRef<THREE.Mesh>(null);
  const boxGeom = useMemo(() => new THREE.BoxGeometry(0.74, 1.72, 0.74), []);
  const edgesGeom = useMemo(() => new THREE.EdgesGeometry(boxGeom), [boxGeom]);

  useEffect(() => {
    return () => {
      boxGeom.dispose();
      edgesGeom.dispose();
    };
  }, [boxGeom, edgesGeom]);

  useFrame((state) => {
    const pos = posRef.current;
    if (!groupRef.current) return;
    if (!pos) {
      groupRef.current.visible = false;
      return;
    }
    groupRef.current.visible = true;
    groupRef.current.position.set(pos.x, 0, pos.z);
    if (pulseRef.current) {
      const s = 1 + Math.sin(state.clock.elapsedTime * 3.8) * 0.12;
      pulseRef.current.scale.set(s, s, 1);
    }
  });

  const toLine = (pts: Coord[], y: number): [number, number, number][] => pts.map(([x, z]) => [x, y, -z]);
  const pastLine = journey && journey.past.length >= 2 ? toLine(journey.past, 0.048) : null;
  const futureLine = journey && journey.future.length >= 2 ? toLine(journey.future, 0.054) : null;
  const dest = journey && journey.future.length >= 2 ? journey.future[journey.future.length - 1] : null;

  return (
    <>
      <group ref={groupRef} visible={false} raycast={() => null}>
        <lineSegments position={[0, 0.88, 0]} geometry={edgesGeom}>
          <lineBasicMaterial color="#3A6186" transparent opacity={0.85} />
        </lineSegments>
        <mesh position={[0, 0.028, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <circleGeometry args={[0.56, 28]} />
          <meshBasicMaterial color="#5D84A8" transparent opacity={0.22} depthWrite={false} />
        </mesh>
        <mesh ref={pulseRef} position={[0, 0.034, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[0.45, 0.54, 32]} />
          <meshBasicMaterial color="#3A6186" transparent opacity={0.8} depthWrite={false} />
        </mesh>
      </group>

      {pastLine && <Line points={pastLine} color="#4A6F94" lineWidth={2.4} transparent opacity={0.75} raycast={() => null} />}
      {futureLine && <Line points={futureLine} color="#B85D3B" lineWidth={2.8} dashed dashSize={0.32} gapSize={0.2} raycast={() => null} />}
      {dest && (
        <mesh position={[dest[0], 0.045, -dest[1]]} rotation={[-Math.PI / 2, 0, 0]} raycast={() => null}>
          <ringGeometry args={[0.18, 0.3, 24]} />
          <meshBasicMaterial color="#B85D3B" transparent opacity={0.85} depthWrite={false} />
        </mesh>
      )}
    </>
  );
}
