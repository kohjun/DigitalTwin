"use client";

/**
 * 60 FPS 건축 수채화(Architectural Ink & Wash) 3D 행사 시뮬레이터 캔버스.
 *
 * - 무거운 후처리(N8AO, Bloom, MSAA)를 완전히 제거해 단일 포워드 패스 60 FPS를 최우선으로 확보합니다.
 * - 배경: 따뜻한 아이보리 수채화지(#F4F0E8) + `NeutralToneMapping` + 부드러운 방향광·슬레이트 블루 그림자.
 * - 정적 공간(`room_static.glb`): 기존 Cycles 라이트맵(UV1)을 수채화 농담(크림 종이 → 웜 워시 → 슬레이트 블루/세피아 그림자)으로
 *   리매핑하고, 30° 크리즈 모서리를 단일 드로우콜 먹색/세피아 펜화 윤곽선(`EdgesGeometry`)으로 병합합니다.
 * - 외부 정규화 GLB 카탈로그(`public/assets/props/catalog.json`) 자동 로드 + 동일 수채화 셰이더/펜 윤곽선 적용.
 * - 단일 카메라 노컷 아크 글라이드(`gsap`) + 2D 투영 미니핀(`z-index: 5`) + Cold-press 수채화지 오버레이(4%).
 */

import { ContactShadows, Line, OrbitControls, OrthographicCamera, PerspectiveCamera } from "@react-three/drei";
import { Canvas, useFrame, useLoader, useThree } from "@react-three/fiber";
import gsap from "gsap";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ComponentRef, RefObject } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import {
  AgentSelectionFX,
  ArticulatedCrowdAvatars,
  ArticulatedStaff,
  useAvatarManifest,
} from "@/components/three/ArticulatedAvatars";
import type { LiveFrameData, PlaybackClock } from "@/components/three/ArticulatedAvatars";
import { InteractiveStations, StationMiniPinChip, stationPinHeight } from "@/components/three/InteractiveStations";
import { Slab } from "@/components/three/primitives";
import { isolate } from "@/components/walkthrough/isolate";
import { loadBundleBySlug, type ResolvedVenueBundle } from "@/components/walkthrough/source";
import { STATIC_LAYER, type LightmapManifest } from "@/components/walkthrough/types";
import type { RectFootprint } from "@/lib/api";
import type { AgentJourney, DensityField, Manifest, PolygonData, Scene, SceneObject } from "@/lib/playback";
import { Trajectory } from "@/lib/playback";
import { usePropCatalog } from "@/lib/propCatalog";
import type { AgentLiveState, EventBehaviorIndex, StationLiveActivity, StationMeta } from "@/lib/simEvents";
import { DENSITY_OPACITY, DENSITY_TOKENS, token } from "@/lib/tokens";
import {
  WC_PALETTE,
  applyWatercolorToObject,
  createBakedWatercolorMaterial,
  createMergedInkEdges,
} from "@/lib/watercolorMaterial";

export type { PlaybackClock };
export type ViewMode = "perspective" | "top";

export type SelectionTarget =
  | { kind: "agent"; index: number }
  | { kind: "object"; id: string }
  | null;

export type HoverTarget =
  | { kind: "agent"; index: number; x: number; y: number }
  | { kind: "object"; id: string; x: number; y: number }
  | null;

export type CameraGoal = {
  /** 도메인 (x, y) 기준 주시점 */
  target: [number, number];
  /** 카메라 거리(m) */
  distance: number;
  /** 즉시 점프 여부(디렉터 60fps 프레임 캡처용) */
  instant?: boolean;
  /** 트리거 일련번호 */
  seq: number;
};

export interface RenderPerfStats {
  fps: number;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
}

export interface LiveHudSnapshot {
  seconds: number;
  playing: boolean;
  counts: number[];
  stations: Record<string, StationLiveActivity>;
  selectedAgentLive: AgentLiveState | null;
  hoveredAgentLive: AgentLiveState | null;
  djActive: boolean;
}

declare global {
  interface Window {
    __EDT_PERF__?: RenderPerfStats & { style: "ink-and-wash"; postProcessing: false };
  }
}

const ISO_AZIMUTH_RAD = THREE.MathUtils.degToRad(36);
const ISO_ELEVATION_RAD = THREE.MathUtils.degToRad(39);
const ISO_DIR = new THREE.Vector3(
  Math.cos(ISO_ELEVATION_RAD) * Math.sin(ISO_AZIMUTH_RAD),
  Math.sin(ISO_ELEVATION_RAD),
  Math.cos(ISO_ELEVATION_RAD) * Math.cos(ISO_AZIMUTH_RAD),
).normalize();

export function polygonCenter(polygon: PolygonData): [number, number] {
  const points = polygon.exterior;
  if (!points.length) return [0, 0];
  const x = points.reduce((sum, p) => sum + p[0], 0) / points.length;
  const y = points.reduce((sum, p) => sum + p[1], 0) / points.length;
  return [x, y];
}

