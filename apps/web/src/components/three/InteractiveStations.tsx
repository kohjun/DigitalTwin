"use client";

/**
 * 건축 수채화(Ink & Wash) 5대 인터랙티브 행사 스테이션 + 외부 정규화 GLB 카탈로그 자동 연결 + 초소형 트레이싱지 미니핀.
 *
 * - 모든 프로시저럴 가구·의자·소파 및 `public/assets/props/catalog.json`에 등록된 외부 GLB에
 *   동일한 수채화 셰이더(`watercolorMaterial.ts`) + 30° 먹색/세피아 건축 펜 윤곽선(`#2F3540`)을 일괄 적용합니다.
 * - 5개 구역 실시간 인터랙션 유지:
 *   1) 입구 접수대: QR 스캔 수채 워시 펄스 링 + 홀로그램 빔 + 완료 링
 *   2) 바 · 케이터링: 원목 바·보틀·바 스툴 + 음료 슬라이딩 전달 + 병목 시 테라코타/앰버 수채 마커 경고 링
 *   3) 파티 테이블 / 홀덤 테이블 / 라운지: 실제 의자·소파 + 테이블 램프 + 음료 컵 + 대화 파동
 *   4) 무대 · DJ 존: 턴테이블 + 수채화 EQ 바 + 얇은 펜 트러스 + 반투명 수채 빛 워시 콘 + 바닥 음파 링
 *   5) 포토존: 테라코타 아치 + 3D 삼각대 카메라 + 촬영 피크 순간 따뜻한 종이빛 플래시 펄스
 */

import { Line } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import type { ThreeEvent } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { RefObject } from "react";
import * as THREE from "three";
import type { LiveFrameData } from "@/components/three/ArticulatedAvatars";
import { CatalogGlbProp } from "@/components/three/CatalogGlbProp";
import { buildPropParts, mergeParts, presetOf } from "@/components/three/PropModels";
import { matchCatalogProp, type PropCatalogIndex } from "@/lib/propCatalog";
import type { SceneObject } from "@/lib/playback";
import type { StationLiveActivity, StationMeta } from "@/lib/simEvents";
import { WC_PALETTE, createMergedInkEdges, createWatercolorStandardMaterial } from "@/lib/watercolorMaterial";

/** 유럽 카페 건축 수채화 톤 기본 안료 팔레트 (크림·원목·테라코타·올리브·슬레이트) */
function watercolorStationColor(obj: SceneObject, role: StationMeta["role"]): { body: string; accent: string } {
  switch (role) {
    case "reception":
      return { body: "#C2976B", accent: "#6E8570" };
    case "bar":
      return { body: "#B4835A", accent: "#6F5947" };
    case "stage":
      return { body: "#596D82", accent: "#C68F59" };
    case "photo":
      return { body: "#C48269", accent: "#E3CFAF" };
    case "game":
      return obj.model_preset === "table_poker"
        ? { body: "#68876D", accent: "#8C6345" }
        : { body: "#657B94", accent: "#504A45" };
    case "lounge":
      return { body: "#84947A", accent: "#B8885C" };
    case "table":
      return { body: "#C79A6B", accent: "#6B5747" };
    default:
      return { body: "#C8B8A2", accent: "#6F6459" };
  }
}

/** 수채화 프로시저럴 3D 가구 + 단일 병합 30° 펜 윤곽선 */
function WatercolorProceduralProp({
  st,
  onDown,
}: {
  st: StationMeta;
  onDown: (event: ThreeEvent<PointerEvent>) => void;
}) {
  const [w, d] = st.size;
  const h = Math.max(st.heightM, 0.04);
  const preset = presetOf({ type: st.obj.type, model_preset: st.obj.model_preset ?? null });
  const colors = watercolorStationColor(st.obj, st.role);

  const built = useMemo(() => {
    const parts = buildPropParts(preset, w, d, h);
    const bodyMat = createWatercolorStandardMaterial(
      { color: colors.body },
      { poolStrength: 0.25, washNoise: 0.13 },
    );
    const accentMat = createWatercolorStandardMaterial(
      { color: colors.accent },
      { poolStrength: 0.22, washNoise: 0.1 },
    );
    const glowMat = parts.glow
      ? createWatercolorStandardMaterial(
          { color: "#F6DCA6", emissive: "#E6AD5C", emissiveIntensity: 0.35 },
          { poolStrength: 0.15, washNoise: 0.06 },
        )
      : null;

    const group = new THREE.Group();
    const bodyMesh = new THREE.Mesh(parts.body, bodyMat);
    bodyMesh.castShadow = true;
    bodyMesh.receiveShadow = true;
    group.add(bodyMesh);

    if (parts.accent) {
      const accentMesh = new THREE.Mesh(parts.accent, accentMat);
      accentMesh.castShadow = true;
      accentMesh.receiveShadow = true;
      group.add(accentMesh);
    }
    if (parts.glow && glowMat) {
      const glowMesh = new THREE.Mesh(parts.glow, glowMat);
      group.add(glowMesh);
    }

    const inkEdges = createMergedInkEdges(group, {
      thresholdDeg: 30,
      color: WC_PALETTE.inkLine,
      opacity: 0.54,
    });
    if (inkEdges) group.add(inkEdges);

    return { group, parts, bodyMat, accentMat, glowMat, inkEdges };
  }, [preset, w, d, h, colors.body, colors.accent]);

  useEffect(() => {
    return () => {
      built.parts.body.dispose();
      built.parts.accent?.dispose();
      built.parts.glow?.dispose();
      built.bodyMat.dispose();
      built.accentMat.dispose();
      built.glowMat?.dispose();
      if (built.inkEdges) {
        built.inkEdges.geometry.dispose();
        (built.inkEdges.material as THREE.Material).dispose();
      }
    };
  }, [built]);

  return (
    <primitive
      object={built.group}
      onPointerDown={onDown}
      onClick={(e: ThreeEvent<MouseEvent>) => e.stopPropagation()}
    />
  );
}

