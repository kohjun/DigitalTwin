"use client";

import { Line, OrbitControls, OrthographicCamera, PerspectiveCamera } from "@react-three/drei";
import { Canvas, useLoader, useThree } from "@react-three/fiber";
import type { ThreeEvent } from "@react-three/fiber";
import { Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { Label, Slab } from "@/components/three/primitives";
import type { FlatPolygon } from "@/components/three/primitives";
import type { Floor, LayoutDoc, LayoutObject, LayoutReport, Point, RectFootprint, Space, Zone } from "@/lib/api";
import type { CatalogItem } from "@/lib/catalog";
import { doorFrame, rectCorners } from "@/lib/plan-geometry";
import { token } from "@/lib/tokens";

export type ViewMode = "top" | "perspective";
export type ZoneRect = [number, number, number, number];
export type ZoomCommand = { kind: "in" | "out" | "fit"; n: number };

const ZOOM_STEP = 1.25;
const HANDLE_M = 0.3;
// 보이는 핸들보다 넓게 잡히도록 투명한 판을 겹쳐 둡니다.
const HANDLE_HIT_M = 0.7;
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

function VenueModel({ url }: { url: string }) {
  const gltf = useLoader(GLTFLoader, url);
  useLayoutEffect(() => {
    // 천장은 숨기고 벽은 낮게 잘라 내부 배치가 보이게 합니다.
    const cut = [new THREE.Plane(new THREE.Vector3(0, -1, 0), CUTAWAY_M)];
    gltf.scene.traverse((node) => {
      if (node.name.toLowerCase().includes("ceiling")) node.visible = false;
      if (node instanceof THREE.Mesh) {
        const material = node.material as THREE.MeshStandardMaterial;
        material.clippingPlanes = cut;
        material.side = THREE.DoubleSide;
      }
    });
  }, [gltf]);
  return <primitive object={gltf.scene} />;
}

function Doors({ floor, colors }: { floor: Floor; colors: SceneColors }) {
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
          <Slab polygon={item.front} color={colors.door} opacity={0.9} lift={0.015} />
          {item.label && <Label text={item.label} position={item.at} size={0.5} />}
        </group>
      ))}
    </>
  );
}

function ObjectBox({
  item,
  footprint,
  selected,
  invalid,
  onDown,
  colors,
}: {
  item: LayoutObject;
  footprint: RectFootprint;
  selected: boolean;
  invalid: boolean;
  onDown: (event: ThreeEvent<PointerEvent>) => void;
  colors: SceneColors;
}) {
  const [cx, cy] = footprint.center as Point;
  const [w, d] = footprint.size as Point;
  const face = invalid ? colors.invalid : selected ? colors.selectedFace : colors.face;
  const edge = selected ? colors.selectedEdge : invalid ? colors.invalid : colors.edge;
  const top = item.height_m + 0.01;
  const outline: [number, number, number][] = [
    [-w / 2, top, -d / 2],
    [w / 2, top, -d / 2],
    [w / 2, top, d / 2],
    [-w / 2, top, d / 2],
    [-w / 2, top, -d / 2],
  ];
  return (
    <group position={[cx, 0, -cy]} rotation={[0, ((footprint.rotation_deg ?? 0) * Math.PI) / 180, 0]}>
      <mesh position={[0, item.height_m / 2, 0]} onPointerDown={onDown} onClick={(event) => event.stopPropagation()}>
        <boxGeometry args={[w, item.height_m, d]} />
        <meshStandardMaterial color={face} />
      </mesh>
      <lineSegments position={[0, item.height_m / 2, 0]} raycast={() => null}>
        <edgesGeometry args={[new THREE.BoxGeometry(w, item.height_m, d)]} />
        <lineBasicMaterial color={edge} />
      </lineSegments>
      {selected && <Line points={outline} color={edge} lineWidth={2.5} raycast={() => null} />}
    </group>
  );
}

function ZoneLayer({ zones, selectedZoneId, colors }: { zones: Zone[]; selectedZoneId: string | null; colors: SceneColors }) {
  // 구역 면은 클릭을 받지 않습니다. 시설물 선택과 빈 곳 클릭을 가리지 않게 하려는 것입니다.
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

  // 확대·축소·전체 맞춤 버튼은 같은 장면의 카메라만 움직입니다.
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
        camera.position.set(cx, span * 0.72, cz + span * 0.9);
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
      <PerspectiveCamera makeDefault fov={42} position={[cx, span * 0.72, cz + span * 0.9]} near={0.1} far={800} />
      <OrbitControls key="3d" makeDefault target={[cx, 0, cz]} enableDamping dampingFactor={0.12} maxPolarAngle={Math.PI / 2.05} />
    </>
  );
}