export function objectFootprint(obj: SceneObject): RectFootprint {
  if (obj.center && obj.size) {
    return {
      shape: "rect",
      center: obj.center,
      size: obj.size,
      rotation_deg: obj.rotation_deg ?? 0,
    };
  }
  const pts = obj.polygon.exterior;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  return {
    shape: "rect",
    center: [(minX + maxX) / 2, (minY + maxY) / 2],
    size: [Math.max(0.25, maxX - minX), Math.max(0.25, maxY - minY)],
    rotation_deg: 0,
  };
}

function categoryOf(name: string): "floor" | "shell" | "fixture" | "lamp" {
  if (name.startsWith("floor_")) return "floor";
  if (name.startsWith("wall_") || name.startsWith("ceiling_")) return "shell";
  if (name.startsWith("lamp_")) return "lamp";
  return "fixture";
}

function nodeName(obj: THREE.Object3D, known: (name: string) => boolean): string | null {
  for (let o: THREE.Object3D | null = obj; o; o = o.parent) if (known(o.name)) return o.name;
  return null;
}

/**
 * `room_static.glb`(+ 선택적 `room_props.glb`) + Cycles 라이트맵을 건축 수채화 셰이더와
 * 단일 드로우콜 펜화 윤곽선(`EdgesGeometry`, 30°)으로 변환해 렌더링합니다.
 */
function WatercolorBakedRoom({
  urls,
  assetBase,
  manifest,
  dollhouse,
  showProps,
}: {
  urls: { static: string; props?: string | null };
  assetBase: string;
  manifest: LightmapManifest;
  dollhouse: boolean;
  showProps: boolean;
}) {
  const gl = useThree((s) => s.gl);
  const anisotropy = Math.min(gl.capabilities.getMaxAnisotropy(), 8);
  const glbUrls = useMemo(() => [urls.static, ...(urls.props ? [urls.props] : [])], [urls.static, urls.props]);
  const gltfs = useLoader(GLTFLoader, glbUrls);
  const lightmapUrls = useMemo(
    () =>
      Object.keys(manifest.lightmaps)
        .sort()
        .map((atlas) => `${assetBase}${manifest.lightmaps[atlas].file}`),
    [assetBase, manifest],
  );
  const textures = useLoader(THREE.TextureLoader, lightmapUrls);

  const prepared = useMemo(() => {
    const staticIso = isolate(gltfs[0], "wc_room_static");
    const propsIso = gltfs[1] ? isolate(gltfs[1], "wc_room_props") : null;

    const atlases = Object.keys(manifest.lightmaps).sort();
    const lightmaps: Record<string, THREE.Texture> = {};
    atlases.forEach((atlas, i) => {
      const tex = textures[i];
      const spec = manifest.lightmaps[atlas].three;
      tex.flipY = spec.flipY;
      tex.channel = spec.channel;
      tex.colorSpace = spec.colorSpace === "srgb" ? THREE.SRGBColorSpace : THREE.LinearSRGBColorSpace;
      tex.anisotropy = anisotropy;
      tex.needsUpdate = true;
      lightmaps[atlas] = tex;
    });

    const staticNames = new Set([...Object.keys(manifest.meshes), ...manifest.unbaked]);
    const matCache = new Map<string, THREE.ShaderMaterial>();
    const createdMats: THREE.Material[] = [];

    staticIso.root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.layers.set(STATIC_LAYER);
      mesh.receiveShadow = true;
      mesh.castShadow = false;

      const name = nodeName(mesh, (n) => staticNames.has(n)) ?? mesh.name;
      const atlas = manifest.meshes[name];
      const category = categoryOf(name);
      const hasUv1 = Boolean(mesh.geometry.attributes.uv1 && atlas && lightmaps[atlas]);
      const lm = hasUv1 ? lightmaps[atlas] : null;
      const lmIntensity = hasUv1 ? manifest.lightmaps[atlas].three.lightMapIntensity : 1.0;

      const srcMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
      const baseColor = (srcMat as THREE.MeshStandardMaterial | undefined)?.color;
      const key = `${category}:${atlas ?? "none"}:${baseColor ? baseColor.getHexString() : "def"}`;
      let wcMat = matCache.get(key);
      if (!wcMat) {
        wcMat = createBakedWatercolorMaterial({
          category,
          lightMap: lm,
          lightMapIntensity: lmIntensity,
          baseColor,
        });
        matCache.set(key, wcMat);
        createdMats.push(wcMat);
      }
      mesh.material = wcMat;
    });

    const dollhouseHidden = manifest.hide_in_dollhouse
      .map((n) => staticIso.root.getObjectByName(n))
      .filter((o): o is THREE.Object3D => Boolean(o));
    const excludeSet = new Set<THREE.Object3D>(dollhouseHidden);

    // 벽·기둥·바 구조의 30° 크리즈 모서리를 단일 드로우콜 펜화 선으로 병합
    const roomInkEdges = createMergedInkEdges(staticIso.root, {
      thresholdDeg: 30,
      color: WC_PALETTE.inkLine,
      opacity: 0.54,
      exclude: excludeSet,
      layer: STATIC_LAYER,
    });
    if (roomInkEdges) staticIso.root.add(roomInkEdges);

    let disposePropsWc: (() => void) | null = null;
    if (propsIso) {
      const res = applyWatercolorToObject(propsIso.root, {
        edgeThresholdDeg: 30,
        edgeOpacity: 0.48,
        layer: STATIC_LAYER,
      });
      disposePropsWc = res.dispose;
    }

    return { staticIso, propsIso, dollhouseHidden, roomInkEdges, createdMats, disposePropsWc };
  }, [gltfs, manifest, textures, anisotropy]);

  useEffect(() => {
    for (const obj of prepared.dollhouseHidden) obj.visible = !dollhouse;
  }, [prepared, dollhouse]);

  useEffect(() => {
    return () => {
      if (prepared.roomInkEdges) {
        prepared.staticIso.root.remove(prepared.roomInkEdges);
        prepared.roomInkEdges.geometry.dispose();
        (prepared.roomInkEdges.material as THREE.Material).dispose();
      }
      for (const m of prepared.createdMats) m.dispose();
      prepared.disposePropsWc?.();
      prepared.staticIso.dispose();
      prepared.propsIso?.dispose();
    };
  }, [prepared]);

  return (
    <>
      <primitive object={prepared.staticIso.root} />
      {prepared.propsIso && showProps && <primitive object={prepared.propsIso.root} />}
    </>
  );
}