/** 단일 카페 의자 지오메트리(좌판+등받이, 4다리, 펜 윤곽선)를 로컬 슬롯 좌표로 배치·병합해 드로우콜을 최소화합니다. */
function buildBatchedChairs(
  chairs: { x: number; z: number; yaw: number }[],
): { wood: THREE.BufferGeometry; frame: THREE.BufferGeometry; edges: THREE.BufferGeometry } | null {
  if (chairs.length === 0) return null;
  const woodParts: THREE.BufferGeometry[] = [];
  const frameParts: THREE.BufferGeometry[] = [];
  const edgeParts: THREE.BufferGeometry[] = [];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3(1, 1, 1);
  const up = new THREE.Vector3(0, 1, 0);

  const baseSeat = new THREE.BoxGeometry(0.42, 0.055, 0.42);
  baseSeat.translate(0, 0.44, 0);
  const baseBack = new THREE.BoxGeometry(0.4, 0.46, 0.05);
  baseBack.translate(0, 0.72, -0.18);
  const singleWood = mergeParts([baseSeat, baseBack]);
  const singleEdge = new THREE.EdgesGeometry(singleWood, 30);

  const legOffsets: [number, number][] = [
    [-0.17, -0.17],
    [0.17, -0.17],
    [-0.17, 0.17],
    [0.17, 0.17],
  ];
  const singleFrame = mergeParts(
    legOffsets.map(([lx, lz]) => {
      const leg = new THREE.CylinderGeometry(0.017, 0.015, 0.42, 6);
      leg.translate(lx, 0.21, lz);
      return leg;
    }),
  );

  for (const c of chairs) {
    pos.set(c.x, 0, c.z);
    q.setFromAxisAngle(up, c.yaw);
    m.compose(pos, q, scl);
    const wClone = singleWood.clone();
    wClone.applyMatrix4(m);
    woodParts.push(wClone);
    const fClone = singleFrame.clone();
    fClone.applyMatrix4(m);
    frameParts.push(fClone);
    const eClone = singleEdge.clone();
    eClone.applyMatrix4(m);
    edgeParts.push(eClone);
  }

  singleWood.dispose();
  singleFrame.dispose();
  singleEdge.dispose();

  const wood = mergeParts(woodParts);
  const frame = mergeParts(frameParts);
  // EdgesGeometry는 non-indexed position 전용이므로 단순 concat 병합
  const totalFloats = edgeParts.reduce((s, g) => s + g.attributes.position.array.length, 0);
  const edgeArr = new Float32Array(totalFloats);
  let offset = 0;
  for (const g of edgeParts) {
    const arr = g.attributes.position.array as Float32Array;
    edgeArr.set(arr, offset);
    offset += arr.length;
    g.dispose();
  }
  const edges = new THREE.BufferGeometry();
  edges.setAttribute("position", new THREE.BufferAttribute(edgeArr, 3));
  return { wood, frame, edges };
}

function WatercolorDrinkCup({ position }: { position: [number, number, number] }) {
  return (
    <group position={position} raycast={() => null}>
      <mesh position={[0, 0.065, 0]}>
        <cylinderGeometry args={[0.042, 0.03, 0.13, 10]} />
        <meshStandardMaterial color="#E5A24C" roughness={0.7} />
      </mesh>
    </group>
  );
}

/** 1) 입구 접수대: 체크인 태블릿 + 수채 에메랄드 QR 스캔 펄스 링 & 부드러운 워시 빔 */
function ReceptionFX({
  st,
  liveFrameRef,
}: {
  st: StationMeta;
  liveFrameRef: RefObject<LiveFrameData | null>;
}) {
  const pulseRef = useRef<THREE.Mesh>(null);
  const beamRef = useRef<THREE.Mesh>(null);
  const checkRef = useRef<THREE.Mesh>(null);
  const h = st.heightM;

  useFrame((state) => {
    const act = liveFrameRef.current?.stations.get(st.id);
    const active = Boolean(act && act.activeCount > 0);
    const prog = act?.progress ?? 0;
    const t = state.clock.elapsedTime;

    if (pulseRef.current) {
      pulseRef.current.visible = active;
      if (active) {
        const s = 0.75 + ((t * 1.4) % 1) * 1.45;
        pulseRef.current.scale.set(s, s, 1);
        const mat = pulseRef.current.material as THREE.MeshBasicMaterial;
        mat.opacity = Math.max(0, 1 - ((t * 1.4) % 1)) * 0.8;
      }
    }
    if (beamRef.current) {
      beamRef.current.visible = active;
      if (active) beamRef.current.scale.y = 0.72 + Math.sin(t * 7.2) * 0.22;
    }
    if (checkRef.current) {
      checkRef.current.visible = active && prog > 0.78;
      if (checkRef.current.visible) {
        checkRef.current.scale.setScalar(1 + Math.sin((prog - 0.78) * 14) * 0.16);
      }
    }
  });

  return (
    <group raycast={() => null}>
      <mesh position={[-0.32, h + 0.12, -0.05]} rotation={[-0.45, 0, 0]}>
        <boxGeometry args={[0.28, 0.2, 0.025]} />
        <meshStandardMaterial color="#587D9C" roughness={0.75} />
      </mesh>
      <mesh position={[0.28, h + 0.02, 0.12]}>
        <boxGeometry args={[0.24, 0.03, 0.24]} />
        <meshStandardMaterial color="#4D9482" roughness={0.75} />
      </mesh>
      <mesh position={[0.72, h + 0.15, 0]}>
        <cylinderGeometry args={[0.09, 0.06, 0.24, 12]} />
        <meshStandardMaterial color="#ECC682" emissive="#E0A854" emissiveIntensity={0.28} roughness={0.78} />
      </mesh>
      <mesh ref={pulseRef} position={[0.28, h + 0.045, 0.12]} rotation={[-Math.PI / 2, 0, 0]} visible={false}>
        <ringGeometry args={[0.14, 0.22, 28]} />
        <meshBasicMaterial color="#3B8E7A" transparent opacity={0.75} depthWrite={false} />
      </mesh>
      <mesh ref={beamRef} position={[0.28, h + 0.28, 0.12]} visible={false}>
        <cylinderGeometry args={[0.16, 0.08, 0.45, 16, 1, true]} />
        <meshBasicMaterial color="#4D9E8A" transparent opacity={0.22} side={THREE.DoubleSide} depthWrite={false} />
      </mesh>
      <mesh ref={checkRef} position={[0.28, h + 0.56, 0.12]} visible={false}>
        <torusGeometry args={[0.15, 0.024, 8, 24]} />
        <meshBasicMaterial color="#3D8A6B" />
      </mesh>
    </group>
  );
}