function Editing({
  doc,
  report,
  selectedId,
  placing,
  drawingZone,
  showNarrow,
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
  drawingZone: boolean;
  showNarrow: boolean;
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

  // 서버 응답으로 문서가 바뀌면 드래그 중 임시 위치를 지웁니다.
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
    // 끌지 않고 클릭만 했으면 명령을 보내지 않습니다.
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

  /** 모서리 핸들: 반대쪽 모서리를 고정하고 크기를 바꿉니다. corner는 (±1, ±1) 로컬 방향입니다. */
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

  const ghostFootprint: RectFootprint | null = placing && ghost ? { shape: "rect", center: ghost, size: placing.size, rotation_deg: 0 } : null;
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
      {objects.map((item) => (
        <group key={item.id}>
          <ObjectBox
            item={item}
            footprint={rectOf(item)}
            selected={item.id === selectedId}
            invalid={item.id === activeId ? collides(movingBox) : errors.has(item.id)}
            onDown={down(item)}
            colors={colors}
          />
          <Label text={item.label} position={[(rectOf(item).center as Point)[0], item.height_m + 0.5, -(rectOf(item).center as Point)[1]]} size={0.5} />
        </group>
      ))}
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
        return (
          <>
            <group position={[cx, 0, -cy]} rotation={[0, (rotation * Math.PI) / 180, 0]}>
              {corners.map(([sx, sy]) => (
                <group key={`${sx}${sy}`} position={[(sx * w) / 2, item.height_m + 0.03, (-sy * d) / 2]}>
                  <mesh raycast={() => null}>
                    <boxGeometry args={[HANDLE_M, 0.06, HANDLE_M]} />
                    <meshBasicMaterial color={colors.selectedEdge} />
                  </mesh>
                  <mesh
                    position={[0, 0.04, 0]}
                    onPointerDown={startResize(item, [sx, sy])}
                    onPointerOver={() => (document.body.style.cursor = sx * sy > 0 ? "nesw-resize" : "nwse-resize")}
                    onPointerOut={() => !resize.current && (document.body.style.cursor = "")}
                    onClick={(event) => event.stopPropagation()}
                  >
                    <boxGeometry args={[HANDLE_HIT_M, 0.02, HANDLE_HIT_M]} />
                    <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                  </mesh>
                </group>
              ))}
            </group>
            <Label text={`${w.toFixed(1)} × ${d.toFixed(1)}m`} position={[cx, 0.4, -(y0 - 0.55)]} size={0.42} tone="brand" />
          </>
        );
      })()}
      {ghostFootprint && placing && (
        <group position={[ghostFootprint.center[0] as number, 0, -(ghostFootprint.center[1] as number)]}>
          <mesh position={[0, placing.height / 2, 0]}>
            <boxGeometry args={[placing.size[0], placing.height, placing.size[1]]} />
            <meshStandardMaterial color={collides(ghostBox) ? colors.invalid : colors.selectedFace} transparent opacity={0.75} />
          </mesh>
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
            <Slab polygon={{ exterior: zone as [number, number][] }} color={colors.narrow} opacity={0.95} lift={0.02} />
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
  doc,
  report,
  selectedId,
  selectedZoneId,
  placing,
  drawingZone,
  view,
  showZones = true,
  showNarrow = true,
  zoom = null,
  onSelect,
  onMove,
  onResize = () => {},
  onPlace,
  onDrawZone,
}: {
  floor: Floor;
  glbUrl: string | null;
  doc: LayoutDoc;
  report: LayoutReport;
  selectedId: string | null;
  selectedZoneId: string | null;
  placing: CatalogItem | null;
  drawingZone: boolean;
  view: ViewMode;
  showZones?: boolean;
  showNarrow?: boolean;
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

  return (
    <Canvas onCreated={({ gl }) => (gl.localClippingEnabled = true)} dpr={[1, 2]}>
      <color attach="background" args={[colors.background]} />
      <ambientLight intensity={1.3} />
      <directionalLight position={[12, 30, 18]} intensity={1.6} />
      <Camera view={view} bounds={bounds} zoom={zoom} />
      {glbUrl && (
        <Suspense fallback={null}>
          <VenueModel url={glbUrl} />
        </Suspense>
      )}
      {(floor.spaces as Space[]).map((space) => (
        <Slab key={space.id} polygon={{ exterior: space.boundary as [number, number][] }} color={colors.floor} lift={0.004} />
      ))}
      <Doors floor={floor} colors={colors} />
      {showZones && <ZoneLayer zones={(doc.zones ?? []) as Zone[]} selectedZoneId={selectedZoneId} colors={colors} />}
      <Editing
        doc={doc}
        report={report}
        selectedId={selectedId}
        placing={placing}
        drawingZone={drawingZone}
        showNarrow={showNarrow}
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
