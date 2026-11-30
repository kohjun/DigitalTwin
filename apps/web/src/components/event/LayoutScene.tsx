"use client";

import { ContactShadows, Environment, Lightformer, Line, OrbitControls, OrthographicCamera, PerspectiveCamera } from "@react-three/drei";
import { Canvas, useLoader, useThree } from "@react-three/fiber";
import type { ThreeEvent } from "@react-three/fiber";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { Prop3DObject } from "@/components/three/PropModels";
import { Label, Slab } from "@/components/three/primitives";
import type { FlatPolygon } from "@/components/three/primitives";
import { BakedModels } from "@/components/walkthrough/VenueModels";
import type { SceneParts } from "@/components/walkthrough/VenueModels";
import { isolate } from "@/components/walkthrough/isolate";
import { PropLights, PubEnvironment } from "@/components/walkthrough/profiles/BakedLighting";
import type { ResolvedVenueBundle } from "@/components/walkthrough/source";
import { defaultTuning } from "@/components/walkthrough/tuning";
import { STATIC_LAYER } from "@/components/walkthrough/types";
import type { Floor, LayoutDoc, LayoutObject, LayoutReport, Point, RectFootprint, Space, Zone } from "@/lib/api";
import type { CatalogItem } from "@/lib/catalog";
import { doorFrame, rectCorners } from "@/lib/plan-geometry";
import { token } from "@/lib/tokens";

export type ViewMode = "top" | "perspective" | "render";
export type ZoneRect = [number, number, number, number];
export type ZoomCommand = { kind: "in" | "out" | "fit"; n: number };

const ZOOM_STEP = 1.25;
const HANDLE_M = 0.24;
const HANDLE_HIT_M = 0.65;
const MIN_SIZE_M = 0.2;

type Override = { id: string; center: Point; size?: Point };

/** 도메인 좌표의 점을 시설물 회전각만큼 돌립니다. */
function rotate([x, y]: Point, degrees: number): Point {
  const a = (degrees * Math.PI) / 180;
  return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
}

/** 캔버스 색은 마운트할 때 토큰에서 한 번 읽습니다. */
function sceneColors() {
  return {
    background: token("canvas-bg"),
    floor: token("gray-0"),
    face: token("gray-0"),
    edge: token("gray-500"),
    selectedFace: token("brand-50"),
    selectedEdge: token("brand-600"),
    invalid: token("danger-border"),
    door: token("danger-bg"),
    zone: token("info-text"),
    queue: token("warning-border"),
    narrow: token("warning-bg"),
    narrowEdge: token("warning-border"),
  };
}
type SceneColors = ReturnType<typeof sceneColors>;
const MIN_ZONE_SIDE_M = 1;

const GRID_M = 0.1;
const CUTAWAY_M = 1.4;
const GROUND = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

const snap = (v: number) => Math.round(v / GRID_M) * GRID_M;
const toDomain = (p: THREE.Vector3): Point => [Number(snap(p.x).toFixed(3)), Number(snap(-p.z).toFixed(3))];

type Box = [number, number, number, number];