/** 2) 바 · 케이터링: 카페 보틀 쉘프 + 원목 바 스툴 + 음료 컵 전달 + 수채 마커 병목 경고 링 */
function BarFX({
  st,
  liveFrameRef,
}: {
  st: StationMeta;
  liveFrameRef: RefObject<LiveFrameData | null>;
}) {
  const [w, d] = st.size;
  const h = st.heightM;
  const drink1Ref = useRef<THREE.Group>(null);
  const drink2Ref = useRef<THREE.Group>(null);
  const alertRingRef = useRef<THREE.Mesh>(null);
  const isVertical = d > w * 1.4;
  const bottles = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const mesh = bottles.current;
    if (!mesh) return;
    const colors = ["#D1924E", "#6F9474", "#C77554", "#8FA1B3", "#CFA45E", "#7B8C6E"];
    const matrix = new THREE.Matrix4();
    [-0.85, -0.52, -0.2, 0.14, 0.48, 0.8].forEach((offset, i) => {
      mesh.setMatrixAt(i, matrix.makeTranslation(isVertical ? w * 0.28 : offset, h + 0.15, isVertical ? offset : -d * 0.28));
      mesh.setColorAt(i, new THREE.Color(colors[i]));
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [isVertical, w, d, h]);

  const stools = useMemo(() => {
    const seats: THREE.BufferGeometry[] = [];
    const frames: THREE.BufferGeometry[] = [];
    for (const offset of [-0.78, 0, 0.78]) {
      const x = isVertical ? -w * 0.5 - 0.34 : offset;
      const z = isVertical ? offset : d * 0.5 + 0.34;
      seats.push(new THREE.CylinderGeometry(0.17, 0.16, 0.06, 14).translate(x, 0.66, z));
      frames.push(new THREE.CylinderGeometry(0.024, 0.026, 0.64, 8).translate(x, 0.33, z));
      frames.push(new THREE.CylinderGeometry(0.16, 0.17, 0.03, 12).translate(x, 0.02, z));
    }
    return { seats: mergeParts(seats), frames: mergeParts(frames) };
  }, [isVertical, w, d]);
  useEffect(() => () => { stools.seats.dispose(); stools.frames.dispose(); }, [stools]);

  const stoolMat = useMemo(() => createWatercolorStandardMaterial({ color: "#9C6E49" }, { poolStrength: 0.24 }), []);
  const legMat = useMemo(() => createWatercolorStandardMaterial({ color: "#4A433D" }, { poolStrength: 0.18 }), []);
  useEffect(() => () => {
    stoolMat.dispose();
    legMat.dispose();
  }, [stoolMat, legMat]);

  useFrame((state) => {
    const act = liveFrameRef.current?.stations.get(st.id);
    const active = Boolean(act && act.activeCount > 0);
    const alert = Boolean(act?.alert);
    const prog = act?.progress ?? 0;
    const t = state.clock.elapsedTime;

    if (drink1Ref.current) {
      drink1Ref.current.visible = active;
      if (active) {
        const slide = THREE.MathUtils.lerp(0.18, -w * 0.36, Math.min(1, prog * 1.4));
        drink1Ref.current.position.set(isVertical ? slide : 0.2, h + 0.02, isVertical ? -0.35 : slide);
      }
    }
    if (drink2Ref.current) {
      drink2Ref.current.visible = Boolean(act && (act.activeCount >= 2 || act.queuedCount >= 2));
      if (drink2Ref.current.visible) {
        const slide2 = THREE.MathUtils.lerp(0.2, -w * 0.34, (prog + 0.45) % 1);
        drink2Ref.current.position.set(isVertical ? slide2 : -0.25, h + 0.02, isVertical ? 0.42 : slide2);
      }
    }
    if (alertRingRef.current) {
      alertRingRef.current.visible = alert;
      if (alert) {
        const pulse = 1 + Math.sin(t * 4.8) * 0.09;
        alertRingRef.current.scale.set(pulse, pulse, 1);
      }
    }
  });

  return (
    <group raycast={() => null}>
      <instancedMesh name="bar-bottles" ref={bottles} args={[undefined, undefined, 6]}>
        <cylinderGeometry args={[0.034, 0.044, 0.27, 8]} />
        <meshStandardMaterial roughness={0.78} />
      </instancedMesh>
      <mesh geometry={stools.seats} material={stoolMat} castShadow />
      <mesh geometry={stools.frames} material={legMat} />

      <group ref={drink1Ref} visible={false}>
        <WatercolorDrinkCup position={[0, 0, 0]} />
      </group>
      <group ref={drink2Ref} visible={false}>
        <WatercolorDrinkCup position={[0, 0, 0]} />
      </group>

      {/* 병목 발생 시 투명 수채 마커 테라코타 경고 링 */}
      <mesh
        ref={alertRingRef}
        position={[isVertical ? -1.05 : 0, 0.032, isVertical ? 0 : 1.05]}
        rotation={[-Math.PI / 2, 0, 0]}
        visible={false}
      >
        <ringGeometry args={[0.76, 0.96, 32]} />
        <meshBasicMaterial color="#C8603E" transparent opacity={0.58} depthWrite={false} />
      </mesh>
    </group>
  );
}

/** 3) 파티 테이블 / 홀덤 테이블 / 라운지: 수채화 의자·소파 + 펜 윤곽선 + 테이블 램프 + 음료 + 대화 파동 */
function SocialSeatingFX({
  st,
  seatSlots,
  liveFrameRef,
  catalog,
}: {
  st: StationMeta;
  seatSlots: { x: number; y: number; yaw: number }[];
  liveFrameRef: RefObject<LiveFrameData | null>;
  catalog: PropCatalogIndex;
}) {
  const [w, d] = st.size;
  const h = st.role === "lounge" ? 0.44 : st.heightM;
  const chatWaveRef = useRef<THREE.Mesh>(null);
  const drinksGroupRef = useRef<THREE.Group>(null);
  const isLounge = st.role === "lounge";

  const catalogChair = matchCatalogProp(catalog, { preset: "chair_wood" });
  const catalogSofa = matchCatalogProp(catalog, { preset: "sofa_3seat" });

  const shared = useMemo(() => {
    const chairWood = createWatercolorStandardMaterial(
      { color: st.role === "game" ? "#6C846E" : "#B88458" },
      { poolStrength: 0.24, washNoise: 0.12 },
    );
    const chairFrame = createWatercolorStandardMaterial({ color: "#4E433B" }, { poolStrength: 0.18 });
    const sofaMat = createWatercolorStandardMaterial({ color: "#819276" }, { poolStrength: 0.26, washNoise: 0.14 });
    const sofaBack = createWatercolorStandardMaterial({ color: "#738368" }, { poolStrength: 0.26, washNoise: 0.14 });
    const rugMat = createWatercolorStandardMaterial({ color: "#DDD1BC" }, { poolStrength: 0.18, washNoise: 0.16 });
    const coffeeMat = createWatercolorStandardMaterial({ color: "#BA8C5E" }, { poolStrength: 0.24, washNoise: 0.12 });

    // 의자 좌판+등받이 공용 펜 윤곽선
    const seatBox = new THREE.BoxGeometry(0.42, 0.055, 0.42);
    seatBox.translate(0, 0.44, 0);
    const edgeGeom = new THREE.EdgesGeometry(seatBox, 30);
    seatBox.dispose();
    const edgeMat = new THREE.LineBasicMaterial({ color: WC_PALETTE.inkLine, transparent: true, opacity: 0.48 });

    return { chairWood, chairFrame, sofaMat, sofaBack, rugMat, coffeeMat, edgeGeom, edgeMat };
  }, [st.role]);

  useEffect(() => {
    return () => {
      shared.chairWood.dispose();
      shared.chairFrame.dispose();
      shared.sofaMat.dispose();
      shared.sofaBack.dispose();
      shared.rugMat.dispose();
      shared.coffeeMat.dispose();
      shared.edgeGeom.dispose();
      shared.edgeMat.dispose();
    };
  }, [shared]);

  useFrame((state) => {
    const act = liveFrameRef.current?.stations.get(st.id);
    const active = act?.activeCount ?? 0;
    const t = state.clock.elapsedTime;
    if (chatWaveRef.current) {
      chatWaveRef.current.visible = active >= 2;
      if (active >= 2) {
        const phase = (t * 0.72 + st.center[0] * 0.3) % 1;
        const s = 0.5 + phase * 1.1;
        chatWaveRef.current.scale.set(s, s, 1);
        chatWaveRef.current.position.y = h + 0.92 + phase * 0.24;
        const mat = chatWaveRef.current.material as THREE.MeshBasicMaterial;
        mat.opacity = (1 - phase) * 0.5;
      }
    }
    if (drinksGroupRef.current) {
      const targetDrinks = Math.min(4, Math.max(active > 0 ? 1 : 0, act?.placedDrinks ?? 0));
      drinksGroupRef.current.children.forEach((child, idx) => {
        child.visible = idx < targetDrinks;
      });
    }
  });

  const localChairs = useMemo(() => {
    const rad = -(st.rotationDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    return seatSlots.map((slot) => {
      const dx = slot.x - st.center[0];
      const dy = slot.y - st.center[1];
      const lx = dx * cos - dy * sin;
      const ly = dx * sin + dy * cos;
      return { x: lx, z: -ly, yaw: slot.yaw - (st.rotationDeg * Math.PI) / 180 };
    });
  }, [seatSlots, st]);

  const batchedChairs = useMemo(
    () => (isLounge || catalogChair ? null : buildBatchedChairs(localChairs)),
    [isLounge, catalogChair, localChairs],
  );
  useEffect(() => {
    return () => {
      batchedChairs?.wood.dispose();
      batchedChairs?.frame.dispose();
      batchedChairs?.edges.dispose();
    };
  }, [batchedChairs]);

  return (
    <group raycast={() => null}>
      {isLounge ? (
        <group>
          <mesh position={[0, 0.014, 0]} receiveShadow material={shared.rugMat}>
            <boxGeometry args={[w * 0.96, 0.02, d * 0.96]} />
          </mesh>
          {[-d * 0.34, d * 0.34].map((sz, idx) => {
            const backSign = idx === 0 ? -1 : 1;
            const procSofa = (
              <group>
                <mesh position={[0, 0.24, 0]} castShadow receiveShadow material={shared.sofaMat}>
                  <boxGeometry args={[w * 0.72, 0.34, 0.58]} />
                </mesh>
                <mesh position={[0, 0.55, backSign * 0.24]} castShadow material={shared.sofaBack}>
                  <boxGeometry args={[w * 0.72, 0.42, 0.14]} />
                </mesh>
                {[-w * 0.34, w * 0.34].map((ax, ai) => (
                  <mesh key={ai} position={[ax, 0.42, 0]} castShadow material={shared.sofaMat}>
                    <boxGeometry args={[0.12, 0.32, 0.58]} />
                  </mesh>
                ))}
              </group>
            );
            return (
              <group key={idx} position={[0, 0, sz]} rotation={[0, idx === 0 ? 0 : Math.PI, 0]}>
                {catalogSofa ? (
                  <CatalogGlbProp entry={catalogSofa} size={[w * 0.76, 0.68]} height={0.78} watercolor fallback={procSofa} />
                ) : (
                  procSofa
                )}
              </group>
            );
          })}
          <mesh position={[0, 0.38, 0]} castShadow receiveShadow material={shared.coffeeMat}>
            <boxGeometry args={[w * 0.44, 0.05, d * 0.26]} />
          </mesh>
          <mesh position={[0, 0.19, 0]} material={shared.chairFrame}>
            <boxGeometry args={[w * 0.34, 0.34, d * 0.16]} />
          </mesh>
          <mesh position={[0, 0.5, 0]}>
            <cylinderGeometry args={[0.075, 0.055, 0.18, 12]} />
            <meshStandardMaterial color="#F4D392" emissive="#E0A54E" emissiveIntensity={0.28} roughness={0.75} />
          </mesh>
        </group>
      ) : (
        <group>
          {catalogChair ? (
            <CatalogGlbProp entry={catalogChair} size={[0.46, 0.48]} height={0.82} placements={localChairs}
              fallback={<group>{localChairs.map((c, i) => <mesh key={i} position={[c.x, 0.44, c.z]} rotation-y={c.yaw} castShadow material={shared.chairWood}>
                <boxGeometry args={[0.42, 0.055, 0.42]} />
              </mesh>)}</group>} />
          ) : batchedChairs ? (
            <group raycast={() => null}>
              <mesh geometry={batchedChairs.wood} material={shared.chairWood} castShadow receiveShadow />
              <mesh geometry={batchedChairs.frame} material={shared.chairFrame} castShadow />
              <lineSegments geometry={batchedChairs.edges} material={shared.edgeMat} />
            </group>
          ) : null}
          <mesh position={[0, h + 0.1, 0]}>
            <cylinderGeometry args={[0.068, 0.048, 0.16, 12]} />
            <meshStandardMaterial color="#F3D496" emissive="#DF9F45" emissiveIntensity={0.28} roughness={0.76} />
          </mesh>
        </group>
      )}

      <group ref={drinksGroupRef}>
        {[
          [-w * 0.22, h + 0.01, -d * 0.16],
          [w * 0.22, h + 0.01, d * 0.14],
          [-w * 0.18, h + 0.01, d * 0.18],
          [w * 0.2, h + 0.01, -d * 0.18],
        ].map((p, idx) => (
          <group key={idx} visible={false}>
            <WatercolorDrinkCup position={p as [number, number, number]} />
          </group>
        ))}
      </group>

      <mesh ref={chatWaveRef} position={[0, h + 0.95, 0]} rotation={[-Math.PI / 2, 0, 0]} visible={false}>
        <ringGeometry args={[0.26, 0.32, 24]} />
        <meshBasicMaterial color="#C88A3B" transparent opacity={0.45} depthWrite={false} />
      </mesh>
    </group>
  );
}

/** 4) 무대 · DJ 존: 턴테이블 + 수채화 EQ 바 + 펜 트러스 + 반투명 수채 워시 스포트 콘 + 바닥 음파 링 */
function StageDjFX({
  st,
  djSessionStartS,
  liveFrameRef,
}: {
  st: StationMeta;
  djSessionStartS: number;
  liveFrameRef: RefObject<LiveFrameData | null>;
}) {
  const [w, d] = st.size;
  const h = st.heightM;
  const spot1Ref = useRef<THREE.Group>(null);
  const spot2Ref = useRef<THREE.Group>(null);
  const wave1Ref = useRef<THREE.Mesh>(null);
  const wave2Ref = useRef<THREE.Mesh>(null);
  const callWaveRef = useRef<THREE.Mesh>(null);
  const equalizer = useRef<THREE.InstancedMesh>(null);
  const barMatrix = useMemo(() => new THREE.Matrix4(), []);
  const deck1Ref = useRef<THREE.Mesh>(null);
  const deck2Ref = useRef<THREE.Mesh>(null);

  useLayoutEffect(() => {
    const mesh = equalizer.current;
    if (!mesh) return;
    for (let i = 0; i < mesh.count; i++) {
      const x = w * 0.72 * (i / (mesh.count - 1) - 0.5);
      mesh.setMatrixAt(i, barMatrix.makeScale(1, 1.35, 1).setPosition(x, 0, 0));
      mesh.setColorAt(i, new THREE.Color(i % 2 === 0 ? "#4E789E" : "#C47855"));
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [w, barMatrix]);

  useFrame((state) => {
    const frame = liveFrameRef.current;
    const djActive = Boolean(frame?.djActive);
    const t = state.clock.elapsedTime;
    const simS = frame?.seconds ?? 0;

    if (deck1Ref.current) deck1Ref.current.rotation.y = t * (djActive ? 2.4 : 0.4);
    if (deck2Ref.current) deck2Ref.current.rotation.y = -t * (djActive ? 2.1 : 0.35);

    const bars = equalizer.current;
    if (bars) {
      for (let i = 0; i < bars.count; i++) {
        const height = djActive ? 0.25 + Math.abs(Math.sin(t * (7.5 + i * 1.1) + i * 0.9)) * 1.1 : 0.15;
        const x = w * 0.72 * (i / (bars.count - 1) - 0.5);
        bars.setMatrixAt(i, barMatrix.makeScale(1, height, 1).setPosition(x, 0, 0));
      }
      bars.instanceMatrix.needsUpdate = true;
    }

    if (spot1Ref.current) {
      spot1Ref.current.visible = djActive;
      if (djActive) {
        spot1Ref.current.rotation.x = 0.55 + Math.sin(t * 1.35) * 0.22;
        spot1Ref.current.rotation.z = Math.sin(t * 0.95) * 0.42;
      }
    }
    if (spot2Ref.current) {
      spot2Ref.current.visible = djActive;
      if (djActive) {
        spot2Ref.current.rotation.x = 0.55 + Math.cos(t * 1.2) * 0.22;
        spot2Ref.current.rotation.z = -Math.cos(t * 1.05) * 0.42;
      }
    }

    [wave1Ref.current, wave2Ref.current].forEach((mesh, idx) => {
      if (!mesh) return;
      mesh.visible = djActive;
      if (djActive) {
        const p = (t * 0.65 + idx * 0.5) % 1;
        const sc = 0.7 + p * 3.0;
        mesh.scale.set(sc, sc, 1);
        const mat = mesh.material as THREE.MeshBasicMaterial;
        mat.opacity = (1 - p) * 0.42;
      }
    });

    if (callWaveRef.current) {
      const elapsed = simS - djSessionStartS;
      const showCall = elapsed >= 0 && elapsed <= 22;
      callWaveRef.current.visible = showCall;
      if (showCall) {
        const p = (elapsed % 7.5) / 7.5;
        callWaveRef.current.scale.set(1 + p * 7.2, 1 + p * 7.2, 1);
        const mat = callWaveRef.current.material as THREE.MeshBasicMaterial;
        mat.opacity = (1 - p) * 0.45;
      }
    }
  });

  return (
    <group raycast={() => null}>
      {[-0.46, 0.46].map((dx, idx) => (
        <mesh key={idx} ref={idx === 0 ? deck1Ref : deck2Ref} position={[dx, h + 0.04, 0]}>
          <cylinderGeometry args={[0.24, 0.25, 0.045, 20]} />
          <meshStandardMaterial color={idx === 0 ? "#4D7396" : "#C98D4E"} roughness={0.78} />
        </mesh>
      ))}

      <instancedMesh name="stage-equalizer" ref={equalizer} args={[undefined, undefined, 8]} position={[0, h * 0.48, -d * 0.51]}>
        <boxGeometry args={[0.12, 0.36, 0.03]} />
        <meshStandardMaterial roughness={0.72} />
      </instancedMesh>

      {/* 건축 펜선 스타일 메탈 트러스 */}
      <group>
        {[-w * 0.52, w * 0.52].map((px, i) => (
          <mesh key={i} position={[px, 1.35, 0]}>
            <cylinderGeometry args={[0.032, 0.032, 2.7, 8]} />
            <meshStandardMaterial color={WC_PALETTE.inkLine} roughness={0.85} />
          </mesh>
        ))}
        <mesh position={[0, 2.68, 0]} rotation={[0, 0, Math.PI / 2]}>
          <cylinderGeometry args={[0.036, 0.036, w * 1.08, 8]} />
          <meshStandardMaterial color={WC_PALETTE.inkLine} roughness={0.85} />
        </mesh>

        {/* 반투명 수채 워시 스포트라이트 1 (따뜻한 앰버 오커) */}
        <group ref={spot1Ref} position={[-w * 0.34, 2.62, -0.05]} visible={false}>
          <mesh position={[0, -0.06, 0]}>
            <cylinderGeometry args={[0.07, 0.09, 0.15, 12]} />
            <meshStandardMaterial color="#E5B66E" roughness={0.75} />
          </mesh>
          <mesh position={[0, -2.0, 0]}>
            <coneGeometry args={[1.1, 3.8, 20, 1, true]} />
            <meshBasicMaterial color="#E6AE5C" transparent opacity={0.14} side={THREE.DoubleSide} depthWrite={false} />
          </mesh>
        </group>

        {/* 반투명 수채 워시 스포트라이트 2 (맑은 슬레이트 블루) */}
        <group ref={spot2Ref} position={[w * 0.34, 2.62, -0.05]} visible={false}>
          <mesh position={[0, -0.06, 0]}>
            <cylinderGeometry args={[0.07, 0.09, 0.15, 12]} />
            <meshStandardMaterial color="#7C9CBD" roughness={0.75} />
          </mesh>
          <mesh position={[0, -2.0, 0]}>
            <coneGeometry args={[1.1, 3.8, 20, 1, true]} />
            <meshBasicMaterial color="#6D94BA" transparent opacity={0.14} side={THREE.DoubleSide} depthWrite={false} />
          </mesh>
        </group>
      </group>

      {/* 관객석 바닥 수채 음파 링 */}
      <mesh ref={wave1Ref} position={[0, 0.028, -2.1]} rotation={[-Math.PI / 2, 0, 0]} visible={false}>
        <ringGeometry args={[0.72, 0.84, 36]} />
        <meshBasicMaterial color="#4D769C" transparent opacity={0.38} depthWrite={false} />
      </mesh>
      <mesh ref={wave2Ref} position={[0, 0.028, -2.1]} rotation={[-Math.PI / 2, 0, 0]} visible={false}>
        <ringGeometry args={[0.72, 0.84, 36]} />
        <meshBasicMaterial color="#C77554" transparent opacity={0.34} depthWrite={false} />
      </mesh>
      <mesh ref={callWaveRef} position={[0, 0.032, -1.6]} rotation={[-Math.PI / 2, 0, 0]} visible={false}>
        <ringGeometry args={[0.88, 1.02, 48]} />
        <meshBasicMaterial color="#C88A3B" transparent opacity={0.42} depthWrite={false} />
      </mesh>
    </group>
  );
}

/** 5) 포토존: 테라코타 아치 + 3D 삼각대 카메라 + 촬영 피크 순간 종이빛 플래시 펄스 */
function PhotoZoneFX({
  st,
  liveFrameRef,
}: {
  st: StationMeta;
  liveFrameRef: RefObject<LiveFrameData | null>;
}) {
  const [w] = st.size;
  const ringMatRef = useRef<THREE.MeshStandardMaterial>(null);
  const flashHaloRef = useRef<THREE.Mesh>(null);

  useFrame(() => {
    const act = liveFrameRef.current?.stations.get(st.id);
    const f = act?.flashIntensity ?? 0;

    if (ringMatRef.current) {
      ringMatRef.current.emissiveIntensity = 0.25 + f * 1.4;
    }
    if (flashHaloRef.current) {
      flashHaloRef.current.visible = f > 0.05;
      if (f > 0.05) {
        flashHaloRef.current.scale.setScalar(0.65 + f * 1.45);
        const mat = flashHaloRef.current.material as THREE.MeshBasicMaterial;
        mat.opacity = f * 0.65;
      }
    }
  });

  const camZ = 1.65;

  return (
    <group raycast={() => null}>
      <mesh position={[0, 1.25, -0.32]}>
        <torusGeometry args={[w * 0.42, 0.032, 10, 28, Math.PI]} />
        <meshStandardMaterial color="#C87556" roughness={0.82} />
      </mesh>

      <group position={[0, 0, camZ]}>
        {[0, 2.09, 4.18].map((a, idx) => (
          <mesh
            key={idx}
            position={[Math.sin(a) * 0.16, 0.56, Math.cos(a) * 0.16]}
            rotation={[Math.cos(a) * 0.24, 0, -Math.sin(a) * 0.24]}
          >
            <cylinderGeometry args={[0.015, 0.012, 1.18, 6]} />
            <meshStandardMaterial color={WC_PALETTE.inkLine} roughness={0.85} />
          </mesh>
        ))}
        <mesh position={[0, 1.22, 0]} castShadow>
          <boxGeometry args={[0.18, 0.13, 0.12]} />
          <meshStandardMaterial color="#464A52" roughness={0.82} />
        </mesh>
        <mesh position={[0, 1.22, -0.09]} rotation={[Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[0.045, 0.052, 0.1, 12]} />
          <meshStandardMaterial color={WC_PALETTE.inkLine} roughness={0.82} />
        </mesh>
        <mesh position={[0, 1.48, -0.02]}>
          <torusGeometry args={[0.18, 0.026, 10, 24]} />
          <meshStandardMaterial ref={ringMatRef} color="#FBF6EC" emissive="#F5CF8B" emissiveIntensity={0.25} roughness={0.7} />
        </mesh>
        <mesh ref={flashHaloRef} position={[0, 1.48, -0.06]} visible={false}>
          <circleGeometry args={[0.52, 24]} />
          <meshBasicMaterial color="#FFF9EB" transparent opacity={0} depthWrite={false} side={THREE.DoubleSide} />
        </mesh>
      </group>
    </group>
  );
}

/** 선택된 시설물 블루프린트 잉크 아웃라인 + 수채 워시 하이라이트 */
function StationSelectionOutline({ st }: { st: StationMeta }) {
  const [cx, cy] = st.center;
  const [w, d] = st.size;
  const h = Math.max(st.heightM, 0.55);
  const rotRad = (st.rotationDeg * Math.PI) / 180;
  const boxGeom = useMemo(() => new THREE.BoxGeometry(w + 0.2, h + 0.16, d + 0.2), [w, h, d]);
  const edgesGeom = useMemo(() => new THREE.EdgesGeometry(boxGeom), [boxGeom]);
  const pad = 0.28;
  const ringPts: [number, number, number][] = [
    [-w / 2 - pad, 0.036, -d / 2 - pad],
    [w / 2 + pad, 0.036, -d / 2 - pad],
    [w / 2 + pad, 0.036, d / 2 + pad],
    [-w / 2 - pad, 0.036, d / 2 + pad],
    [-w / 2 - pad, 0.036, -d / 2 - pad],
  ];

  useEffect(() => {
    return () => {
      boxGeom.dispose();
      edgesGeom.dispose();
    };
  }, [boxGeom, edgesGeom]);

  return (
    <group position={[cx, 0, -cy]} rotation={[0, rotRad, 0]} raycast={() => null}>
      <lineSegments position={[0, h / 2 + 0.04, 0]} geometry={edgesGeom}>
        <lineBasicMaterial color="#3A6186" transparent opacity={0.85} />
      </lineSegments>
      <mesh position={[0, 0.026, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[w + pad * 2, d + pad * 2]} />
        <meshBasicMaterial color="#5D84A8" transparent opacity={0.14} depthWrite={false} />
      </mesh>
      <Line points={ringPts} color="#3A6186" lineWidth={2.2} />
    </group>
  );
}

export function stationPinHeight(st: StationMeta): number {
  return (st.obj.base_m ?? 0) + Math.max(st.heightM, 0.85) + (st.role === "stage" ? 1.9 : 0.72);
}

/** 초소형 트레이싱지 미니핀 & 원형 SVG 진행률 링(HUD 아래 z-index: 5) */
export function StationMiniPinChip({
  st,
  act,
  selected,
}: {
  st: StationMeta;
  act: StationLiveActivity | undefined;
  selected: boolean;
}) {
  const active = Boolean(act && (act.activeCount > 0 || act.queuedCount > 0 || act.tag));
  const alert = Boolean(act?.alert);
  const progress = Math.max(0, Math.min(1, act?.progress ?? 0));
  const radius = 8.5;
  const circ = 2 * Math.PI * radius;
  const dashOffset = circ * (1 - progress);

  const ringColor = alert ? "#EF4444" : active || selected ? "#0A84FE" : "#475569";

  return (
    <div className={`sim-pin ${active ? "is-active" : ""} ${alert ? "is-alert" : ""} ${selected ? "is-selected" : ""}`}>
      {active ? (
        <svg className="sim-pin__ring" width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
          <circle cx="11" cy="11" r={radius} fill="none" stroke="#E2E8F0" strokeWidth="2.4" />
          <circle
            cx="11"
            cy="11"
            r={radius}
            fill="none"
            stroke={ringColor}
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeDasharray={circ}
            strokeDashoffset={dashOffset}
            transform="rotate(-90 11 11)"
          />
        </svg>
      ) : (
        <span className="sim-pin__dot" style={{ background: ringColor }} />
      )}
      <div className="sim-pin__body">
        <span className="sim-pin__name">{st.label}</span>
        {act?.tag && (
          <span className="sim-pin__tag">
            {act.tag}
          </span>
        )}
      </div>
    </div>
  );
}

export function InteractiveStations({
  stations,
  seatSlotsMap,
  djSessionStartS,
  liveFrameRef,
  catalog,
  selectedObjectId,
  onSelectObject,
  onHoverStation,
  onHoverEnd,
}: {
  stations: StationMeta[];
  seatSlotsMap: Map<string, { x: number; y: number; yaw: number }[]>;
  djSessionStartS: number;
  liveFrameRef: RefObject<LiveFrameData | null>;
  catalog: PropCatalogIndex;
  selectedObjectId: string | null;
  onSelectObject: (id: string) => void;
  onHoverStation: (id: string, clientX: number, clientY: number) => void;
  onHoverEnd: () => void;
}) {
  return (
    <group>
      {stations.map((st) => {
        const [cx, cy] = st.center;
        const rotRad = (st.rotationDeg * Math.PI) / 180;
        const selected = st.id === selectedObjectId;
        const catalogEntry = matchCatalogProp(catalog, {
          objectId: st.id,
          preset: st.obj.model_preset,
          type: st.obj.type,
        });

        const onDown = (event: ThreeEvent<PointerEvent>) => {
          if (event.button !== 0) return;
          event.stopPropagation();
          onSelectObject(st.id);
        };

        const onMove = (event: ThreeEvent<PointerEvent>) => {
          event.stopPropagation();
          document.body.style.cursor = "pointer";
          onHoverStation(st.id, event.clientX, event.clientY);
        };

        const onOut = () => {
          document.body.style.cursor = "";
          onHoverEnd();
        };

        const proceduralBody = <WatercolorProceduralProp st={st} onDown={onDown} />;

        return (
          <group key={st.id} position-y={st.obj.base_m ?? 0}>
            <group
              position={[cx, 0, -cy]}
              rotation={[0, rotRad, 0]}
              onPointerMove={onMove}
              onPointerOut={onOut}
            >
              {st.role !== "lounge" ? (
                catalogEntry ? (
                  <CatalogGlbProp
                    entry={catalogEntry}
                    size={st.size}
                    height={st.heightM}
                    tint={st.obj.color}
                    watercolor
                    onDown={onDown}
                    fallback={proceduralBody}
                  />
                ) : (
                  proceduralBody
                )
              ) : (
                <mesh position={[0, 0.25, 0]} onPointerDown={onDown}>
                  <boxGeometry args={[st.size[0], 0.5, st.size[1]]} />
                  <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                </mesh>
              )}

              {st.role === "reception" && <ReceptionFX st={st} liveFrameRef={liveFrameRef} />}
              {st.role === "bar" && <BarFX st={st} liveFrameRef={liveFrameRef} />}
              {(st.role === "table" || st.role === "lounge" || (st.role === "game" && seatSlotsMap.has(st.id))) && (
                <SocialSeatingFX
                  st={st}
                  seatSlots={seatSlotsMap.get(st.id) ?? []}
                  liveFrameRef={liveFrameRef}
                  catalog={catalog}
                />
              )}
              {st.role === "stage" && (
                <StageDjFX st={st} djSessionStartS={djSessionStartS} liveFrameRef={liveFrameRef} />
              )}
              {st.role === "photo" && <PhotoZoneFX st={st} liveFrameRef={liveFrameRef} />}
            </group>

            {selected && <StationSelectionOutline st={st} />}
          </group>
        );
      })}
    </group>
  );
}
