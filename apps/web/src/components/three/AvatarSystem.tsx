"use client";

/**
 * Nyxera 토이 스케일 3D 캐릭터 시스템 + Blender 커스텀 .glb 아바타 교체 아키텍처.
 *
 * - 기본 모드: 3개의 InstancedMesh(몸통·머리·방향 바이저/어깨) + 바닥 그림자 디스크로
 *   수백 명을 4 드로우콜 60fps로 렌더합니다. 이동 방향 회전 + 속도 기반 걷기 바운스를 적용합니다.
 * - 커스텀 Blender .glb 확장: `/avatars/manifest.json`에 `participant` 또는 `staff` .glb 경로가
 *   등록되면 GLTFLoader + isolate()로 지오메트리를 읽어 바닥 정렬·정규화해 자동 교체합니다.
 */

import { Line } from "@react-three/drei";
import { useFrame, useLoader } from "@react-three/fiber";
import type { ThreeEvent } from "@react-three/fiber";
import { Component, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { isolate } from "@/components/walkthrough/isolate";
import { STATE_META, Trajectory } from "@/lib/playback";
import type { AgentJourney, Coord, Manifest, SceneStaff } from "@/lib/playback";

export type PlaybackClock = {
  seconds: number;
  playing: boolean;
  speed: number;
  /** 헤드리스 디렉터 모드에서는 시계가 자동으로 흐르지 않고 setPose 값만 정확히 따릅니다. */
  manual?: boolean;
};

export interface AvatarManifest {
  participant?: string | null;
  staff?: string | null;
}

/** `/avatars/manifest.json`이 있으면 읽어 커스텀 Blender 아바타 URL을 반환합니다. */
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

/** 커스텀 Blender .glb 아바타를 단일 정규화 BufferGeometry로 추출합니다(인스턴싱 60fps 유지). */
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

/**
 * Nyxera 토이 스케일 미니멀 3D 참가자 군중(InstancedMesh).
 * - 클릭(raycast) 시 정확한 `instanceId`(= 참가자 번호)를 선택 콜백으로 넘깁니다.
 * - `selectedAgent`의 현재 실시간 좌표를 `selectedPosRef`에 매 프레임 기록해 와이어프레임/글로우/추적 카메라가 0ms 지연으로 따라갑니다.
 */
function ToyAgentsInner({
  manifest,
  trajectory,
  clock,
  counts,
  selectedAgent,
  selectedPosRef,
  onSelectAgent,
  customGeometry,
}: {
  manifest: Manifest;
  trajectory: Trajectory;
  clock: RefObject<PlaybackClock>;
  counts: RefObject<Uint16Array>;
  selectedAgent: number | null;
  selectedPosRef: RefObject<THREE.Vector3 | null>;
  onSelectAgent: (index: number) => void;
  customGeometry?: THREE.BufferGeometry | null;
}) {
  const count = manifest.n_agents;
  const bodyMesh = useRef<THREE.InstancedMesh>(null);
  const headMesh = useRef<THREE.InstancedMesh>(null);
  const visorMesh = useRef<THREE.InstancedMesh>(null);
  const shadowMesh = useRef<THREE.InstancedMesh>(null);
  const dummy = useMemo(() => new THREE.Object3D(), []);

  // Nyxera 제한 팔레트: 이동=딥블루, 대기=앰버 옐로우, 체험=틸, 체류/퇴장=슬레이트
  const palette = useMemo(
    () => manifest.state_names.map((name) => new THREE.Color(STATE_META[name]?.hex ?? "#64748b")),
    [manifest.state_names],
  );
  const visible = useMemo(
    () => manifest.state_names.map((name) => STATE_META[name]?.visible ?? false),
    [manifest.state_names],
  );

  const xy = useMemo(() => new Float32Array(count * 2), [count]);
  const states = useMemo(() => new Uint8Array(count), [count]);
  const headings = useMemo(() => new Float32Array(count), [count]);
  const speeds = useMemo(() => new Float32Array(count), [count]);

  // 토이 스케일 부드러운 3D 실루엣(몸통/어깨 + 머리 + 방향 포인트)
  const geometries = useMemo(() => {
    const torso = new THREE.CapsuleGeometry(0.22, 0.52, 6, 12);
    torso.translate(0, 0.56, 0);
    const head = new THREE.SphereGeometry(0.2, 14, 10);
    head.translate(0, 1.24, 0);
    // 앞쪽(+Z)을 가리키는 미니멀 배지/바이저(방향 가독성)
    const visor = new THREE.BoxGeometry(0.22, 0.09, 0.14);
    visor.translate(0, 0.86, 0.19);
    const shadow = new THREE.CircleGeometry(0.32, 16);
    shadow.rotateX(-Math.PI / 2);
    return { torso, head, visor, shadow };
  }, []);

  useEffect(() => {
    return () => {
      geometries.torso.dispose();
      geometries.head.dispose();
      geometries.visor.dispose();
      geometries.shadow.dispose();
    };
  }, [geometries]);

  useLayoutEffect(() => {
    if (bodyMesh.current) bodyMesh.current.setColorAt(0, palette[0]);
  }, [palette]);

  useFrame((_, delta) => {
    const current = clock.current;
    const bodies = bodyMesh.current;
    if (!bodies) return;
    if (current.playing && !current.manual) {
      current.seconds = Math.min(current.seconds + Math.min(delta, 0.1) * current.speed, trajectory.durationSeconds);
      if (current.seconds >= trajectory.durationSeconds) current.playing = false;
    }
    trajectory.ensure(current.seconds);
    if (!trajectory.sample(current.seconds, xy, states, headings, speeds)) return;

    counts.current.fill(0);
    let foundSelected = false;

    for (let i = 0; i < count; i += 1) {
      const state = states[i];
      counts.current[state] += 1;
      const hidden = !visible[state] || Number.isNaN(xy[i * 2]);
      const px = xy[i * 2] || 0;
      const pz = -(xy[i * 2 + 1] || 0);
      const yaw = headings[i] || 0;
      const spd = Math.min(speeds[i] || 0, 1.8);
      const isSel = selectedAgent === i;
      const scale = hidden ? 0 : isSel ? 1.12 : 1.0;
      // 속도에 비례하는 부드러운 토이 스케일 걷기 바운스
      const bob = hidden ? 0 : Math.abs(Math.sin(current.seconds * 5.2 + i * 1.9)) * Math.min(spd, 1) * 0.055;

      dummy.position.set(px, bob, pz);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.setScalar(scale);
      dummy.updateMatrix();
      bodies.setMatrixAt(i, dummy.matrix);
      bodies.setColorAt(i, palette[state]);

      if (headMesh.current && visorMesh.current) {
        headMesh.current.setMatrixAt(i, dummy.matrix);
        visorMesh.current.setMatrixAt(i, dummy.matrix);
      }
      if (shadowMesh.current) {
        dummy.position.set(px, 0.028, pz);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.setScalar(hidden ? 0 : isSel ? 1.25 : 1.0);
        dummy.updateMatrix();
        shadowMesh.current.setMatrixAt(i, dummy.matrix);
      }

      if (isSel && !hidden) {
        if (!selectedPosRef.current) selectedPosRef.current = new THREE.Vector3();
        selectedPosRef.current.set(px, 0, pz);
        foundSelected = true;
      }
    }

    if (!foundSelected) selectedPosRef.current = null;

    bodies.instanceMatrix.needsUpdate = true;
    if (bodies.instanceColor) bodies.instanceColor.needsUpdate = true;
    if (headMesh.current) headMesh.current.instanceMatrix.needsUpdate = true;
    if (visorMesh.current) visorMesh.current.instanceMatrix.needsUpdate = true;
    if (shadowMesh.current) shadowMesh.current.instanceMatrix.needsUpdate = true;
  });

  const handleClick = (event: ThreeEvent<MouseEvent>) => {
    if (event.instanceId === undefined) return;
    event.stopPropagation();
    onSelectAgent(event.instanceId);
  };

  return (
    <group>
      <instancedMesh
        ref={bodyMesh}
        args={[customGeometry ?? geometries.torso, undefined, count]}
        frustumCulled={false}
        castShadow
        receiveShadow
        onClick={handleClick}
        onPointerOver={() => (document.body.style.cursor = "pointer")}
        onPointerOut={() => (document.body.style.cursor = "")}
      >
        <meshStandardMaterial roughness={0.62} metalness={0.04} />
      </instancedMesh>
      {!customGeometry && (
        <>
          <instancedMesh ref={headMesh} args={[geometries.head, undefined, count]} frustumCulled={false} castShadow raycast={() => null}>
            <meshStandardMaterial color="#f8ece0" roughness={0.68} metalness={0.02} />
          </instancedMesh>
          <instancedMesh ref={visorMesh} args={[geometries.visor, undefined, count]} frustumCulled={false} raycast={() => null}>
            <meshStandardMaterial color="#ffffff" roughness={0.4} metalness={0.05} />
          </instancedMesh>
        </>
      )}
      <instancedMesh ref={shadowMesh} args={[geometries.shadow, undefined, count]} frustumCulled={false} raycast={() => null}>
        <meshBasicMaterial color="#1e293b" transparent opacity={0.18} depthWrite={false} />
      </instancedMesh>
    </group>
  );
}

function CustomGlbCrowd({
  url,
  ...rest
}: {
  url: string;
  manifest: Manifest;
  trajectory: Trajectory;
  clock: RefObject<PlaybackClock>;
  counts: RefObject<Uint16Array>;
  selectedAgent: number | null;
  selectedPosRef: RefObject<THREE.Vector3 | null>;
  onSelectAgent: (index: number) => void;
}) {
  const customGeometry = useNormalizedGlbGeometry(url, 1.68);
  return <ToyAgentsInner {...rest} customGeometry={customGeometry} />;
}

export function CrowdAvatars(props: {
  manifest: Manifest;
  trajectory: Trajectory;
  clock: RefObject<PlaybackClock>;
  counts: RefObject<Uint16Array>;
  selectedAgent: number | null;
  selectedPosRef: RefObject<THREE.Vector3 | null>;
  onSelectAgent: (index: number) => void;
  avatarUrl?: string | null;
}) {
  const { avatarUrl, ...rest } = props;
  if (!avatarUrl) return <ToyAgentsInner {...rest} />;
  return (
    <AvatarErrorBoundary fallback={<ToyAgentsInner {...rest} />}>
      <Suspense fallback={<ToyAgentsInner {...rest} />}>
        <CustomGlbCrowd url={avatarUrl} {...rest} />
      </Suspense>
    </AvatarErrorBoundary>
  );
}

/** 운영 스태프 3D 캐릭터 — Nyxera Rule 3: 현장에서 일하는 운영 인력만 선명한 앰버 옐로우 포인트 */
export function StaffAvatars({ staff }: { staff: SceneStaff[] }) {
  if (staff.length === 0) return null;
  return (
    <group>
      {staff.map((s) => (
        <group key={s.id} position={[s.position[0], 0, -s.position[1]]}>
          <mesh position={[0, 0.56, 0]} castShadow receiveShadow>
            <capsuleGeometry args={[0.23, 0.54, 6, 12]} />
            <meshStandardMaterial color="#f59e0b" roughness={0.5} metalness={0.06} />
          </mesh>
          <mesh position={[0, 1.25, 0]} castShadow>
            <sphereGeometry args={[0.2, 14, 10]} />
            <meshStandardMaterial color="#fef3c7" roughness={0.62} />
          </mesh>
          <mesh position={[0, 0.032, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={() => null}>
            <ringGeometry args={[0.3, 0.42, 24]} />
            <meshBasicMaterial color="#f59e0b" transparent opacity={0.65} depthWrite={false} />
          </mesh>
        </group>
      ))}
    </group>
  );
}

/**
 * 게임형 선택 피드백 (Nyxera Rule 5):
 * - 선택된 참가자 주위에 얇은 블루 와이어프레임 박스 + 바닥 펄스 글로우 + 실제 JuPedSim 이동 동선(과거 실선 / 예정 점선)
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
  const boxGeom = useMemo(() => new THREE.BoxGeometry(0.76, 1.62, 0.76), []);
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
      const s = 1 + Math.sin(state.clock.elapsedTime * 3.8) * 0.14;
      pulseRef.current.scale.set(s, s, 1);
    }
  });

  const toLine = (pts: Coord[], y: number): [number, number, number][] => pts.map(([x, z]) => [x, y, -z]);
  const pastLine = journey && journey.past.length >= 2 ? toLine(journey.past, 0.048) : null;
  const futureLine = journey && journey.future.length >= 2 ? toLine(journey.future, 0.052) : null;
  const dest = journey && journey.future.length >= 2 ? journey.future[journey.future.length - 1] : null;

  return (
    <>
      <group ref={groupRef} visible={false} raycast={() => null}>
        {/* 얇은 블루 와이어프레임 박스 */}
        <lineSegments position={[0, 0.84, 0]} geometry={edgesGeom}>
          <lineBasicMaterial color="#2563eb" />
        </lineSegments>
        {/* 바닥 소프트 블루 글로우 */}
        <mesh position={[0, 0.036, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <circleGeometry args={[0.58, 28]} />
          <meshBasicMaterial color="#3b82f6" transparent opacity={0.28} depthWrite={false} />
        </mesh>
        {/* 펄스 외곽 링 */}
        <mesh ref={pulseRef} position={[0, 0.04, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[0.46, 0.56, 32]} />
          <meshBasicMaterial color="#2563eb" transparent opacity={0.85} depthWrite={false} />
        </mesh>
      </group>

      {/* 과거 이동 경로 (실선) */}
      {pastLine && (
        <Line points={pastLine} color="#2563eb" lineWidth={2.6} transparent opacity={0.75} raycast={() => null} />
      )}
      {/* 예정 이동 경로 (점선) */}
      {futureLine && (
        <Line points={futureLine} color="#0ea5e9" lineWidth={3.0} dashed dashSize={0.34} gapSize={0.2} raycast={() => null} />
      )}
      {/* 다음 목적지 비콘 */}
      {dest && (
        <mesh position={[dest[0], 0.055, -dest[1]]} rotation={[-Math.PI / 2, 0, 0]} raycast={() => null}>
          <ringGeometry args={[0.18, 0.3, 24]} />
          <meshBasicMaterial color="#0ea5e9" transparent opacity={0.9} depthWrite={false} />
        </mesh>
      )}
    </>
  );
}
