"use client";

/**
 * 건축 수채화(Ink & Wash) 관절형 3D 참가자 피규어 & 현장 운영 스태프 시스템.
 *
 * - 기본 리그는 양손을 묶어 전체 군중에 최대 12개 InstancedMesh를 사용합니다.
 * - 원색 장난감 톤 대신 유럽 건축 투시도에 들어가는 절제된 파스텔·뮤트 워시 팔레트(테라코타·세이지 올리브·슬레이트 데님·
 *   오커·더스티 로즈·리넨 크림) + 셰이더 내 Fresnel 펜 윤곽(`inkRim`)으로 드로우콜 추가 없이 손그림 인물 실루엣을 표현합니다.
 * - `/avatars/manifest.json`에 Blender 커스텀 .glb가 등록되면 수채화 셰이더를 입혀 자동 교체합니다.
 */

import { Line } from "@react-three/drei";
import { useFrame, useLoader, useThree } from "@react-three/fiber";
import type { ThreeEvent } from "@react-three/fiber";
import { Component, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { mergeParts } from "@/components/three/PropModels";
import { guestKind, heightScale, peopleGeometry } from "./peopleGeometry";
import { armBend, chatPose, conversationPose, eventIntervals, seatedPose, seatHeight } from "./eventPose";
import { humanProfiles } from "./humanProfiles";
import { createHumanFabric } from "./humanFabric";
import { isolate } from "@/components/walkthrough/isolate";
import { floorLevelAt } from "@/components/walkthrough/collision";
import type { AgentJourney, Coord, EventChat, Manifest, Scene } from "@/lib/playback";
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

export type EventVisitor = {
  visitor: number;
  x: number;
  y: number;
  yaw: number; // studio uses the rig convention, +Z forward
  state: string;
  speed?: number;
  start_s?: number;
  end_s?: number;
  partner?: number | null;
  seatHeight?: number;
  chat?: EventChat;
};
type CrowdAgent = Pick<AgentLiveState, "x" | "y" | "visible" | "rawState" | "action" | "seatPose" |
  "heading" | "speedMps" | "stationId" | "holdingItem" | "progress" | "chat"> & { visitorPose?: EventVisitor };
type CrowdFrame = { seconds: number; agents: CrowdAgent[] };
type CrowdManifest = Pick<Manifest, "n_agents" | "event"> & { scene: Pick<Scene, "objects" | "floor_levels"> };

/** Use the same rig, hands and simulation clock for a local studio rehearsal. */
export function EventVisitors({ people, seconds, capacity }: {
  people: EventVisitor[]; seconds: number; capacity: number;
}) {
  const invalidate = useThree(s => s.invalidate);
  const manifest = useMemo<CrowdManifest>(() => ({ n_agents: capacity, scene: { objects: [] } }), [capacity]);
  const frame = useRef<CrowdFrame | null>(null);
  const position = useRef<THREE.Vector3 | null>(null);
  useLayoutEffect(() => {
    const agents: CrowdAgent[] = [];
    for (const p of people) {
      agents[p.visitor] = {
        x: p.x, y: p.y, visible: true, heading: p.yaw, visitorPose: p, chat: p.chat,
        rawState: p.state, speedMps: p.speed ?? 1, action: p.state === "in_service" ? "checkin_scan"
          : p.state === "queued" ? "order_wait" : p.state === "exiting" ? "exiting" : "walking",
        holdingItem: "none", progress: 0, seatPose: null, stationId: null,
      };
    }
    frame.current = { seconds, agents };
    invalidate();
  }, [people, seconds, invalidate]);
  return <ArticulatedCrowdInner manifest={manifest} liveFrameRef={frame} studio
    selectedAgent={null} hoveredAgent={null} selectedPosRef={position}
    onSelectAgent={() => {}} onHoverAgent={() => {}} onHoverEnd={() => {}} />;
}

/** 부위별 인스턴스를 공유하는 수채화 스타일의 참가자 군중. */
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
  studio = false,
}: {
  manifest: CrowdManifest;
  liveFrameRef: RefObject<CrowdFrame | null>;
  selectedAgent: number | null;
  hoveredAgent: number | null;
  selectedPosRef: RefObject<THREE.Vector3 | null>;
  onSelectAgent: (index: number) => void;
  onHoverAgent: (index: number, clientX: number, clientY: number) => void;
  onHoverEnd: () => void;
  customGeometry?: THREE.BufferGeometry | null;
  studio?: boolean;
}) {
  const count = manifest.n_agents;
  const dense = count > 120;
  const eventMode = studio || !!manifest.event;
  const intervalAt = useMemo(() => manifest.event && eventIntervals(manifest.event.intervals, count), [manifest.event, count]);
  const seats = useMemo(() => new Map(manifest.scene.objects.map(o => [o.id, seatHeight(o)])), [manifest.scene]);
  const instanceAgents = useMemo(() => new Int32Array(count).fill(-1), [count]);
  const levels = useMemo(() => manifest.scene.floor_levels?.filter(z => z.walkable), [manifest.scene]);
  const raisedStations = useMemo(() => new Map(manifest.scene.objects.filter(o => o.base_m).map(o => [o.id, o.base_m!])), [manifest.scene]);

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
  const handsRef = useRef<THREE.InstancedMesh>(null);
  const shadowRef = useRef<THREE.InstancedMesh>(null);

  const guestTraits = useMemo(
    () =>
      Array.from({ length: count }, (_, i) => {
        const kind = guestKind(i), profile = humanProfiles[kind];
        const silver = kind==="olderWoman" || kind==="olderMan";
        const size = customGeometry ? 1 : heightScale(kind);
        return {
          kind,
          outfit: new THREE.Color(profile.top).lerp(new THREE.Color(WATERCOLOR_OUTFITS[i % WATERCOLOR_OUTFITS.length]), .42),
          skin: new THREE.Color(profile.skin).lerp(new THREE.Color(SKIN_TONES[(i * 3) % SKIN_TONES.length]), .45),
          hair: new THREE.Color(profile.hair).lerp(new THREE.Color(HAIR_TONES[(i * 7) % HAIR_TONES.length]), silver ? .12 : .45),
          trousers: new THREE.Color(profile.trousers).lerp(new THREE.Color(TROUSER_TONES[i % TROUSER_TONES.length]), .4),
          heightScale: size * (.97 + ((i * 19) % 13) * .005),
          widthScale: 0.96 + ((i * 17) % 11) * .009,
          phase: (i * 1.73) % (Math.PI * 2),
        };
      }),
    [count, customGeometry],
  );

  // 건축 수채화 전용 머티리얼 (얇은 펜 실루엣 윤곽 + 물감 고임 + 무광)
  const fabric = useMemo(() => !customGeometry && !dense ? createHumanFabric() : null, [customGeometry, dense]);
  useEffect(() => () => fabric?.dispose(), [fabric]);
  const mats = useMemo(() => {
    const cloth = fabric ? { map: fabric.map, normalMap: fabric.normalMap, roughnessMap: fabric.roughnessMap } : {};
    const outfitMat = createWatercolorStandardMaterial(
      { ...cloth, color: "#ffffff", vertexColors: !customGeometry, roughness: 0.92, metalness: 0.02 },
      { poolStrength: 0.24, inkRim: 0.44, washNoise: 0.13, shadowTintMix: 0.45 },
    );
    const skinMat = createWatercolorStandardMaterial(
      { color: "#ffffff", vertexColors: true, roughness: 0.92, metalness: 0.0 },
      { poolStrength: 0.18, inkRim: 0.36, washNoise: 0.08, shadowTintMix: 0.38 },
    );
    const hairMat = createWatercolorStandardMaterial(
      { color: "#ffffff", vertexColors: true, roughness: 0.94, metalness: 0.02 },
      { poolStrength: 0.26, inkRim: 0.38, washNoise: 0.1, shadowTintMix: 0.35 },
    );
    const legMat = createWatercolorStandardMaterial(
      { ...cloth, color: "#ffffff", vertexColors: true, roughness: 0.94, metalness: 0.02 },
      { poolStrength: 0.2, inkRim: 0.36, washNoise: 0.1, shadowTintMix: 0.48 },
    );
    const drinkMat = createWatercolorStandardMaterial(
      { color: "#E6A954", emissive: "#D4882E", emissiveIntensity: 0.32, roughness: 0.72 },
      { poolStrength: 0.2, inkRim: 0.48, washNoise: 0.08 },
    );
    return { outfitMat, skinMat, hairMat, legMat, drinkMat };
  }, [customGeometry, fabric]);

  useEffect(() => {
    return () => {
      Object.values(mats).forEach((m) => m.dispose());
    };
  }, [mats]);

  const { geoms, apply } = useMemo(() => {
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

    const people = peopleGeometry(dense ? "distance" : "full");
    return { geoms:{...people.base, drink, shadow}, apply:people.apply };
  }, [dense]);

  useEffect(() => {
    return () => {
      Object.values(geoms).forEach((g) => g.dispose());
    };
  }, [geoms]);

  useLayoutEffect(() => {
    instanceAgents.fill(-1);
    if (!customGeometry && count) {
      for (const mesh of [torsoRef.current, headRef.current, hairRef.current]) {
        if (!mesh) continue;
        mesh.count = count;
        apply(mesh, 0, guestTraits[0].kind);
      }
    }
    for (const ref of [torsoRef, headRef, hairRef, leftArmRef, rightArmRef, leftThighRef, rightThighRef,
      leftShinRef, rightShinRef, handsRef, drinkRef, shadowRef]) {
      if (ref.current) ref.current.count = 0;
    }
  }, [instanceAgents, customGeometry, apply, count, guestTraits]);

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
  const animTimeRef = useRef(0);

  useFrame((_, delta) => {
    const frame = liveFrameRef.current;
    const torso = torsoRef.current;
    if (!frame || !torso) return;

    animTimeRef.current += Math.min(delta, 0.05);
    const tSim = frame.seconds;
    const tReal = eventMode ? tSim : animTimeRef.current;
    const agents = frame.agents;
    const djBeat = tReal * 12.9;
    let foundSelected = false;
    let visibleCount = 0;
    let armCount = 0;
    let drinkCount = 0;
    let identityChanged = false;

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

    const scaleAt = (idx: number) => guestTraits[idx].heightScale *
      (selectedAgent === idx ? 1.07 : hoveredAgent === idx ? 1.04 : 1);
    const eyeHeight = (idx: number) => {
      const agent = agents[idx];
      const surface = levels?.length ? floorLevelAt(levels, agent) : 0;
      const scale = scaleAt(idx);
      if (agent.rawState !== "seated") return surface + 1.45 * scale;
      const seatId = intervalAt?.(idx, tSim)?.seat_id;
      const base = seatId ? raisedStations.get(seatId) ?? surface : surface;
      return base + (agent.visitorPose?.seatHeight ?? seats.get(seatId ?? "") ?? .45) + .738 * scale;
    };
    for (let agentIndex = 0; agentIndex < count; agentIndex++) {
      const a = agents[agentIndex];
      if (!a?.visible || Number.isNaN(a.x)) continue;
      const i = visibleCount++;
      const sleeve = armCount;
      const tr = guestTraits[agentIndex];
      if (instanceAgents[i] !== agentIndex) {
        instanceAgents[i] = agentIndex;
        identityChanged = true;
        if (!customGeometry && headRef.current && hairRef.current) {
          apply(torso, i, tr.kind);
          apply(headRef.current, i, tr.kind);
          apply(hairRef.current, i, tr.kind);
        }
        headRef.current?.setColorAt(i, tr.skin);
        handsRef.current?.setColorAt(i*2, tr.skin);
        handsRef.current?.setColorAt(i*2+1, tr.skin);
        hairRef.current?.setColorAt(i, tr.hair);
        leftThighRef.current?.setColorAt(i, tr.trousers);
        rightThighRef.current?.setColorAt(i, tr.trousers);
        leftShinRef.current?.setColorAt(i, tr.trousers);
        rightShinRef.current?.setColorAt(i, tr.trousers);
      }
      const isSel = selectedAgent === agentIndex;
      const hs = scaleAt(agentIndex);
      const interval = intervalAt?.(agentIndex, tSim);
      const phase = a.visitorPose ?? interval;
      const state = phase?.state ?? a.rawState;
      const elapsed = tSim - (phase?.start_s ?? 0);
      const remaining = (phase?.end_s ?? Infinity) - tSim;
      const peer = phase?.partner != null ? agents[phase.partner] : undefined;
      const paired = state === "talking" && peer?.visible;
      const seat = eventMode && state === "seated";
      const legacySeat = !eventMode && a.action === "seated_talk" ? a.seatPose : null;
      let px = legacySeat?.x ?? a.x;
      let pz = -(legacySeat?.y ?? a.y);
      const ground = levels?.length ? floorLevelAt(levels, { x: px, y: -pz }) : 0;
      const baseId = seat ? interval?.seat_id : legacySeat ? a.stationId : null;
      const bodyBase = baseId ? raisedStations.get(baseId) ?? ground : ground;
      // Replay yaw starts at plan +Y. Rig yaw starts at scene +Z (plan -Y).
      const heading = paired ? Math.atan2(peer.x - px, -pz - peer.y)
        : interval?.yaw != null ? Math.PI - interval.yaw : legacySeat?.yaw ?? a.heading;
      const sit = seat ? seatedPose(elapsed, remaining, hs,
        a.visitorPose?.seatHeight ?? seats.get(interval?.seat_id ?? "") ?? .45, tr.phase) : undefined;
      const chat = a.chat && !paired ? chatPose(a.chat, tSim, agentIndex, agents, eyeHeight, heading, sit) : undefined;
      const yaw = chat?.yaw ?? heading;
      if (sit) {
        px += Math.sin(yaw) * sit.forward;
        pz += Math.cos(yaw) * sit.forward;
      }
      const gesture = chat?.gesture ?? (paired && phase?.partner != null ? conversationPose(
        elapsed, remaining, agentIndex < phase.partner,
        Math.hypot(px - peer.x, -pz - peer.y), hs, scaleAt(phase.partner),
        levels?.length ? floorLevelAt(levels, peer) - ground : 0,
      ) : sit?.gesture);
      const seated = !!(sit || legacySeat);
      const spd = Math.min(a.speedMps, 1.8);
      const walking = !seated && !chat && !paired && state !== "standing" && (a.action === "walking" ||
        a.action === "carrying_drink" || a.action === "exiting" || state === "circulating" || state === "to_seat") && spd > 0.08;

      const stridePhase = (tSim * 3.8 + tReal * 5.6) / tr.heightScale + tr.phase;
      const strideAmp = walking ? Math.min(1, spd * 0.95) : 0;
      const walkBob = walking ? Math.abs(Math.sin(stridePhase)) * 0.045 * strideAmp : 0;
      const djBounce = a.action === "watch_dj" ? Math.abs(Math.sin(djBeat * 0.5 + tr.phase)) * 0.075 : 0;
      // Lower the hips on the long stride. Idle breathing should not lift the shoes.
      const pelvisY = sit ? sit.pelvis : legacySeat ? 0.49 : (0.785 - walkBob + djBounce) * hs;
      const torsoPitch = gesture ? gesture.lean : legacySeat ? 0.08 : a.action === "watch_dj" ? -0.06 : walking ? 0.05 :
        Math.sin(tReal * 2.1 + tr.phase) * .009;

      if (customGeometry) {
        euler.set(0, yaw, 0);
        quat.setFromEuler(euler);
        posV.set(px, bodyBase + walkBob + djBounce, pz);
        sclV.setScalar(hs);
        rootM.compose(posV, quat, sclV);
        torso.setMatrixAt(i, rootM);
      } else {
        euler.set(torsoPitch, yaw + (chat?.twist ?? 0), 0, "YXZ");
        quat.setFromEuler(euler);
        posV.set(px, bodyBase + pelvisY, pz);
        sclV.set(hs * tr.widthScale, hs, hs);
        rootM.compose(posV, quat, sclV);
        torso.setMatrixAt(i, rootM);

        let headYaw = Math.sin(tReal * 1.4 + tr.phase) * 0.14;
        let headPitch = 0;
        if (gesture) {
          headPitch = gesture.headPitch;
          headYaw = gesture.headYaw;
        } else if (a.action === "watch_dj") {
          headPitch = Math.sin(djBeat + tr.phase) * 0.16;
          headYaw = Math.sin(djBeat * 0.25 + tr.phase) * 0.22;
        } else if (a.action === "seated_talk" || a.action === "group_talk") {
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
        } else if (a.action === "seated_talk" || a.action === "group_talk") {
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

        if (gesture) {
          // Two sleeve instances per bent arm, batched in the existing draw.
          for (const side of [1, -1] as const) {
            const mesh = side === 1 ? leftArmRef.current : rightArmRef.current;
            const arm = armBend(side, side === 1 ? gesture.left : gesture.right);
            setPart(mesh, sleeve, rootM, side * .19, .47, 0,
              arm.upperX, arm.upperY, 0, 1, arm.upperScale, 1);
            setPart(mesh, sleeve + 1, rootM, side * .19 + arm.ex, .47 + arm.ey, arm.ez,
              arm.lowerX, arm.lowerY, 0, .86, arm.lowerScale, .86, handM);
            setPart(handsRef.current, i * 2 + (side === 1 ? 0 : 1), handM, 0, -.425, 0,
              0, 0, 0, 1 / .86, 1 / arm.lowerScale, 1 / .86);
          }
          armCount += 2;
        } else {
          setPart(leftArmRef.current, sleeve, rootM, .19, .47, 0, lArmX, 0, lArmZ, 1, 1, 1, handM);
          setPart(handsRef.current, i*2, handM, 0, -.425, 0, -.07, 0, 0);
          setPart(rightArmRef.current, sleeve, rootM, -.19, .47, 0, rArmX, 0, rArmZ, 1, 1, 1, handM);
          setPart(handsRef.current, i*2+1, handM, 0, -.425, 0, -.07, 0, 0);
          armCount++;
          if (drinkRef.current && a.holdingItem === "drink") {
            setPart(drinkRef.current, drinkCount++, handM, 0, -.486, .045, -rArmX * .94, 0, 0);
          }
        }

        if (chat) {
          // Rotate the chest around the pelvis without swivelling the chair or feet.
          euler.set(sit?.gesture.lean ?? 0, yaw, 0, "YXZ");
          quat.setFromEuler(euler);
          posV.set(px, bodyBase + pelvisY, pz);
          sclV.set(hs * tr.widthScale, hs, hs);
          rootM.compose(posV, quat, sclV);
        }
        if (sit) {
          const tilt = sit.thigh + sit.gesture.lean;
          setPart(leftThighRef.current, i, rootM, .078, 0, 0, -tilt, .055, 0, 1, 1, 1, thighM);
          setPart(leftShinRef.current, i, thighM, 0, -.36, 0, tilt, 0, 0);
          setPart(rightThighRef.current, i, rootM, -.078, 0, 0, -tilt, -.055, 0, 1, 1, 1, thighM);
          setPart(rightShinRef.current, i, thighM, 0, -.36, 0, tilt, 0, 0);
        } else if (seated) {
          setPart(leftThighRef.current, i, rootM, 0.092, 0.02, 0.04, -1.46, 0.06, 0, 1, 0.96, 1, thighM);
          setPart(leftShinRef.current, i, thighM, 0, -0.35, 0, 1.44, 0, 0);
          setPart(rightThighRef.current, i, rootM, -0.092, 0.02, 0.04, -1.46, -0.06, 0, 1, 0.96, 1, thighM);
          setPart(rightShinRef.current, i, thighM, 0, -0.35, 0, 1.44, 0, 0);
        } else if (walking) {
          const lLeg = -Math.sin(stridePhase) * 0.41 * strideAmp;
          const rLeg = Math.sin(stridePhase) * 0.41 * strideAmp;
          const lKnee = Math.max(0, Math.cos(stridePhase)) * 0.48 * strideAmp;
          const rKnee = Math.max(0, -Math.cos(stridePhase)) * 0.48 * strideAmp;
          setPart(leftThighRef.current, i, rootM, .078, 0, 0, lLeg, 0, 0, 1, 1, 1, thighM);
          setPart(leftShinRef.current, i, thighM, 0, -0.36, 0, lKnee, 0, 0);
          setPart(rightThighRef.current, i, rootM, -.078, 0, 0, rLeg, 0, 0, 1, 1, 1, thighM);
          setPart(rightShinRef.current, i, thighM, 0, -0.36, 0, rKnee, 0, 0);
        } else {
          const kneeFlex = a.action === "watch_dj" ? Math.abs(Math.sin(djBeat * 0.5 + tr.phase)) * 0.14 : 0.02;
          setPart(leftThighRef.current, i, rootM, .078, 0, 0, -kneeFlex, 0.04, 0, 1, 1, 1, thighM);
          setPart(leftShinRef.current, i, thighM, 0, -0.36, 0, kneeFlex * 1.4, 0, 0);
          setPart(rightThighRef.current, i, rootM, -.078, 0, 0, -kneeFlex, -0.04, 0, 1, 1, 1, thighM);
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
      for (let s = sleeve; s < armCount; s++) {
        leftArmRef.current?.setColorAt(s, tmpColor);
        rightArmRef.current?.setColorAt(s, tmpColor);
      }

      // 수채화 바닥 그림자(방향광에 맞춰 살짝 오프셋)
      if (shadowRef.current) {
        posV.set(px - 0.08, ground + 0.015, pz - 0.06);
        quat.identity();
        sclV.setScalar(hs * (isSel ? 1.15 : 1.0));
        localM.compose(posV, quat, sclV);
        shadowRef.current.setMatrixAt(i, localM);
      }

      if (isSel) {
        if (!selectedPosRef.current) selectedPosRef.current = new THREE.Vector3();
        selectedPosRef.current.set(px, bodyBase, pz);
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
      handsRef.current,
      drinkRef.current,
      shadowRef.current,
    ];
    for (const m of meshes) {
      if (!m) continue;
      m.count = m === drinkRef.current ? drinkCount : m === handsRef.current ? 2*visibleCount :
        m === leftArmRef.current || m === rightArmRef.current ? armCount : visibleCount;
      m.instanceMatrix.needsUpdate = true;
      if (identityChanged && m.morphTexture) m.morphTexture.needsUpdate = true;
      if (m.instanceColor && (identityChanged || m === torso || m === leftArmRef.current || m === rightArmRef.current)) {
        m.instanceColor.needsUpdate = true;
      }
    }
    // Ray picking uses the bounds of the visible people, also after a seek or a new arrival.
    torso.computeBoundingSphere();
  });

  const handleClick = (event: ThreeEvent<MouseEvent>) => {
    if (event.instanceId === undefined) return;
    event.stopPropagation();
    onSelectAgent(instanceAgents[event.instanceId]);
  };

  const handleMove = (event: ThreeEvent<PointerEvent>) => {
    if (event.instanceId === undefined) return;
    event.stopPropagation();
    document.body.style.cursor = "pointer";
    onHoverAgent(instanceAgents[event.instanceId], event.clientX, event.clientY);
  };

  const handleOut = () => {
    document.body.style.cursor = "";
    onHoverEnd();
  };

  return (
    <group>
      <instancedMesh
        name="participants"
        ref={torsoRef}
        args={[customGeometry ?? geoms.torso, mats.outfitMat, count]}
        frustumCulled={false}
        castShadow
        receiveShadow
        onClick={studio ? undefined : handleClick}
        onPointerMove={studio ? undefined : handleMove}
        onPointerOut={studio ? undefined : handleOut}
      />

      {!customGeometry && (
        <>
          <instancedMesh ref={headRef} args={[geoms.head, mats.skinMat, count]} frustumCulled={false} castShadow raycast={() => null} />
          <instancedMesh ref={handsRef} args={[geoms.hand, mats.skinMat, count*2]} frustumCulled={false} raycast={() => null} />
          <instancedMesh ref={hairRef} args={[geoms.hair, mats.hairMat, count]} frustumCulled={false} castShadow raycast={() => null} />
          <instancedMesh ref={leftArmRef} args={[geoms.arm, mats.outfitMat, eventMode ? count * 2 : count]} frustumCulled={false} castShadow raycast={() => null} />
          <instancedMesh ref={rightArmRef} args={[geoms.arm, mats.outfitMat, eventMode ? count * 2 : count]} frustumCulled={false} castShadow raycast={() => null} />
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
  // Imported avatars are rigid. Full rehearsals require animated knees and elbows.
  if (!avatarUrl || rest.manifest.event) return <ArticulatedCrowdInner {...rest} />;
  return (
    <AvatarErrorBoundary fallback={<ArticulatedCrowdInner {...rest} />}>
      <Suspense fallback={<ArticulatedCrowdInner {...rest} />}>
        <CustomGlbCrowd url={avatarUrl} {...rest} />
      </Suspense>
    </AvatarErrorBoundary>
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
    groupRef.current.position.copy(pos);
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