/** NeutralToneMapping + 레이어 0 레이캐스터 고정 + 60fps 실시간 FPS/드로우콜 측정 */
function WatercolorRendererSetup({ onPerf }: { onPerf?: (stats: RenderPerfStats) => void }) {
  const { gl, raycaster } = useThree();
  const frameCount = useRef(0);
  const accumTime = useRef(0);

  useEffect(() => {
    gl.outputColorSpace = THREE.SRGBColorSpace;
    gl.toneMapping = THREE.NeutralToneMapping;
    gl.toneMappingExposure = 1.02;
    raycaster.layers.set(0);
  }, [gl, raycaster]);

  useFrame((_, delta) => {
    if (gl.toneMapping !== THREE.NeutralToneMapping) gl.toneMapping = THREE.NeutralToneMapping;
    gl.toneMappingExposure = 1.02;

    frameCount.current += 1;
    accumTime.current += delta;
    if (accumTime.current >= 0.6) {
      const fps = Math.round(frameCount.current / accumTime.current);
      const stats: RenderPerfStats = {
        fps,
        drawCalls: gl.info.render.calls,
        triangles: gl.info.render.triangles,
        geometries: gl.info.memory.geometries,
        textures: gl.info.memory.textures,
      };
      frameCount.current = 0;
      accumTime.current = 0;
      window.__EDT_PERF__ = { ...stats, style: "ink-and-wash", postProcessing: false };
      onPerf?.(stats);
    }
  });

  return null;
}

/** 60fps 궤적 샘플링 + 행위·스테이션 활동 계산 */
function SimulationTicker({
  manifest,
  trajectory,
  eventIndex,
  clock,
  counts,
  liveFrameRef,
  selectedAgent,
  hoveredAgent,
  onSnapshot,
}: {
  manifest: Manifest;
  trajectory: Trajectory;
  eventIndex: EventBehaviorIndex;
  clock: RefObject<PlaybackClock>;
  counts: RefObject<Uint16Array>;
  liveFrameRef: RefObject<LiveFrameData | null>;
  selectedAgent: number | null;
  hoveredAgent: number | null;
  onSnapshot: (snap: LiveHudSnapshot) => void;
}) {
  const n = manifest.n_agents;
  const xy = useMemo(() => new Float32Array(n * 2), [n]);
  const states = useMemo(() => new Uint8Array(n), [n]);
  const headings = useMemo(() => new Float32Array(n), [n]);
  const speeds = useMemo(() => new Float32Array(n), [n]);
  const lastUiSync = useRef(0);
  const lastManualS = useRef(-1);
  const lastSelRef = useRef<number | null>(null);
  const lastHovRef = useRef<number | null>(null);

  useFrame((state, delta) => {
    const cur = clock.current;
    if (cur.playing && !cur.manual) {
      cur.seconds = Math.min(cur.seconds + Math.min(delta, 0.1) * cur.speed, trajectory.durationSeconds);
      if (cur.seconds >= trajectory.durationSeconds) cur.playing = false;
    }
    trajectory.ensure(cur.seconds);
    if (!trajectory.sample(cur.seconds, xy, states, headings, speeds)) return;

    counts.current.fill(0);
    for (let i = 0; i < n; i++) counts.current[states[i]] += 1;

    const evaluated = eventIndex.evaluateFrame(cur.seconds, xy, states, headings, speeds);
    liveFrameRef.current = {
      seconds: cur.seconds,
      agents: evaluated.agents,
      stations: evaluated.stations,
      djActive: evaluated.djActive,
    };

    const nowMs = state.clock.elapsedTime * 1000;
    const selectionChanged = lastSelRef.current !== selectedAgent || lastHovRef.current !== hoveredAgent;
    const manualChanged = Boolean(cur.manual) && Math.abs(lastManualS.current - cur.seconds) > 1e-4;

    if (selectionChanged || manualChanged || nowMs - lastUiSync.current >= 140) {
      lastUiSync.current = nowMs;
      lastManualS.current = cur.seconds;
      lastSelRef.current = selectedAgent;
      lastHovRef.current = hoveredAgent;

      const stationRec: Record<string, StationLiveActivity> = {};
      for (const [k, v] of evaluated.stations) stationRec[k] = v;

      onSnapshot({
        seconds: cur.seconds,
        playing: cur.playing,
        counts: Array.from(counts.current),
        stations: stationRec,
        selectedAgentLive: selectedAgent != null ? evaluated.agents[selectedAgent] ?? null : null,
        hoveredAgentLive: hoveredAgent != null ? evaluated.agents[hoveredAgent] ?? null : null,
        djActive: evaluated.djActive,
      });
    }
  });

  return null;
}

