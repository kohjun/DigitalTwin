"use client";

import { OrbitControls } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { ComponentRef, RefObject } from "react";
import * as THREE from "three";
import { Label, Slab } from "@/components/three/primitives";
import { STATE_META, Trajectory } from "@/lib/playback";
import type { DensityField, Manifest, PolygonData, Scene } from "@/lib/playback";
import { DENSITY_OPACITY, DENSITY_TOKENS, token } from "@/lib/tokens";

export type PlaybackClock = { seconds: number; playing: boolean; speed: number };
export type ViewMode = "perspective" | "top";

/** 재생 장면 색. 시설물은 유형과 관계없이 중립 면으로 그려 사람과 혼잡도가 먼저 보이게 합니다. */
function venueColors() {
  return {
    floor: token("gray-0"),
    blocked: token("danger-bg"),
    exit: token("info-bg"),
    entry: token("success-bg"),
    openArea: token("brand-100"),
    wall: token("gray-300"),
    fixed: token("gray-400"),
    object: token("gray-0"),
    queue: token("warning-border"),
  };
}

function centerOf(polygon: PolygonData): [number, number] {
  const points = polygon.exterior;
  const x = points.reduce((sum, p) => sum + p[0], 0) / points.length;
  const y = points.reduce((sum, p) => sum + p[1], 0) / points.length;
  return [x, y];
}

function QueueMarks({ points, color }: { points: [number, number][]; color: string }) {
  return (
    <>
      {points.map(([x, y]) => (
        <mesh key={`${x},${y}`} position={[x, 0.02, -y]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[0.13, 0.17, 20]} />
          <meshBasicMaterial color={color} />
        </mesh>
      ))}
    </>
  );
}

function Venue({ scene }: { scene: Scene }) {
  const c = useMemo(venueColors, []);
  return (
    <group>
      <Slab polygon={scene.walkable} color={c.floor} />
      {scene.blocked.map((polygon, index) => (
        <Slab key={index} polygon={polygon} color={c.blocked} opacity={0.9} lift={0.01} />
      ))}
      {scene.portals.map((portal) => (
        <Slab
          key={portal.id}
          polygon={portal.apron}
          color={portal.is_exit ? c.exit : c.entry}
          opacity={0.8}
          lift={0.01}
        />
      ))}
      {scene.open_areas.map((area) => (
        <Slab key={area.id} polygon={area.polygon} color={c.openArea} opacity={0.45} lift={0.012} />
      ))}
      {scene.walls.map((polygon, index) => (
        <Slab key={index} polygon={polygon} height={scene.wall_height_m} color={c.wall} opacity={0.6} />
      ))}
      {scene.fixed.map((item) => (
        <Slab key={item.id} polygon={item.polygon} height={item.height_m} color={c.fixed} />
      ))}
      {scene.objects.map((object) => {
        const [x, y] = centerOf(object.polygon);
        return (
          <group key={object.id}>
            <Slab polygon={object.polygon} height={object.height_m} color={c.object} />
            <Label text={object.label} position={[x, object.height_m + 0.55, -y]} />
          </group>
        );
      })}
      {scene.queues.map((queue) => (
        <QueueMarks key={queue.id} points={queue.points} color={c.queue} />
      ))}
    </group>
  );
}

function Agents({
  manifest,
  trajectory,
  clock,
  counts,
}: {
  manifest: Manifest;
  trajectory: Trajectory;
  clock: RefObject<PlaybackClock>;
  counts: RefObject<Uint16Array>;
}) {
  const count = manifest.n_agents;
  const mesh = useRef<THREE.InstancedMesh>(null);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  const palette = useMemo(
    () => manifest.state_names.map((name) => new THREE.Color(token(STATE_META[name]?.token ?? "gray-400"))),
    [manifest.state_names],
  );
  const visible = useMemo(
    () => manifest.state_names.map((name) => STATE_META[name]?.visible ?? false),
    [manifest.state_names],
  );
  const xy = useMemo(() => new Float32Array(count * 2), [count]);
  const states = useMemo(() => new Uint8Array(count), [count]);

  useLayoutEffect(() => {
    if (mesh.current) mesh.current.setColorAt(0, palette[0]);
  }, [palette]);

  useFrame((_, delta) => {
    const current = clock.current;
    const instances = mesh.current;
    if (!instances) return;
    if (current.playing) {
      current.seconds = Math.min(current.seconds + Math.min(delta, 0.1) * current.speed, trajectory.durationSeconds);
      if (current.seconds >= trajectory.durationSeconds) current.playing = false;
    }
    trajectory.ensure(current.seconds);
    if (!trajectory.sample(current.seconds, xy, states)) return;

    counts.current.fill(0);
    for (let i = 0; i < count; i += 1) {
      const state = states[i];
      counts.current[state] += 1;
      const hidden = !visible[state] || Number.isNaN(xy[i * 2]);
      dummy.position.set(xy[i * 2] || 0, 0.8, -(xy[i * 2 + 1] || 0));
      dummy.scale.setScalar(hidden ? 0 : 1);
      dummy.updateMatrix();
      instances.setMatrixAt(i, dummy.matrix);
      instances.setColorAt(i, palette[state]);
    }
    instances.instanceMatrix.needsUpdate = true;
    if (instances.instanceColor) instances.instanceColor.needsUpdate = true;
  });

  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, count]} frustumCulled={false}>
      <capsuleGeometry args={[0.2, 1.15, 4, 10]} />
      <meshStandardMaterial />
    </instancedMesh>
  );
}