function boxOf(footprint: RectFootprint): Box {
  const points = rectCorners(footprint);
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

const overlaps = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/**
 * 2D/3D 도면용 공간 GLB.
 * useLoader 캐시를 절대 오염시키지 않도록 isolate() 복제본에만 1.4m 컷어웨이 클리핑을 적용합니다.
 */
function CutawayVenueModel({ url }: { url: string }) {
  const gltf = useLoader(GLTFLoader, url);
  const iso = useMemo(() => {
    const cloned = isolate(gltf, "layout_cutaway");
    const cut = [new THREE.Plane(new THREE.Vector3(0, -1, 0), CUTAWAY_M)];
    cloned.root.traverse((node) => {
      node.layers.set(STATIC_LAYER);
      if (node.name.toLowerCase().includes("ceiling")) node.visible = false;
      if (node instanceof THREE.Mesh) {
        const mats = Array.isArray(node.material) ? node.material : [node.material];
        for (const m of mats) {
          m.clippingPlanes = cut;
          m.side = THREE.DoubleSide;
        }
      }
    });
    return cloned;
  }, [gltf]);

  useEffect(() => () => iso.dispose(), [iso]);
  return <primitive object={iso.root} />;
}

/**
 * 고화질 번들이 없는 일반 공간의 3D 렌더 모드.
 * 도메인 mesh.py 화이트박스 GLB에 따뜻한 건축 인테리어 재질(우드 바닥·웜 스톤 벽·기둥)을 입혀 렌더링합니다.
 */
function StyledWhiteboxModel({ url, showCeiling }: { url: string; showCeiling: boolean }) {
  const gltf = useLoader(GLTFLoader, url);
  const prepared = useMemo(() => {
    const cloned = isolate(gltf, "layout_styled");
    const ceilings: THREE.Object3D[] = [];
    cloned.root.traverse((node) => {
      node.layers.set(STATIC_LAYER);
      const lower = node.name.toLowerCase();
      if (lower.includes("ceiling")) ceilings.push(node);
      if (node instanceof THREE.Mesh) {
        node.receiveShadow = true;
        node.castShadow = !lower.includes("floor") && !lower.includes("ceiling");
        const mats = Array.isArray(node.material) ? node.material : [node.material];
        for (const m of mats) {
          if (m instanceof THREE.MeshStandardMaterial) {
            m.clippingPlanes = [];
            m.side = THREE.DoubleSide;
            if (lower.includes("floor")) {
              m.color.set("#a68462");
              m.roughness = 0.62;
              m.metalness = 0.04;
            } else if (lower.includes("column") || lower.includes("pillar")) {
              m.color.set("#7d776f");
              m.roughness = 0.72;
              m.metalness = 0.05;
            } else if (lower.includes("ceiling")) {
              m.color.set("#dad5cc");
              m.roughness = 0.9;
            } else if (lower.includes("fixed")) {
              m.color.set("#5e5a54");
              m.roughness = 0.6;
              m.metalness = 0.1;
            } else {
              m.color.set("#ebe5dc");
              m.roughness = 0.84;
              m.metalness = 0.02;
            }
            m.needsUpdate = true;
          }
        }
      }
    });
    return { cloned, ceilings };
  }, [gltf]);

  useEffect(() => {
    for (const c of prepared.ceilings) c.visible = showCeiling;
  }, [prepared, showCeiling]);

  useEffect(() => () => prepared.cloned.dispose(), [prepared]);
  return <primitive object={prepared.cloned.root} />;
}

/**
 * 렌더 모드에 맞춰 톤매핑·노출·레이캐스터 레이어를 동기화합니다.
 * - raycaster는 레이어 0(인터랙티브 가구·바닥 평면·핸들)만 검사하므로 벽·천장에 가리지 않고 드래그할 수 있습니다.
 */
function RendererSync({ view, hasBaked, exposure }: { view: ViewMode; hasBaked: boolean; exposure: number }) {
  const gl = useThree((s) => s.gl);
  const raycaster = useThree((s) => s.raycaster);

  useEffect(() => {
    raycaster.layers.set(0);
  }, [raycaster]);

  useEffect(() => {
    if (view === "render") {
      gl.toneMapping = hasBaked ? THREE.AgXToneMapping : THREE.ACESFilmicToneMapping;
      gl.toneMappingExposure = hasBaked ? exposure : 1.05;
    } else {
      gl.toneMapping = THREE.NoToneMapping;
      gl.toneMappingExposure = 1.0;
    }
  }, [gl, view, hasBaked, exposure]);

  return null;
}

function Doors({ floor, colors, dimmed }: { floor: Floor; colors: SceneColors; dimmed: boolean }) {
  const spaces = floor.spaces as Space[];
  const items = (floor.openings ?? []).flatMap((opening) => {
    if (opening.kind !== "door" || !opening.passable) return [];
    const space = spaces.find((s) => s.id === opening.space_id);
    const frame = space ? doorFrame(space.boundary as Point[], opening) : null;
    if (!frame) return [];
    const front: FlatPolygon = {
      exterior: [
        frame.start,
        frame.end,
        [frame.end[0] - frame.normal[0], frame.end[1] - frame.normal[1]],
        [frame.start[0] - frame.normal[0], frame.start[1] - frame.normal[1]],
      ],
    };
    const roles = opening.roles ?? [];
    const label = roles.includes("emergency_exit") ? "비상구" : roles.includes("exit") ? "출구" : roles.includes("main_entrance") ? "주 출입구" : roles.includes("entrance") ? "입구" : null;
    const at: [number, number, number] = [(frame.start[0] + frame.end[0]) / 2 - frame.normal[0] * 0.5, 1.2, -((frame.start[1] + frame.end[1]) / 2 - frame.normal[1] * 0.5)];
    return [{ id: opening.id, front, label, at }];
  });
  return (
    <>
      {items.map((item) => (
        <group key={item.id}>
          <group raycast={() => null}>
            <Slab polygon={item.front} color={colors.door} opacity={dimmed ? 0.28 : 0.85} lift={0.015} />
          </group>
          {item.label && !dimmed && <Label text={item.label} position={item.at} size={0.48} />}
        </group>
      ))}
    </>
  );
}

function ObjectItem({
  item,
  footprint,
  selected,
  invalid,
  view,
  onDown,
  colors,
}: {
  item: LayoutObject;
  footprint: RectFootprint;
  selected: boolean;
  invalid: boolean;
  view: ViewMode;
  onDown: (event: ThreeEvent<PointerEvent>) => void;
  colors: SceneColors;
}) {
  const [cx, cy] = footprint.center as Point;
  const [w, d] = footprint.size as Point;
  const rotRad = ((footprint.rotation_deg ?? 0) * Math.PI) / 180;
  const edge = selected ? colors.selectedEdge : invalid ? colors.invalid : colors.edge;
  const ringY = view === "top" ? item.height_m + 0.02 : 0.025;
  const pad = 0.04;
  const outline: [number, number, number][] = [
    [-w / 2 - pad, ringY, -d / 2 - pad],
    [w / 2 + pad, ringY, -d / 2 - pad],
    [w / 2 + pad, ringY, d / 2 + pad],
    [-w / 2 - pad, ringY, d / 2 + pad],
    [-w / 2 - pad, ringY, -d / 2 - pad],
  ];

  // 2D 평면에서는 깔끔한 도면 박스(색상 반영), 3D 도면·3D 렌더에서는 실제 3D 가구/소품 모델로 렌더합니다.
  const topBoxGeom = useMemo(() => (view === "top" ? new THREE.BoxGeometry(w, item.height_m, d) : null), [view, w, item.height_m, d]);
  useEffect(() => () => topBoxGeom?.dispose(), [topBoxGeom]);

  if (view === "top" && topBoxGeom) {
    const face = invalid ? colors.invalid : selected ? colors.selectedFace : item.color || colors.face;
    return (
      <group position={[cx, 0, -cy]} rotation={[0, rotRad, 0]}>
        <mesh position={[0, item.height_m / 2, 0]} onPointerDown={onDown} onClick={(event) => event.stopPropagation()}>
          <boxGeometry args={[w, item.height_m, d]} />
          <meshStandardMaterial color={face} roughness={0.75} />
        </mesh>
        <lineSegments position={[0, item.height_m / 2, 0]} raycast={() => null}>
          <edgesGeometry args={[topBoxGeom]} />
          <lineBasicMaterial color={edge} />
        </lineSegments>
        {selected && <Line points={outline} color={edge} lineWidth={2.5} raycast={() => null} />}
      </group>
    );
  }

  return (
    <group position={[cx, 0, -cy]} rotation={[0, rotRad, 0]}>
      <Prop3DObject
        item={item}
        footprint={footprint}
        selected={selected}
        invalid={invalid}
        onDown={onDown}
        selectedColor={colors.selectedEdge}
        invalidColor={colors.invalid}
      />
      {(selected || invalid) && (
        <Line points={outline} color={invalid ? colors.invalid : colors.selectedEdge} lineWidth={2.6} raycast={() => null} />
      )}
    </group>
  );
}

function ZoneLayer({ zones, selectedZoneId, colors }: { zones: Zone[]; selectedZoneId: string | null; colors: SceneColors }) {
  return (
    <>
      {zones.map((zone) => {
        const points = zone.polygon as Point[];
        const selected = zone.id === selectedZoneId;
        const cx = points.reduce((sum, p) => sum + p[0], 0) / points.length;
        const cy = points.reduce((sum, p) => sum + p[1], 0) / points.length;
        return (
          <group key={zone.id}>
            <group raycast={() => null}>
              <Slab polygon={{ exterior: points as [number, number][] }} color={colors.zone} opacity={selected ? 0.18 : 0.07} lift={0.008} />
            </group>
            <Line points={[...points, points[0]].map(([x, y]) => [x, 0.03, -y] as [number, number, number])} color={colors.zone} lineWidth={selected ? 2.5 : 1.25} dashed={!selected} dashSize={0.4} gapSize={0.25} />
            <Label text={zone.label} position={[cx, 0.4, -cy]} size={0.45} />
          </group>
        );
      })}
    </>
  );
}

function Camera({ view, bounds, zoom: command }: { view: ViewMode; bounds: Box; zoom: ZoomCommand | null }) {
  const size = useThree((state) => state.size);
  const camera = useThree((state) => state.camera);
  const controls = useThree((state) => state.controls) as unknown as { update: () => void; target: THREE.Vector3 } | null;
  const [x0, y0, x1, y1] = bounds;
  const cx = (x0 + x1) / 2;
  const cz = -(y0 + y1) / 2;
  const spanX = x1 - x0 + 3;
  const spanY = y1 - y0 + 3;
  const span = Math.max(spanX, spanY);
  const zoom = useMemo(() => Math.min(size.width / spanX, size.height / spanY), [size.width, size.height, spanX, spanY]);

  // 정적 공간 메시(STATIC_LAYER=1)와 인터랙티브 가구(레이어 0)를 모두 렌더링하도록 카메라 레이어를 엽니다.
  useEffect(() => {
    camera.layers.enable(0);
    camera.layers.enable(STATIC_LAYER);
  }, [camera, view]);

  useEffect(() => {
    if (!command) return;
    if (camera instanceof THREE.OrthographicCamera) {
      camera.zoom = command.kind === "fit" ? zoom : command.kind === "in" ? camera.zoom * ZOOM_STEP : camera.zoom / ZOOM_STEP;
      camera.updateProjectionMatrix();
      if (command.kind === "fit" && controls) {
        controls.target.set(cx, 0, cz);
        camera.position.set(cx, 60, cz + 0.01);
      }
    } else if (controls) {
      if (command.kind === "fit") {
        controls.target.set(cx, 0, cz);
        camera.position.set(cx, span * 0.65, cz + span * 0.82);
      } else {
        const offset = camera.position.clone().sub(controls.target);
        offset.multiplyScalar(command.kind === "in" ? 1 / ZOOM_STEP : ZOOM_STEP);
        camera.position.copy(controls.target.clone().add(offset));
      }
    }
    controls?.update();
    // 명령 번호가 바뀔 때만 움직입니다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [command?.n]);

  return view === "top" ? (
    <>
      <OrthographicCamera makeDefault position={[cx, 60, cz + 0.01]} zoom={zoom} near={0.1} far={200} />
      <OrbitControls
        key="top"
        makeDefault
        target={[cx, 0, cz]}
        enableRotate={false}
        mouseButtons={{ LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN }}
      />
    </>
  ) : (
    <>
      <PerspectiveCamera makeDefault fov={42} position={[cx, span * 0.65, cz + span * 0.82]} near={0.1} far={800} />
      <OrbitControls key="3d" makeDefault target={[cx, 0, cz]} enableDamping dampingFactor={0.12} maxPolarAngle={Math.PI / 2.05} />
    </>
  );
}

function Editing({
  doc,
  report,
  selectedId,
  placing,
  placingRotation,
  drawingZone,
  showNarrow,
  showLabels,
  view,
  colors,
  onSelect,
  onMove,
  onResize,
  onPlace,
  onDrawZone,
}: {
  doc: LayoutDoc;
  report: LayoutReport;
  selectedId: string | null;
  placing: CatalogItem | null;
  placingRotation: number;
  drawingZone: boolean;
  showNarrow: boolean;
  showLabels: boolean;
  view: ViewMode;
  colors: SceneColors;
  onSelect: (id: string | null) => void;
  onMove: (id: string, center: Point) => void;
  onResize: (id: string, center: Point, size: Point) => void;
  onPlace: (center: Point) => void;
  onDrawZone: (rect: ZoneRect) => void;
}) {
  const controls = useThree((state) => state.controls) as unknown as { enabled: boolean } | null;
  const drag = useRef<{ id: string; dx: number; dy: number } | null>(null);
  const sketch = useRef<{ from: Point; to: Point } | null>(null);
  const [sketchRect, setSketchRect] = useState<ZoneRect | null>(null);
  const resize = useRef<{ id: string; anchor: Point; rotation: number } | null>(null);
  const latestOverride = useRef<Override | null>(null);
  const [override, setOverride] = useState<Override | null>(null);
  const [ghost, setGhost] = useState<Point | null>(null);

  useEffect(() => {
    if (!drag.current && !resize.current) setOverride(null);
  }, [doc]);

  const errors = useMemo(() => new Set(report.issues.filter((i) => i.severity === "error" && i.ref).map((i) => i.ref as string)), [report]);
  const objects = (doc.objects ?? []).filter((o) => o.footprint.shape === "rect");

  const rectOf = (item: LayoutObject): RectFootprint => {
    const footprint = item.footprint as RectFootprint;
    return override?.id === item.id ? { ...footprint, center: override.center, size: override.size ?? footprint.size } : footprint;
  };

  const finish = () => {
    if (sketch.current) {
      const { from, to } = sketch.current;
      sketch.current = null;
      setSketchRect(null);
      if (controls) controls.enabled = true;
      const rect: ZoneRect = [Math.min(from[0], to[0]), Math.min(from[1], to[1]), Math.max(from[0], to[0]), Math.max(from[1], to[1])];
      if (rect[2] - rect[0] >= MIN_ZONE_SIDE_M && rect[3] - rect[1] >= MIN_ZONE_SIDE_M) onDrawZone(rect);
      return;
    }
    if (resize.current) {
      const { id } = resize.current;
      resize.current = null;
      if (controls) controls.enabled = true;
      document.body.style.cursor = "";
      const latest = latestOverride.current;
      latestOverride.current = null;
      if (latest?.size) onResize(id, latest.center, latest.size);
      return;
    }
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    if (controls) controls.enabled = true;
    if (latestOverride.current) onMove(current.id, latestOverride.current.center);
    latestOverride.current = null;
  };

  useEffect(() => {
    window.addEventListener("pointerup", finish);
    return () => window.removeEventListener("pointerup", finish);
  });

  const down = (item: LayoutObject) => (event: ThreeEvent<PointerEvent>) => {
    if (placing || event.button !== 0) return;
    event.stopPropagation();
    onSelect(item.id);
    const point = event.ray.intersectPlane(GROUND, new THREE.Vector3());
    if (!point) return;
    const [cx, cy] = (item.footprint as RectFootprint).center as Point;
    drag.current = { id: item.id, dx: cx - point.x, dy: cy + point.z };
    if (controls) controls.enabled = false;
  };

  const startResize = (item: LayoutObject, corner: Point) => (event: ThreeEvent<PointerEvent>) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    const footprint = item.footprint as RectFootprint;
    const [w, d] = footprint.size as Point;
    const [cx, cy] = footprint.center as Point;
    const rotation = footprint.rotation_deg ?? 0;
    const [ox, oy] = rotate([(-corner[0] * w) / 2, (-corner[1] * d) / 2], rotation);
    resize.current = { id: item.id, anchor: [cx + ox, cy + oy], rotation };
    if (controls) controls.enabled = false;
  };

  const startSketch = (event: ThreeEvent<PointerEvent>) => {
    if (!drawingZone || event.button !== 0) return;
    event.stopPropagation();
    const point = toDomain(event.point);
    sketch.current = { from: point, to: point };
    if (controls) controls.enabled = false;
  };

  const move = (event: ThreeEvent<PointerEvent>) => {
    if (sketch.current) {
      const to = toDomain(event.point);
      sketch.current = { ...sketch.current, to };
      const { from } = sketch.current;
      setSketchRect([Math.min(from[0], to[0]), Math.min(from[1], to[1]), Math.max(from[0], to[0]), Math.max(from[1], to[1])]);
    } else if (resize.current) {
      const { id, anchor, rotation } = resize.current;
      const p: Point = [event.point.x, -event.point.z];
      const [lx, ly] = rotate([p[0] - anchor[0], p[1] - anchor[1]], -rotation);
      const size: Point = [Math.max(MIN_SIZE_M, snap(Math.abs(lx))), Math.max(MIN_SIZE_M, snap(Math.abs(ly)))];
      const [hx, hy] = rotate([(Math.sign(lx) || 1) * (size[0] / 2), (Math.sign(ly) || 1) * (size[1] / 2)], rotation);
      const next: Override = { id, center: [Number((anchor[0] + hx).toFixed(3)), Number((anchor[1] + hy).toFixed(3))], size: [Number(size[0].toFixed(2)), Number(size[1].toFixed(2))] };
      latestOverride.current = next;
      setOverride(next);
    } else if (drag.current) {
      const { id, dx, dy } = drag.current;
      const next = { id, center: [Number(snap(event.point.x + dx).toFixed(3)), Number(snap(-event.point.z + dy).toFixed(3))] as Point };
      latestOverride.current = next;
      setOverride(next);
    } else if (placing) {
      setGhost(toDomain(event.point));
    }
  };

  const click = (event: ThreeEvent<MouseEvent>) => {
    if (event.delta > 4 || drawingZone) return;
    if (placing) onPlace(toDomain(event.point));
    else onSelect(null);
  };

  const ghostFootprint: RectFootprint | null =
    placing && ghost ? { shape: "rect", center: ghost, size: placing.size, rotation_deg: placingRotation } : null;
  const activeId = override?.id;
  const moving = objects.find((o) => o.id === activeId);
  const others = objects.filter((o) => o.id !== activeId);
  const movingBox = moving ? boxOf(rectOf(moving)) : null;
  const ghostBox = ghostFootprint ? boxOf(ghostFootprint) : null;
  const collides = (box: Box | null) => box !== null && others.filter((o) => o.blocks_walking !== false).some((o) => overlaps(box, boxOf(rectOf(o))));

  return (
    <>
      <mesh rotation={[-Math.PI / 2, 0, 0]} onPointerDown={startSketch} onPointerMove={move} onClick={click} onPointerLeave={() => setGhost(null)}>
        <planeGeometry args={[600, 600]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
      </mesh>
      {objects.map((item) => {
        const fp = rectOf(item);
        const [cx, cy] = fp.center as Point;
        const isSelected = item.id === selectedId;
        return (
          <group key={item.id}>
            <ObjectItem
              item={item}
              footprint={fp}
              selected={isSelected}
              invalid={item.id === activeId ? collides(movingBox) : errors.has(item.id)}
              view={view}
              onDown={down(item)}
              colors={colors}
            />
            {(showLabels || isSelected) && (
              <Label text={item.label} position={[cx, Math.max(item.height_m, 0.3) + 0.42, -cy]} size={0.44} />
            )}
          </group>
        );
      })}
      {(() => {
        const item = objects.find((o) => o.id === selectedId);
        if (!item || placing || drawingZone) return null;
        const footprint = rectOf(item);
        const [cx, cy] = footprint.center as Point;
        const [w, d] = footprint.size as Point;
        const rotation = footprint.rotation_deg ?? 0;
        const corners: Point[] = [
          [1, 1],
          [-1, 1],
          [-1, -1],
          [1, -1],
        ];
        const [, y0] = boxOf(footprint);
        const handleY = view === "top" ? item.height_m + 0.03 : 0.06;
        return (
          <>
            <group position={[cx, 0, -cy]} rotation={[0, (rotation * Math.PI) / 180, 0]}>
              {corners.map(([sx, sy]) => (
                <group key={`${sx}${sy}`} position={[(sx * w) / 2, handleY, (-sy * d) / 2]}>
                  <mesh raycast={() => null}>
                    <boxGeometry args={[HANDLE_M, 0.07, HANDLE_M]} />
                    <meshBasicMaterial color={colors.selectedEdge} />
                  </mesh>
                  <mesh
                    position={[0, 0.04, 0]}
                    onPointerDown={startResize(item, [sx, sy])}
                    onPointerOver={() => (document.body.style.cursor = sx * sy > 0 ? "nesw-resize" : "nwse-resize")}
                    onPointerOut={() => !resize.current && (document.body.style.cursor = "")}
                    onClick={(event) => event.stopPropagation()}
                  >
                    <boxGeometry args={[HANDLE_HIT_M, 0.04, HANDLE_HIT_M]} />
                    <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                  </mesh>
                </group>
              ))}
            </group>
            <Label text={`${w.toFixed(1)} × ${d.toFixed(1)}m`} position={[cx, 0.38, -(y0 - 0.52)]} size={0.4} tone="brand" />
          </>
        );
      })()}
      {ghostFootprint && placing && (
        <group
          position={[ghostFootprint.center[0] as number, 0, -(ghostFootprint.center[1] as number)]}
          rotation={[0, (placingRotation * Math.PI) / 180, 0]}
          raycast={() => null}
        >
          <Prop3DObject
            item={{
              type: placing.type,
              height_m: placing.height,
              blocks_walking: placing.blocks,
              model_preset: placing.modelAssetId ? null : placing.modelPreset,
              color: placing.modelAssetId ? null : placing.color,
              model_asset_id: placing.modelAssetId ?? null,
            }}
            footprint={ghostFootprint}
            invalid={collides(ghostBox)}
            ghost
            selectedColor={colors.selectedEdge}
            invalidColor={colors.invalid}
          />
        </group>
      )}
      {objects.map((item) => {
        const queue = (item.service as { queue?: { path: Point[] }; access_point?: Point } | null | undefined)?.queue;
        if (!queue) return null;
        return <Line key={`q-${item.id}`} points={queue.path.map(([x, y]) => [x, 0.05, -y] as [number, number, number])} color={colors.queue} lineWidth={3} dashed dashSize={0.3} gapSize={0.2} />;
      })}
      {sketchRect && (
        <Slab
          polygon={{ exterior: [[sketchRect[0], sketchRect[1]], [sketchRect[2], sketchRect[1]], [sketchRect[2], sketchRect[3]], [sketchRect[0], sketchRect[3]]] }}
          color={colors.zone}
          opacity={0.25}
          lift={0.012}
        />
      )}
      {showNarrow &&
        report.narrow_zones.map((zone, index) => (
          <group key={index}>
            <Slab polygon={{ exterior: zone as [number, number][] }} color={colors.narrow} opacity={view === "render" ? 0.55 : 0.95} lift={0.02} />
            <Line
              points={[...(zone as Point[]), (zone as Point[])[0]].map(([x, y]) => [x, 0.035, -y] as [number, number, number])}
              color={colors.narrowEdge}
              lineWidth={1.5}
              dashed
              dashSize={0.2}
              gapSize={0.12}
            />
          </group>
        ))}
    </>
  );
}

export default function LayoutScene({
  floor,
  glbUrl,
  bundle = null,
  doc,
  report,
  selectedId,
  selectedZoneId,
  placing,
  placingRotation = 0,
  drawingZone,
  view,
  showZones = true,
  showNarrow = true,
  showLabels = true,
  showCeiling = false,
  showRoomProps = false,
  zoom = null,
  onSelect,
  onMove,
  onResize = () => {},
  onPlace,
  onDrawZone,
}: {
  floor: Floor;
  glbUrl: string | null;
  bundle?: ResolvedVenueBundle | null;
  doc: LayoutDoc;
  report: LayoutReport;
  selectedId: string | null;
  selectedZoneId: string | null;
  placing: CatalogItem | null;
  placingRotation?: number;
  drawingZone: boolean;
  view: ViewMode;
  showZones?: boolean;
  showNarrow?: boolean;
  showLabels?: boolean;
  showCeiling?: boolean;
  showRoomProps?: boolean;
  zoom?: ZoomCommand | null;
  onSelect: (id: string | null) => void;
  onMove: (id: string, center: Point) => void;
  onResize?: (id: string, center: Point, size: Point) => void;
  onPlace: (center: Point) => void;
  onDrawZone: (rect: ZoneRect) => void;
}) {
  const bounds = useMemo((): Box => {
    const points = (floor.spaces as Space[]).flatMap((s) => s.boundary as Point[]);
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }, [floor]);

  const colors = useMemo(sceneColors, []);
  const [, setBakedParts] = useState<SceneParts | null>(null);
  const onBakedParts = useCallback((parts: SceneParts) => setBakedParts(parts), []);

  const isRender = view === "render";
  const useBaked = isRender && Boolean(bundle);
  const bakedTuning = useMemo(() => defaultTuning(bundle?.manifest.three.toneMappingExposure ?? 1.0), [bundle]);
  const center: [number, number] = [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2];
  const span = Math.max(bounds[2] - bounds[0], bounds[3] - bounds[1]) + 4;
  const bg = useBaked ? "#0d0a08" : isRender ? "#1b1d22" : colors.background;

  return (
    <Canvas shadows={isRender && !useBaked} onCreated={({ gl }) => (gl.localClippingEnabled = true)} dpr={[1, 2]}>
      <color attach="background" args={[bg]} />
      <RendererSync view={view} hasBaked={useBaked} exposure={bakedTuning.exposure} />

      {/* 조명 구성: 고화질 베이크 번들 / 일반 스튜디오 3D 렌더 / 2D·3D 도면 */}
      {useBaked && bundle ? (
        <>
          <PubEnvironment emitters={bundle.config?.env_emitters ?? []} center={center} gain={bakedTuning.emitterGain} />
          <PropLights lights={bundle.config?.prop_lights ?? []} gain={bakedTuning.propLights} fill={Math.max(bakedTuning.propFill, 0.5)} />
          <directionalLight position={[center[0] + 8, 18, -center[1] + 10]} intensity={0.45} color="#fff2de" />
          <ContactShadows
            position={[center[0], 0.006, -center[1]]}
            scale={span}
            blur={1.8}
            far={2.6}
            opacity={0.48}
            frames={1}
            resolution={512}
          />
        </>
      ) : isRender ? (
        <>
          <Environment frames={1} resolution={128}>
            <color attach="background" args={["#262421"]} />
            <Lightformer form="rect" intensity={1.8} color="#fff3e0" position={[0, 8, 0]} rotation={[Math.PI / 2, 0, 0]} scale={[14, 14, 1]} />
            <Lightformer form="rect" intensity={0.7} color="#cfe0f5" position={[10, 4, 10]} scale={[10, 6, 1]} />
            <Lightformer form="rect" intensity={0.5} color="#ffd9b3" position={[-10, 4, -8]} scale={[10, 6, 1]} />
          </Environment>
          <hemisphereLight args={["#fff5e8", "#3a3530", 0.72]} />
          <directionalLight
            position={[center[0] + 10, 22, -center[1] + 12]}
            intensity={1.35}
            color="#fff8ee"
            castShadow
            shadow-mapSize={[1024, 1024]}
            shadow-bias={-0.0005}
          />
          <directionalLight position={[center[0] - 12, 14, -center[1] - 10]} intensity={0.4} color="#d4e3f7" />
          <ContactShadows
            position={[center[0], 0.006, -center[1]]}
            scale={span}
            blur={2.0}
            far={2.8}
            opacity={0.42}
            frames={1}
            resolution={512}
          />
        </>
      ) : (
        <>
          <ambientLight intensity={1.25} />
          <directionalLight position={[12, 30, 18]} intensity={1.45} />
        </>
      )}

      <Camera view={view} bounds={bounds} zoom={zoom} />

      {/* 공간 모델: 고화질 베이크 번들 vs 스타일드 화이트박스 vs 1.4m 컷어웨이 도면 */}
      {useBaked && bundle ? (
        <Suspense fallback={null}>
          <BakedModels
            urls={bundle.glb}
            assetBase={bundle.assetBase}
            manifest={bundle.manifest}
            tuning={bakedTuning}
            dollhouse={!showCeiling}
            showProps={showRoomProps}
            onParts={onBakedParts}
          />
        </Suspense>
      ) : isRender && glbUrl ? (
        <Suspense fallback={null}>
          <StyledWhiteboxModel url={glbUrl} showCeiling={showCeiling} />
        </Suspense>
      ) : glbUrl ? (
        <Suspense fallback={null}>
          <CutawayVenueModel url={glbUrl} />
        </Suspense>
      ) : null}

      {/* 평면/3D 도면에서는 흰 바닥 슬래브를 깔고, 3D 렌더에서는 실제 공간 바닥 재질이 보이도록 생략합니다 */}
      {!isRender &&
        (floor.spaces as Space[]).map((space) => (
          <Slab key={space.id} polygon={{ exterior: space.boundary as [number, number][] }} color={colors.floor} lift={0.004} />
        ))}

      <Doors floor={floor} colors={colors} dimmed={isRender} />
      {showZones && <ZoneLayer zones={(doc.zones ?? []) as Zone[]} selectedZoneId={selectedZoneId} colors={colors} />}
      <Editing
        doc={doc}
        report={report}
        selectedId={selectedId}
        placing={placing}
        placingRotation={placingRotation}
        drawingZone={drawingZone}
        showNarrow={showNarrow}
        showLabels={showLabels}
        view={view}
        colors={colors}
        onSelect={onSelect}
        onMove={onMove}
        onResize={onResize}
        onPlace={onPlace}
        onDrawZone={onDrawZone}
      />
    </Canvas>
  );
}