/** 투명 수채 마커 스타일 대기열 바닥 가이드 */
function QueuePath({ points, highlighted, alert }: { points: [number, number][]; highlighted: boolean; alert: boolean }) {
  if (points.length === 0) return null;
  const linePts: [number, number, number][] = points.map(([x, y]) => [x, 0.024, -y]);
  const color = alert ? "#B85535" : highlighted ? "#3A6186" : "#B88446";
  return (
    <group raycast={() => null}>
      {linePts.length >= 2 && (
        <Line
          points={linePts}
          color={color}
          lineWidth={highlighted || alert ? 2.4 : 1.5}
          dashed
          dashSize={0.25}
          gapSize={0.18}
          transparent
          opacity={highlighted || alert ? 0.85 : 0.48}
        />
      )}
      {points.map(([x, y], idx) => (
        <mesh key={idx} position={[x, 0.02, -y]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[0.09, 0.13, 16]} />
          <meshBasicMaterial color={color} transparent opacity={highlighted || alert ? 0.78 : 0.42} depthWrite={false} />
        </mesh>
      ))}
    </group>
  );
}

/** 베이크 번들이 없는 일반 시뮬레이션용 건축 수채화 스튜디오 무대 */
function WatercolorStudioArchitecture({ scene }: { scene: Scene }) {
  const [x0, y0, x1, y1] = scene.bounds;
  const cx = (x0 + x1) / 2;
  const cz = -(y0 + y1) / 2;
  const size = Math.max(x1 - x0, y1 - y0) * 5 + 40;
  const groupRef = useRef<THREE.Group>(null);

  useEffect(() => {
    const grp = groupRef.current;
    if (!grp) return;
    const edges = createMergedInkEdges(grp, { thresholdDeg: 30, color: WC_PALETTE.inkLine, opacity: 0.48 });
    if (edges) grp.add(edges);
    return () => {
      if (edges) {
        grp.remove(edges);
        edges.geometry.dispose();
        (edges.material as THREE.Material).dispose();
      }
    };
  }, [scene]);

  return (
    <group raycast={() => null}>
      <mesh position={[cx, -0.05, cz]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[size, size]} />
        <meshStandardMaterial color={WC_PALETTE.paperBg} roughness={0.96} />
      </mesh>
      <gridHelper args={[size, Math.round(size / 2), "#DDD5C7", "#E6DFD3"]} position={[cx, -0.04, cz]} />
      <group ref={groupRef}>
        <Slab polygon={scene.walkable} color="#D8CDBB" height={0.04} lift={-0.04} />
        <Slab polygon={scene.walkable} color="#EFE6D7" lift={0.002} />
        {scene.blocked.map((polygon, index) => (
          <Slab key={`blk-${index}`} polygon={polygon} color="#E2CFC4" opacity={0.78} lift={0.008} />
        ))}
        {scene.portals.map((portal) => (
          <Slab
            key={portal.id}
            polygon={portal.apron}
            color={portal.is_exit ? "#D6DFE9" : "#D4E3DC"}
            opacity={0.78}
            lift={0.01}
          />
        ))}
        {scene.walls.map((polygon, index) => (
          <Slab key={`wall-${index}`} polygon={polygon} height={scene.wall_height_m} color="#EAE1D1" opacity={0.95} />
        ))}
        {scene.fixed.map((item) => (
          <Slab key={item.id} polygon={item.polygon} height={item.height_m} color="#CFB18E" />
        ))}
      </group>
    </group>
  );
}

const CELL_PX = 12;
const MIN_VISIBLE = 1;
const LIMITS = [5, 10, 20, 40];

function levelOf(value: number): number {
  const index = LIMITS.findIndex((limit) => value < limit);
  return index === -1 ? 4 : index;
}

function hatchTile(color: string): HTMLCanvasElement {
  const tile = document.createElement("canvas");
  tile.width = tile.height = 8;
  const ctx = tile.getContext("2d");
  if (ctx) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (const offset of [-8, 0, 8]) {
      ctx.moveTo(offset, 0);
      ctx.lineTo(offset + 8, 8);
    }
    ctx.stroke();
  }
  return tile;
}