const CELL_PX = 12;
const MIN_VISIBLE = 1; // 0.1명/㎡ 미만은 그리지 않습니다.
const LIMITS = [5, 10, 20, 40]; // 등급 경계(0.1명/㎡ 단위): 0.5, 1, 2, 4

function levelOf(value: number): number {
  const index = LIMITS.findIndex((limit) => value < limit);
  return index === -1 ? 4 : index;
}

/** 135° 빗금 타일. 4·5등급 면 위에 덧그려 색 외에 모양으로도 구분합니다. */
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

/**
 * 혼잡도 격자. 등급별 면(불투명도 0.55–0.9), 4·5등급 빗금, 5등급 덩어리 외곽선 2px를 그립니다.
 * 캔버스 맨 윗줄이 격자의 가장 북쪽(y 큰 쪽) 행입니다.
 */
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
    const level = (col: number, row: number) => (col < 0 || row < 0 || col >= nx || row >= ny || values[row * nx + col] < MIN_VISIBLE ? -1 : levelOf(values[row * nx + col]));
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const patterns = hatches.map((tile) => ctx.createPattern(tile, "repeat"));
    for (let row = 0; row < ny; row += 1) {
      const top = (ny - 1 - row) * CELL_PX;
      for (let col = 0; col < nx; col += 1) {
        const lv = level(col, row);
        if (lv < 0) continue;
        ctx.globalAlpha = DENSITY_OPACITY[lv];
        ctx.fillStyle = colors[lv];
        ctx.fillRect(col * CELL_PX, top, CELL_PX, CELL_PX);
        ctx.globalAlpha = 1;
        if (lv >= 3 && patterns[lv - 3]) {
          ctx.fillStyle = patterns[lv - 3] as CanvasPattern;
          ctx.fillRect(col * CELL_PX, top, CELL_PX, CELL_PX);
        }
      }
    }
    // 5등급 덩어리의 바깥 변에만 선을 긋습니다.
    ctx.strokeStyle = line;
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let row = 0; row < ny; row += 1) {
      const top = (ny - 1 - row) * CELL_PX;
      for (let col = 0; col < nx; col += 1) {
        if (level(col, row) !== 4) continue;
        const x = col * CELL_PX;
        if (level(col, row + 1) !== 4) (ctx.moveTo(x, top), ctx.lineTo(x + CELL_PX, top));
        if (level(col, row - 1) !== 4) (ctx.moveTo(x, top + CELL_PX), ctx.lineTo(x + CELL_PX, top + CELL_PX));
        if (level(col - 1, row) !== 4) (ctx.moveTo(x, top), ctx.lineTo(x, top + CELL_PX));
        if (level(col + 1, row) !== 4) (ctx.moveTo(x + CELL_PX, top), ctx.lineTo(x + CELL_PX, top + CELL_PX));
      }
    }
    ctx.stroke();
    texture.needsUpdate = true;
  });

  return (
    <mesh position={[origin[0] + (nx * cell) / 2, 0.03, -(origin[1] + (ny * cell) / 2)]} rotation={[-Math.PI / 2, 0, 0]}>
      <planeGeometry args={[nx * cell, ny * cell]} />
      <meshBasicMaterial map={texture} transparent depthWrite={false} toneMapped={false} />
    </mesh>
  );
}

function CameraRig({ view, bounds }: { view: ViewMode; bounds: Scene["bounds"] }) {
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null);
  const camera = useThree((state) => state.camera);
  const [minX, minY, maxX, maxY] = bounds;
  const centerX = (minX + maxX) / 2;
  const centerZ = -(minY + maxY) / 2;
  const span = Math.max(maxX - minX, maxY - minY);

  useEffect(() => {
    if (view === "top") {
      camera.position.set(centerX, span * 1.45, centerZ + 0.01);
    } else {
      camera.position.set(centerX, span * 0.72, centerZ + span * 0.92);
    }
    controls.current?.target.set(centerX, 0, centerZ);
    controls.current?.update();
  }, [camera, view, centerX, centerZ, span]);

  return <OrbitControls ref={controls} makeDefault enableDamping dampingFactor={0.12} maxPolarAngle={Math.PI / 2.05} />;
}

export default function VenueCanvas({
  manifest,
  trajectory,
  clock,
  counts,
  view,
  density,
}: {
  manifest: Manifest;
  trajectory: Trajectory;
  clock: RefObject<PlaybackClock>;
  counts: RefObject<Uint16Array>;
  view: ViewMode;
  density: DensityField | null;
}) {
  return (
    <Canvas camera={{ fov: 42, near: 0.1, far: 500, position: [10, 20, 30] }} dpr={[1, 2]}>
      <color attach="background" args={[token("canvas-bg")]} />
      <ambientLight intensity={1.1} />
      <directionalLight position={[12, 30, 18]} intensity={1.8} />
      <Venue scene={manifest.scene} />
      {density && <DensityLayer field={density} clock={clock} />}
      <Agents manifest={manifest} trajectory={trajectory} clock={clock} counts={counts} />
      <CameraRig view={view} bounds={manifest.scene.bounds} />
    </Canvas>
  );
}