function DensityLayer({ field, clock }: { field: DensityField; clock: RefObject<PlaybackClock> }) {
  const { nx, ny, cell_m: cell, origin } = field.meta;
  const { canvas, texture, colors, hatches, line } = useMemo(() => {
    const surface = document.createElement("canvas");
    surface.width = nx * CELL_PX;
    surface.height = ny * CELL_PX;
    const map = new THREE.CanvasTexture(surface);
    map.colorSpace = THREE.SRGBColorSpace;
    map.minFilter = THREE.LinearFilter;
    map.generateMipmaps = false;
    return {
      canvas: surface,
      texture: map,
      colors: DENSITY_TOKENS.map((name) => token(name)),
      hatches: [hatchTile(token("density-4-hatch")), hatchTile(token("density-5-hatch"))],
      line: token("density-line"),
    };
  }, [nx, ny]);
  useEffect(() => () => texture.dispose(), [texture]);
  const painted = useRef(-1);

  useFrame(() => {
    const frame = field.frameIndex(clock.current.seconds);
    if (frame === painted.current) return;
    painted.current = frame;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const values = field.cells(frame);
    const level = (col: number, row: number) =>
      col < 0 || row < 0 || col >= nx || row >= ny || values[row * nx + col] < MIN_VISIBLE ? -1 : levelOf(values[row * nx + col]);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const patterns = hatches.map((tile) => ctx.createPattern(tile, "repeat"));
    for (let row = 0; row < ny; row += 1) {
      const y = (ny - 1 - row) * CELL_PX;
      for (let col = 0; col < nx; col += 1) {
        const lv = level(col, row);
        if (lv < 0) continue;
        const x = col * CELL_PX;
        ctx.globalAlpha = DENSITY_OPACITY[lv] * 0.52;
        ctx.fillStyle = colors[lv];
        ctx.fillRect(x, y, CELL_PX, CELL_PX);
        if (lv >= 3 && patterns[lv - 3]) {
          ctx.fillStyle = patterns[lv - 3]!;
          ctx.fillRect(x, y, CELL_PX, CELL_PX);
        }
        if (lv === 4) {
          ctx.globalAlpha = 0.8;
          ctx.strokeStyle = line;
          ctx.lineWidth = 2;
          const edges: [boolean, number, number, number, number][] = [
            [level(col, row + 1) !== 4, x, y, x + CELL_PX, y],
            [level(col, row - 1) !== 4, x, y + CELL_PX, x + CELL_PX, y + CELL_PX],
            [level(col - 1, row) !== 4, x, y, x, y + CELL_PX],
            [level(col + 1, row) !== 4, x + CELL_PX, y, x + CELL_PX, y + CELL_PX],
          ];
          ctx.beginPath();
          for (const [draw, x0, y0, x1, y1] of edges) {
            if (draw) {
              ctx.moveTo(x0, y0);
              ctx.lineTo(x1, y1);
            }
          }
          ctx.stroke();
        }
      }
    }
    ctx.globalAlpha = 1;
    texture.needsUpdate = true;
  });

  const width = nx * cell;
  const depth = ny * cell;
  return (
    <mesh position={[origin[0] + width / 2, 0.016, -(origin[1] + depth / 2)]} rotation={[-Math.PI / 2, 0, 0]} raycast={() => null}>
      <planeGeometry args={[width, depth]} />
      <meshBasicMaterial map={texture} transparent depthWrite={false} />
    </mesh>
  );
}

/** `gsap` 단일 카메라 노컷 아크 글라이드 컨트롤러 */
function GlideCamera({
  view,
  bounds,
  goal,
  cancelGlideSeq,
  followPosRef,
  followEnabled,
  onUserOrbitStart,
}: {
  view: ViewMode;
  bounds: [number, number, number, number];
  goal: CameraGoal | null;
  cancelGlideSeq: number;
  followPosRef: RefObject<THREE.Vector3 | null>;
  followEnabled: boolean;
  onUserOrbitStart?: () => void;
}) {
  const size = useThree((state) => state.size);
  const camera = useThree((state) => state.camera);
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null);
  const [x0, y0, x1, y1] = bounds;
  const cx = (x0 + x1) / 2;
  const cz = -(y0 + y1) / 2;
  const spanX = x1 - x0 + 3;
  const spanY = y1 - y0 + 3;
  const span = Math.max(spanX, spanY);
  const defaultDist = span * 0.96;
  const zoom = useMemo(() => Math.min(size.width / spanX, size.height / spanY), [size.width, size.height, spanX, spanY]);

  const gsapTweenRef = useRef<gsap.core.Tween | null>(null);
  const proxyRef = useRef({ tx: cx, ty: 0.4, tz: cz, dist: defaultDist, progress: 0 });

  const killGlide = useCallback(() => {
    if (gsapTweenRef.current) {
      gsapTweenRef.current.kill();
      gsapTweenRef.current = null;
    }
    gsap.killTweensOf(proxyRef.current);
  }, []);

  useEffect(() => {
    camera.layers.enable(0);
    camera.layers.enable(STATIC_LAYER);
  }, [camera, view]);

  useEffect(() => {
    killGlide();
    if (view !== "perspective") return;
    const target = new THREE.Vector3(cx, 0.4, cz);
    camera.position.copy(target).addScaledVector(ISO_DIR, defaultDist);
    camera.lookAt(target);
    if (controls.current) {
      controls.current.target.copy(target);
      controls.current.update();
    }
    return () => killGlide();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  useEffect(() => {
    if (cancelGlideSeq > 0) killGlide();
  }, [cancelGlideSeq, killGlide]);

  useEffect(() => {
    if (!goal || view !== "perspective") return;
    killGlide();

    const nextTx = goal.target[0];
    const nextTy = 0.4;
    const nextTz = -goal.target[1];

    if (goal.instant) {
      const nextTarget = new THREE.Vector3(nextTx, nextTy, nextTz);
      camera.position.copy(nextTarget).addScaledVector(ISO_DIR, goal.distance);
      camera.lookAt(nextTarget);
      if (controls.current) {
        controls.current.target.copy(nextTarget);
        controls.current.update();
      }
      return;
    }

    const curTarget = controls.current ? controls.current.target : new THREE.Vector3(cx, 0.4, cz);
    const curDist = camera.position.distanceTo(curTarget) || defaultDist;
    const travel = Math.hypot(nextTx - curTarget.x, nextTz - curTarget.z);
    const arcLift = Math.min(7.2, travel * 0.28);
    const duration = Math.max(0.7, Math.min(1.45, 0.68 + travel * 0.036));

    const proxy = proxyRef.current;
    proxy.tx = curTarget.x;
    proxy.ty = curTarget.y;
    proxy.tz = curTarget.z;
    proxy.dist = curDist;
    proxy.progress = 0;

    gsapTweenRef.current = gsap.to(proxy, {
      tx: nextTx,
      ty: nextTy,
      tz: nextTz,
      dist: goal.distance,
      progress: 1,
      duration,
      ease: "power3.inOut",
      overwrite: "auto",
      onUpdate: () => {
        if (!controls.current) return;
        const liftedDist = proxy.dist + arcLift * Math.sin(Math.PI * proxy.progress);
        controls.current.target.set(proxy.tx, proxy.ty, proxy.tz);
        camera.position.set(
          proxy.tx + ISO_DIR.x * liftedDist,
          proxy.ty + ISO_DIR.y * liftedDist,
          proxy.tz + ISO_DIR.z * liftedDist,
        );
        controls.current.update();
      },
      onComplete: () => {
        gsapTweenRef.current = null;
      },
    });
  }, [goal, view, camera, cx, cz, defaultDist, killGlide]);

  const followVec = useMemo(() => new THREE.Vector3(), []);
  useFrame((_, delta) => {
    if (view !== "perspective" || !controls.current || gsapTweenRef.current) return;
    if (followEnabled && followPosRef.current) {
      const followTarget = followPosRef.current;
      const cur = controls.current.target;
      const alpha = 1 - Math.exp(-Math.min(delta, 0.1) * 5.5);
      const curDist = camera.position.distanceTo(cur);
      const desiredDist = Math.min(curDist, Math.max(7.5, span * 0.36));
      const nextDist = THREE.MathUtils.lerp(curDist, desiredDist, alpha);
      followVec.set(followTarget.x, 0.6, followTarget.z);
      cur.lerp(followVec, alpha);
      camera.position.copy(cur).addScaledVector(ISO_DIR, nextDist);
      controls.current.update();
    }
  });

  if (view === "top") {
    return (
      <>
        <OrthographicCamera makeDefault position={[cx, 60, cz + 0.01]} zoom={zoom} near={0.1} far={220} />
        <OrbitControls
          key="top"
          ref={controls}
          makeDefault
          target={[cx, 0, cz]}
          enableRotate={false}
          mouseButtons={{ LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN }}
        />
      </>
    );
  }

  return (
    <>
      <PerspectiveCamera
        makeDefault
        fov={36}
        position={[cx + ISO_DIR.x * defaultDist, 0.4 + ISO_DIR.y * defaultDist, cz + ISO_DIR.z * defaultDist]}
        near={0.2}
        far={600}
      />
      <OrbitControls
        key="iso"
        ref={controls}
        makeDefault
        target={[cx, 0.4, cz]}
        enableDamping
        dampingFactor={0.1}
        minDistance={4.5}
        maxDistance={span * 2.4}
        minPolarAngle={THREE.MathUtils.degToRad(22)}
        maxPolarAngle={THREE.MathUtils.degToRad(74)}
        onStart={() => {
          killGlide();
          onUserOrbitStart?.();
        }}
      />
    </>
  );
}

/** 3D 스테이션 좌표를 60fps로 2D 뷰포트 좌표에 투영해 HUD 아래(`z-index: 5`)에 배치 */
function StationPinProjector({
  stations,
  pinElsRef,
}: {
  stations: StationMeta[];
  pinElsRef: RefObject<Map<string, HTMLDivElement>>;
}) {
  const { camera, size } = useThree();
  const vec = useMemo(() => new THREE.Vector3(), []);

  useFrame(() => {
    const map = pinElsRef.current;
    if (!map) return;
    const w = size.width;
    const h = size.height;
    for (const st of stations) {
      const el = map.get(st.id);
      if (!el) continue;
      vec.set(st.center[0], stationPinHeight(st), -st.center[1]);
      vec.project(camera);
      const sx = (vec.x * 0.5 + 0.5) * w;
      const sy = (-vec.y * 0.5 + 0.5) * h;
      const inBounds = vec.z >= -1 && vec.z <= 1 && sx > 32 && sx < w - 32 && sy > 36 && sy < h - 36;
      if (inBounds) {
        el.style.visibility = "visible";
        el.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -50%)`;
      } else {
        el.style.visibility = "hidden";
      }
    }
  });

  return null;
}

export default function VenueCanvas({
  manifest,
  trajectory,
  eventIndex,
  clock,
  counts,
  view,
  density,
  selected,
  hovered,
  selectedJourney,
  cameraGoal,
  cancelGlideSeq = 0,
  followAgent,
  showMiniPins = true,
  showCeiling = false,
  showRoomProps = false,
  onSelect,
  onHover,
  onUserOrbitStart,
  onLiveSnapshot,
  onBakedMeta,
  onPerfStats,
}: {
  manifest: Manifest;
  trajectory: Trajectory;
  eventIndex: EventBehaviorIndex;
  clock: RefObject<PlaybackClock>;
  counts: RefObject<Uint16Array>;
  view: ViewMode;
  density: DensityField | null;
  selected: SelectionTarget;
  hovered: HoverTarget;
  selectedJourney: AgentJourney | null;
  cameraGoal: CameraGoal | null;
  cancelGlideSeq?: number;
  followAgent: boolean;
  showMiniPins?: boolean;
  showCeiling?: boolean;
  showRoomProps?: boolean;
  onSelect: (target: SelectionTarget) => void;
  onHover: (target: HoverTarget) => void;
  onUserOrbitStart?: () => void;
  onLiveSnapshot: (snap: LiveHudSnapshot) => void;
  onBakedMeta?: (meta: { hasBaked: boolean; hasRoomProps: boolean }) => void;
  onPerfStats?: (stats: RenderPerfStats) => void;
}) {
  const bounds = manifest.scene.bounds;
  const cx = (bounds[0] + bounds[2]) / 2;
  const cy = (bounds[1] + bounds[3]) / 2;
  const cz = -cy;
  const span = Math.max(bounds[2] - bounds[0], bounds[3] - bounds[1]) + 6;
  const shadowExtent = span * 0.72;

  const selectedPosRef = useRef<THREE.Vector3 | null>(null);
  const liveFrameRef = useRef<LiveFrameData | null>(null);
  const pinElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const avatarManifest = useAvatarManifest();
  const propCatalog = usePropCatalog();
  const [bundle, setBundle] = useState<ResolvedVenueBundle | null>(null);
  const [stationSnapshots, setStationSnapshots] = useState<Record<string, StationLiveActivity>>({});

  useEffect(() => {
    let alive = true;
    const slug = manifest.bundle_slug;
    if (!slug) {
      setBundle(null);
      onBakedMeta?.({ hasBaked: false, hasRoomProps: false });
      return;
    }
    loadBundleBySlug(slug).then((loaded) => {
      if (!alive) return;
      setBundle(loaded);
      onBakedMeta?.({ hasBaked: Boolean(loaded), hasRoomProps: Boolean(loaded?.glb.props) });
    });
    return () => {
      alive = false;
    };
  }, [manifest.bundle_slug, onBakedMeta]);

  const selectedAgent = selected?.kind === "agent" ? selected.index : null;
  const selectedObjectId = selected?.kind === "object" ? selected.id : null;
  const hoveredAgent = hovered?.kind === "agent" ? hovered.index : null;

  const handleSnapshot = useCallback(
    (snap: LiveHudSnapshot) => {
      setStationSnapshots(snap.stations);
      onLiveSnapshot(snap);
    },
    [onLiveSnapshot],
  );

  const handleHoverAgent = useCallback(
    (index: number, x: number, y: number) => onHover({ kind: "agent", index, x, y }),
    [onHover],
  );
  const handleHoverStation = useCallback(
    (id: string, x: number, y: number) => onHover({ kind: "object", id, x, y }),
    [onHover],
  );
  const handleHoverEnd = useCallback(() => onHover(null), [onHover]);

  return (
    <div className="sim-canvas-wrap">
      <Canvas
        shadows
        dpr={[1, 1.5]}
        gl={{ antialias: true, preserveDrawingBuffer: true, powerPreference: "high-performance" }}
        onPointerMissed={() => onSelect(null)}
      >
        {/* 따뜻한 아이보리 수채화지 배경(#F4F0E8) */}
        <color attach="background" args={[WC_PALETTE.paperBg]} />
        <WatercolorRendererSetup onPerf={onPerfStats} />

        {/* 부드러운 유럽 카페 햇빛 방향광 + 차가운 슬레이트 블루 그림자 반사광 */}
        <hemisphereLight args={["#FAF5EA", "#94A6BF", 1.15]} />
        <directionalLight
          position={[cx + span * 0.65, span * 1.1, cz + span * 0.45]}
          intensity={1.55}
          color="#FFF5E4"
          castShadow
          shadow-mapSize={[2048, 2048]}
          shadow-bias={-0.0004}
          shadow-normalBias={0.025}
          shadow-camera-left={-shadowExtent}
          shadow-camera-right={shadowExtent}
          shadow-camera-top={shadowExtent}
          shadow-camera-bottom={-shadowExtent}
          shadow-camera-near={1}
          shadow-camera-far={span * 3.4}
        />
        <directionalLight position={[cx - span * 0.55, span * 0.6, cz - span * 0.5]} intensity={0.45} color="#C3D3E6" />

        <SimulationTicker
          manifest={manifest}
          trajectory={trajectory}
          eventIndex={eventIndex}
          clock={clock}
          counts={counts}
          liveFrameRef={liveFrameRef}
          selectedAgent={selectedAgent}
          hoveredAgent={hoveredAgent}
          onSnapshot={handleSnapshot}
        />

        <StationPinProjector stations={eventIndex.stations} pinElsRef={pinElsRef} />

        {/* 정적 공간: Cycles 라이트맵 수채화 리매핑 + 30° 펜 윤곽선 */}
        {bundle ? (
          <Suspense fallback={<WatercolorStudioArchitecture scene={manifest.scene} />}>
            {/* 외곽 수채화지 대지 평면 */}
            <mesh position={[cx, -0.04, cz]} rotation={[-Math.PI / 2, 0, 0]} raycast={() => null}>
              <planeGeometry args={[span * 6 + 60, span * 6 + 60]} />
              <meshBasicMaterial color={WC_PALETTE.paperBg} />
            </mesh>
            <WatercolorBakedRoom
              urls={bundle.glb}
              assetBase={bundle.assetBase}
              manifest={bundle.manifest}
              dollhouse={!showCeiling}
              showProps={showRoomProps}
            />
          </Suspense>
        ) : (
          <WatercolorStudioArchitecture scene={manifest.scene} />
        )}

        {/* GSAP 단일 카메라 노컷 아크 글라이드 */}
        <GlideCamera
          view={view}
          bounds={bounds}
          goal={cameraGoal}
          cancelGlideSeq={cancelGlideSeq}
          followPosRef={selectedPosRef}
          followEnabled={followAgent && selectedAgent !== null}
          onUserOrbitStart={onUserOrbitStart}
        />

        {/* 5대 인터랙티브 행사 스테이션 + 외부 정규화 GLB 카탈로그 + 수채화 셰이더/펜 윤곽선 */}
        <InteractiveStations
          stations={eventIndex.stations}
          seatSlotsMap={eventIndex.seatSlots}
          djSessionStartS={eventIndex.djSessionStartS}
          liveFrameRef={liveFrameRef}
          catalog={propCatalog}
          selectedObjectId={selectedObjectId}
          onSelectObject={(id) => onSelect({ kind: "object", id })}
          onHoverStation={handleHoverStation}
          onHoverEnd={handleHoverEnd}
        />

        {/* 수채 마커 대기열 바닥 가이드 */}
        {manifest.scene.queues.map((queue) => (
          <QueuePath
            key={queue.id}
            points={queue.points}
            highlighted={queue.id === selectedObjectId}
            alert={Boolean(stationSnapshots[queue.id]?.alert)}
          />
        ))}

        {/* 수채화 현장 운영 스태프 */}
        <ArticulatedStaff staff={manifest.scene.staff ?? []} objects={manifest.scene.objects} liveFrameRef={liveFrameRef} />

        {/* 혼잡도 히트맵 레이어 */}
        {density && <DensityLayer field={density} clock={clock} />}

        {/* 경량 1회 베이크 수채화 접지 음영(60 FPS 유지, 슬레이트 블루 그림자) */}
        <ContactShadows
          position={[cx, 0.008, cz]}
          scale={span}
          blur={2.2}
          far={2.1}
          opacity={0.28}
          frames={1}
          resolution={1024}
          color="#5D708A"
        />

        {/* 관절형 건축 수채화 참가자 피규어 */}
        <ArticulatedCrowdAvatars
          manifest={manifest}
          liveFrameRef={liveFrameRef}
          selectedAgent={selectedAgent}
          hoveredAgent={hoveredAgent}
          selectedPosRef={selectedPosRef}
          onSelectAgent={(index) => onSelect({ kind: "agent", index })}
          onHoverAgent={handleHoverAgent}
          onHoverEnd={handleHoverEnd}
          avatarUrl={avatarManifest.participant}
        />

        {selectedAgent !== null && <AgentSelectionFX posRef={selectedPosRef} journey={selectedJourney} />}
      </Canvas>

      {/* Cold-press 수채화지 미세 질감 오버레이(SVG 노이즈, 불투명도 ~4%, pointer-events: none) */}
      <div className="wc-paper-overlay" aria-hidden="true" />

      {/* 2D 투영 트레이싱지 미니핀 & 원형 SVG 진행률 링 레이어 (HUD 카드 아래 z-index: 5) */}
      <div className="sim-pins-layer" aria-hidden="true">
        {eventIndex.stations.map((st) => {
          const act = stationSnapshots[st.id];
          const isSel = st.id === selectedObjectId;
          const visible = showMiniPins || isSel || Boolean(act?.alert);
          return (
            <div
              key={st.id}
              ref={(el) => {
                if (el) pinElsRef.current.set(st.id, el);
                else pinElsRef.current.delete(st.id);
              }}
              className="sim-pin-anchor"
              style={{ display: visible ? "block" : "none", visibility: "hidden" }}
            >
              <StationMiniPinChip st={st} act={act} selected={isSel} />
            </div>
          );
        })}
      </div>
    </div>
  );
}
