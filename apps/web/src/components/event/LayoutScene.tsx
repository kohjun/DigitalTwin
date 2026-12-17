"use client";

import { ContactShadows, Environment, Html, Lightformer, Line, OrbitControls, OrthographicCamera, PerspectiveCamera } from "@react-three/drei";
import { Canvas, useLoader, useThree } from "@react-three/fiber";
import { roomDisplay, roomLighting } from "@/lib/roomLighting";
import type { ThreeEvent } from "@react-three/fiber";
import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { CustomGlbProp, Prop3DObject } from "@/components/three/PropModels";
import { itemDesigns, type RoomDesign } from "@/components/three/roomDesign";
import { isRoundTable } from "@/components/three/furnitureGeometry";
import { ScreenProjection, type ScreenPlayback } from "@/components/three/ScreenProjection";
import { CatalogGlbProp } from "@/components/three/CatalogGlbProp";
import { matchCatalogProp, usePropCatalog } from "@/lib/propCatalog";
import { Label, Slab, polygonFurnitureGeometry } from "@/components/three/primitives";
import type { FlatPolygon } from "@/components/three/primitives";
import { BakedModels, wallCutPlanes, WhiteboxModel } from "@/components/walkthrough/VenueModels";
import { isolate } from "@/components/walkthrough/isolate";
import { PropLights, PubEnvironment } from "@/components/walkthrough/profiles/BakedLighting";
import type { ResolvedVenueBundle } from "@/components/walkthrough/source";
import { defaultTuning } from "@/components/walkthrough/tuning";
import { STATIC_LAYER } from "@/components/walkthrough/types";
import type { EventAssessment, Floor, LayoutDoc, LayoutObject, LayoutReport, Point, RectFootprint, Space, Zone } from "@/lib/api";
import { catalogMountOffset, type CatalogItem } from "@/lib/catalog";
import { doorFrame, modelBounds, rectCorners } from "@/lib/plan-geometry";
import { doorIsOpen } from "@/lib/doors";
import { ClosedDoors } from "@/components/three/ClosedDoors";
import { PhotoWindows } from "@/components/three/PhotoWindows";
import { planCutRings, unseenGeometry, unseenHatch } from "@/components/three/coverageGeometry";
import { DecorLights } from "@/components/three/DecorLights";
import { isFrontWallDecor } from "@/components/three/decorLighting";
import { GroundShadows, RoomLighting } from "@/components/three/RoomLighting";
import { RoomTrim } from "@/components/three/RoomTrim";
import { footprintLevel, placementLevel } from "@/lib/installation";
import { pickFloorSurface } from "@/components/walkthrough/collision";
import { createWatercolorStandardMaterial } from "@/lib/watercolorMaterial";
import { alignFurniture, rectShape, type AlignmentGuide, type GuideShape } from "@/lib/furnitureGuides";
import { closestGap, formatGap, type FurnitureGap } from "@/lib/furnitureDistance";
import { translated } from "./selectionGeometry";
import SpatialHandles from "./SpatialHandles";
import { token } from "@/lib/tokens";
import ConnectionLayer, { type ConnectedLevel } from "../archviz/ConnectionLayer";

export type ViewMode = "top" | "perspective" | "render";
export type ZoneRect = [number, number, number, number];
export type ZoomCommand = { kind: "in" | "out" | "fit"; n: number };

const ZOOM_STEP = 1.25;
const HANDLE_M = 0.24;
const HANDLE_HIT_M = 0.65;
const MIN_SIZE_M = 0.2;

type Override = { id: string; center: Point; size?: Point; angle?: number; guides?: AlignmentGuide[] };

function guideFootprint({ id, footprint: fp }: LayoutObject): GuideShape {
  if (fp.shape === "polygon") return { id, points: fp.points as Point[] };
  if (fp.shape === "circle") return { id, points: [fp.center], radius: fp.radius_m };
  return rectShape(id, fp.center, fp.size[0], fp.size[1], fp.rotation_deg ?? 0);
}

function GapMeasure({ gap, target }: { gap: FurnitureGap; target?: string }) {
  const { from: [x, y], to: [u, v], distance, overlap } = gap;
  const vertical = Math.abs(u - x) < Math.abs(v - y);
  const text = overlap ? "겹침" : distance === 0 ? "맞닿음" : formatGap(distance);
  return <>
    {distance >= .0005 && <Line points={[[x, .12, -y], [u, .12, -v]]} color="#0F172A" lineWidth={2}
      transparent depthTest={false} depthWrite={false} renderOrder={1001} toneMapped={false} raycast={() => null} />}
    <Html center position={[(x + u) / 2, .12, -(y + v) / 2]} zIndexRange={[2, 1]} wrapperClass="studio-gap-anchor">
      <span className="studio-gap-value" data-overlap={overlap} data-vertical={vertical}
        aria-label={`${target ?? "가장 가까운 가구"}까지 간격 ${text}`}>{text}</span>
    </Html>
  </>;
}

function AlignmentLines({ guides }: { guides: AlignmentGuide[] }) {
  return <>{guides.map(({ axis, value, start, end, kind }) => {
    const point = (m: number): [number, number, number] => axis === 0 ? [value, .1, -m] : [m, .1, -value];
    return <Line key={axis} points={[point(start - .2), point(end + .2)]}
      color="#0A84FE" lineWidth={1.5} dashed={kind === "center"} dashSize={.14} gapSize={.07}
      depthTest={false} depthWrite={false} transparent renderOrder={1000} toneMapped={false} raycast={() => null} />;
  })}</>;
}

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
    face: token("brand-50"),
    edge: token("gray-500"),
    selectedFace: token("brand-100"),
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
function CutawayVenueModel({ url, cutFrontY }: { url: string; cutFrontY?: number }) {
  const gltf = useLoader(GLTFLoader, url);
  const iso = useMemo(() => {
    const cloned = isolate(gltf, "layout_cutaway");
    const cut = wallCutPlanes(CUTAWAY_M, cutFrontY);
    cloned.root.traverse((node) => {
      node.layers.set(STATIC_LAYER);
      if (node.name.toLowerCase().includes("ceiling")) node.visible = false;
      if (node instanceof THREE.Mesh) {
        const mats = Array.isArray(node.material) ? node.material : [node.material];
        for (const m of mats) {
          if (!/^(steps|terrace|floor)/i.test(node.name)) {
            m.clippingPlanes = cut;
            m.clipIntersection = cut.length > 1;
          }
          m.side = THREE.DoubleSide;
        }
      }
    });
    return cloned;
  }, [gltf, cutFrontY]);

  useEffect(() => () => iso.dispose(), [iso]);
  return <primitive object={iso.root} />;
}

/**
 * 렌더 모드에 맞춰 톤매핑·노출·레이캐스터 레이어를 동기화합니다.
 * - raycaster는 레이어 0(인터랙티브 가구·바닥 평면·핸들)만 검사하므로 벽·천장에 가리지 않고 드래그할 수 있습니다.
 */
function RendererSync({ view, exposure, still }: { view: ViewMode; exposure: number; still?:{capture?:ReactNode} }) {
  const gl = useThree((s) => s.gl);
  const raycaster = useThree((s) => s.raycaster);
  const invalidate = useThree((s) => s.invalidate);

  useEffect(() => {
    raycaster.layers.set(0);
  }, [raycaster]);

  useEffect(() => {
    if (view === "render") {
      gl.toneMapping = THREE.NeutralToneMapping;
      gl.toneMappingExposure = exposure;
    } else {
      gl.toneMapping = THREE.NoToneMapping;
      gl.toneMappingExposure = 1.0;
    }
  }, [gl, view, exposure]);

  // The whitebox toggles ceiling visibility and changes finishes imperatively.
  // Repaint on a new comparison view even if the GLB URL is unchanged.
  useEffect(()=>{
    if(still)invalidate();
  },[still,invalidate]);

  return null;
}

function Doors({ floor, doc, colors, dimmed }: { floor: Floor; doc: LayoutDoc; colors: SceneColors; dimmed: boolean }) {
  const spaces = floor.spaces as Space[];
  const items = (floor.openings ?? []).flatMap((opening) => {
    if (opening.kind !== "door" || !doorIsOpen(opening, doc)) return [];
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
    const use = doc.door_states?.find(s => s.opening_id === opening.id)?.use;
    const entry = use?.includes("entry") ?? (roles.includes("main_entrance") || roles.includes("entrance"));
    const exit = use?.includes("exit") ?? roles.includes("exit");
    const label = opening.connects_to !== "outside" ? null : roles.includes("emergency_exit") ? "비상구"
      : entry && exit ? "출입구" : entry ? "입구" : exit ? "출구" : null;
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

function RoundItem({ design, radius, height, color, tint, ghost = false, onDown, model, top }: {
  design?: RoomDesign;
  radius: number; height: number; color: string; ghost?: boolean; onDown?: (event: ThreeEvent<PointerEvent>) => void;
  model: Pick<LayoutObject, "model_preset" | "model_asset_id" | "repeat_position" | "furniture_design"> & { id?: string };
  top: boolean;
  tint?: string | null;
}) {
  const catalog = usePropCatalog();
  const entry = matchCatalogProp(catalog, { objectId: model.id, sourceId: model.repeat_position?.source_id, preset: model.model_preset });
  const size: Point = [radius * 2, radius * 2];
  const geometry = useMemo(() => new THREE.CylinderGeometry(radius, radius, height, 32), [radius, height]);
  const material = useMemo(() => createWatercolorStandardMaterial({ color, opacity: ghost ? .5 : 1, transparent: ghost }), [color, ghost]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => material.dispose(), [material]);
  const fallback = <group position={[0, height / 2, 0]}>
    <mesh geometry={geometry} material={material} />
    <lineSegments raycast={() => null}><edgesGeometry args={[geometry, 30]} /><lineBasicMaterial color="#625a4e" /></lineSegments>
  </group>;
  let body = fallback;
  const styled=design || model.furniture_design;
  if (!top && model.model_asset_id)
    body = <CustomGlbProp assetId={model.model_asset_id} size={size} height={height} tint={tint} opacity={ghost ? .5 : 1} fallback={fallback} />;
  else if (!top && entry && !(styled && (isRoundTable(model.model_preset) || model.model_preset==="banquet_round")))
    body = <CatalogGlbProp entry={entry} size={size} height={height} tint={tint} opacity={ghost ? .5 : 1} fallback={fallback} />;
  else if (!top && (isRoundTable(model.model_preset) || (styled && model.model_preset==="banquet_round")))
    body = <Prop3DObject design={design} item={{ ...model, type: model.model_preset, color: tint, height_m: height, blocks_walking: true }}
      footprint={{ shape: "rect", center: [0, 0], size, rotation_deg: 0 }}
      ghost={ghost} selectedColor={color} invalidColor={color} />;
  return <group onPointerDown={onDown} onClick={onDown ? e => e.stopPropagation() : undefined}>{body}</group>;
}

function PolygonItem({ points, height, color }: { points: Point[]; height: number; color: string }) {
  const geometry = useMemo(() => polygonFurnitureGeometry(points, height), [points, height]);
  const material = useMemo(() => createWatercolorStandardMaterial({ color }), [color]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => material.dispose(), [material]);
  return <><mesh geometry={geometry} material={material}/>
    <lineSegments raycast={() => null}><edgesGeometry args={[geometry, 30]}/><lineBasicMaterial color="#625a4e"/></lineSegments></>;
}

function ObjectItem({
  design,
  item,
  footprint,
  playingScreenId,
  onStopScreen,
  selected,
  invalid,
  view,
  onDown,
  colors,
}: ScreenPlayback & {
  design?: RoomDesign;
  item: LayoutObject;
  footprint: RectFootprint;
  selected: boolean;
  invalid: boolean;
  view: ViewMode;
  onDown?: (event: ThreeEvent<PointerEvent>) => void;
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
        <mesh position={[0, item.height_m / 2, 0]} onPointerDown={onDown} onClick={onDown ? (event) => event.stopPropagation() : undefined}>
          <boxGeometry args={[w, item.height_m, d]} />
          <meshBasicMaterial color={face} toneMapped={false} />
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
        design={design}
        item={item}
        footprint={footprint}
        selected={selected}
        invalid={invalid}
        onDown={onDown}
        selectedColor={colors.selectedEdge}
        invalidColor={colors.invalid}
      />
      {playingScreenId === item.id && (
        <ScreenProjection item={item} footprint={footprint} focus onStopScreen={onStopScreen} />
      )}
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

function Camera({ view, bounds, height, zoom: command, fixed }: { view: ViewMode; bounds: Box; height: number; zoom: ZoomCommand | null; fixed:boolean }) {
  const size = useThree((state) => state.size);
  const camera = useThree((state) => state.camera);
  const invalidate = useThree((state) => state.invalidate);
  const controls = useThree((state) => state.controls) as unknown as { update: () => void; target: THREE.Vector3 } | null;
  const [x0, y0, x1, y1] = bounds;
  const cx = (x0 + x1) / 2;
  const cz = -(y0 + y1) / 2;
  const spanX = Math.max(.5, (x1 - x0) * 1.08);
  const spanY = Math.max(.5, (y1 - y0) * 1.08);
  // Fit the projected room, including its nearest corner, in the editor's actual canvas.
  const halfHeight = height / 2;
  const aspect = size.width / Math.max(size.height, 1);
  const halfFrustum = Math.tan(THREE.MathUtils.degToRad(42 / 2));
  const distance = .6 * spanY / 2 + .8 * halfHeight
    + Math.max(spanX / (2 * Math.max(aspect, .1)), .8 * spanY / 2 + .6 * halfHeight) / halfFrustum;
  const zoom = useMemo(() => Math.min(size.width / spanX, size.height / spanY), [size.width, size.height, spanX, spanY]);

  // 정적 공간 메시(STATIC_LAYER=1)와 인터랙티브 가구(레이어 0)를 모두 렌더링하도록 카메라 레이어를 엽니다.
  useEffect(() => {
    camera.layers.enable(0);
    camera.layers.enable(STATIC_LAYER);
    if (fixed) {
      camera.lookAt(cx, halfHeight, cz);
      invalidate();
    }
  }, [camera, view, fixed, cx, cz, halfHeight, distance, invalidate]);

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
        controls.target.set(cx, halfHeight, cz);
        camera.position.set(cx, halfHeight + .8 * distance, cz + .6 * distance);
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
      <PerspectiveCamera makeDefault fov={42} position={[cx, halfHeight + .8 * distance, cz + .6 * distance]} near={0.1} far={Math.max(800, distance * 4)} />
      {!fixed && <OrbitControls key="3d" makeDefault target={[cx, halfHeight, cz]} enableDamping dampingFactor={0.12} maxPolarAngle={Math.PI / 2.05} />}
    </>
  );
}

function Editing({
  fixed,
  archive,
  onInspect,
  floor,
  doc,
  shadows,
  cutFrontY,
  autoDecor,
  playingScreenId,
  onStopScreen,
  report,
  selectedId,
  selection = [],
  multi = false,
  locked = false,
  placing,
  placingRotation,
  drawingZone,
  showNarrow,
  magnetic,
  showGap,
  showLabels,
  view,
  colors,
  onSelect,
  onMove,
  onRotate,
  onResize,
  onPlace,
  onDrawZone,
}: ScreenPlayback & {
  fixed:boolean;
  archive:boolean;
  floor: Floor;
  doc: LayoutDoc;
  shadows:boolean;
  onInspect?:(id:string)=>void;
  cutFrontY?:number;
  autoDecor:boolean;
  report: LayoutReport;
  selectedId: string | null;
  selection?: string[];
  multi?: boolean;
  locked?: boolean;
  placing: CatalogItem | null;
  placingRotation: number;
  drawingZone: boolean;
  showNarrow: boolean;
  magnetic: boolean;
  showGap: boolean;
  showLabels: boolean;
  view: ViewMode;
  colors: SceneColors;
  onSelect: (id: string | null, toggle?: boolean) => void;
  onMove: (id: string, center: Point) => void | Promise<boolean>;
  onRotate?: (id: string, angle: number) => Promise<boolean>;
  onResize?: (id: string, center: Point, size: Point) => void;
  onPlace: (center: Point) => void;
  onDrawZone: (rect: ZoneRect) => void;
}) {
  const controls = useThree((state) => state.controls) as unknown as { enabled: boolean } | null;
  const designs = useMemo(()=>itemDesigns(floor,doc),[floor,doc]);
  const drag = useRef<{ id: string; dx: number; dy: number; x: number; y: number; pointer: number; removeOnTap: boolean } | null>(null);
  const selected = useMemo(() => new Set(selection.length ? selection : selectedId ? [selectedId] : []), [selection, selectedId]);
  const sketch = useRef<{ from: Point; to: Point } | null>(null);
  const [sketchRect, setSketchRect] = useState<ZoneRect | null>(null);
  const resize = useRef<{ id: string; anchor: Point; rotation: number } | null>(null);
  const latestOverride = useRef<Override | null>(null);
  const [override, setOverride] = useState<Override | null>(null);
  const camera = useThree(state => state.camera);
  const [hover, setHover] = useState<Point | null>(null);
  const [bypass, setBypass] = useState(false);
  const shapes = useMemo(() => doc.objects.map(guideFootprint), [doc.objects]);
  const lastDrag = useRef<Point | null>(null);

  useEffect(() => {
    if (!drag.current && !resize.current) setOverride(null);
  }, [doc]);

  // Red drag/validation outlines and their tint are editor aids, not finishes.
  const errors = useMemo(() => new Set(archive ? [] : report.issues.filter((i) => i.severity === "error" && i.ref).map((i) => i.ref as string)), [report,archive]);
  // Keep the front wall's fittings mounted but invisible in the cutaway
  // photograph. Only the archived, full-height walkthrough needs them.
  const objects = (doc.objects ?? []).filter((o) => o.footprint.shape !== "polygon" && (archive || !isFrontWallDecor(o,cutFrontY)));
  const archiveProps = (item:LayoutObject) => archive
    ? {userData:{dlIssueItem:item.id},visible:!isFrontWallDecor(item,cutFrontY)} : {};

  const anchor = override && objects.find(o => o.id === override.id)?.footprint;
  const shift: Point | null = override && !override.size && anchor && anchor.shape !== "polygon" && selected.has(override.id)
    ? [override.center[0] - anchor.center[0], override.center[1] - anchor.center[1]] : null;
  const moves = (id: string) => override?.id === id || (!!shift && selected.has(id));

  const rectOf = (item: LayoutObject): RectFootprint => {
    const fp = item.footprint;
    const footprint = modelBounds(fp as Exclude<typeof fp, { shape: "polygon" }>);
    if (override?.id === item.id && override.angle !== undefined) {
      return { ...footprint, center: override.center, rotation_deg: override.angle };
    }
    if (shift && selected.has(item.id)) return { ...footprint, center: translated(footprint.center, shift) };
    return override?.id === item.id ? { ...footprint, center: override.center, size: override.size ?? footprint.size } : footprint;
  };

  const baseOf = (item: LayoutObject, footprint: RectFootprint) => {
    const support = moves(item.id) && floor.floor_zones?.find(zone => zone.id === item.support_zone_id);
    if (support) {
      const height = footprintLevel(support, footprint, item.footprint.shape === "circle");
      if (Number.isFinite(height)) return height + (item.mount_offset_m ?? 0);
    }
    return report.object_bases_m?.[item.id] ?? 0;
  };
  const picked = (event: ThreeEvent<MouseEvent>) => pickFloorSurface(floor.floor_zones, event.ray);
  const snapped = (point: { x: number; y: number }): Point => [Number(snap(point.x).toFixed(3)), Number(snap(point.y).toFixed(3))];

  // Orthographic zoom is CSS pixels per metre; the attraction must not grow as the user zooms in.
  const tolerance = (alt: boolean) => magnetic && !alt && view === "top" && camera instanceof THREE.OrthographicCamera
    ? Math.min(.12, 6 / camera.zoom) : 0;
  const placeAt = (p: Point, alt: boolean) => {
    const grid = snapped({ x: p[0], y: p[1] });
    if (!placing || !tolerance(alt)) return { delta: grid, guides: [] };
    const shape: GuideShape = placing.shape === "circle"
      ? { id: "", points: [[0, 0]], radius: placing.size[0] / 2 }
      : rectShape("", [0, 0], placing.size[0], placing.size[1], placingRotation);
    return alignFurniture([shape], shapes, p, grid, tolerance(alt));
  };
  useEffect(() => { setHover(null); }, [placing?.id]);
  const placement = placing && hover ? placeAt(hover, bypass) : null;
  const activeGuides = placement?.guides ?? (drag.current ? override?.guides : undefined) ?? [];
  const ghost = placement?.delta ?? null;
  const previewMove = (raw: Point, alt: boolean) => {
    const current = drag.current;
    if (!current) return;
    const { id } = current;
    const fp = objects.find(o => o.id === id)?.footprint;
    if (!fp || fp.shape === "polygon") return;
    const origin = fp.center;
    lastDrag.current = raw;
    const delta: Point = [raw[0] - origin[0], raw[1] - origin[1]];
    const grid = snapped({ x: raw[0], y: raw[1] });
    const gridDelta: Point = [0, 0];
    for (const axis of [0, 1] as const) {
      gridDelta[axis] = Math.abs(delta[axis]) < 1e-7 ? 0 : grid[axis] - origin[axis];
    }
    const moving = shapes.filter(s => selected.has(id) ? selected.has(s.id) : s.id === id);
    const result = alignFurniture(moving, shapes, delta, gridDelta, tolerance(alt));
    const next = { id, center: translated(origin, result.delta), guides: result.guides };
    latestOverride.current = next;
    setOverride(next);
  };

  const finish = (event: PointerEvent) => {
    if (drag.current && event.pointerId !== drag.current.pointer) return;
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
      if (latest?.size) onResize?.(id, latest.center, latest.size);
      return;
    }
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    lastDrag.current = null;
    if (controls) controls.enabled = true;
    const target = latestOverride.current;
    latestOverride.current = null;
    if (target) {
      void Promise.resolve(onMove(current.id, target.center)).then(ok => {
        if (ok === false) setOverride(value => value === target ? null : value);
      });
    } else if (current.removeOnTap) onSelect(current.id, true);
  };

  useEffect(() => {
    if (fixed) return;
    function cancel() {
      setBypass(false);
      lastDrag.current = null;
      if (!drag.current && !resize.current && !sketch.current) return;
      drag.current = resize.current = sketch.current = latestOverride.current = null;
      setSketchRect(null);
      setOverride(null);
      if (controls) controls.enabled = true;
      document.body.style.cursor = "";
    }
    function alt(event: KeyboardEvent) {
      if (event.key !== "Alt") return;
      const held = event.type === "keydown";
      setBypass(held);
      if (lastDrag.current && drag.current) previewMove(lastDrag.current, held);
    }
    function interrupt(event: KeyboardEvent) {
      if (!drag.current && !resize.current && !sketch.current) return;
      if (event.key === "Escape") cancel();
      if (["Escape", "Delete", "Backspace"].includes(event.key) || event.key.startsWith("Arrow") ||
        ["KeyR", "KeyD", "KeyZ", "KeyY"].includes(event.code)) event.preventDefault();
    }
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", interrupt, true);
    window.addEventListener("keydown", alt);
    window.addEventListener("keyup", alt);
    return () => {
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", interrupt, true);
      window.removeEventListener("keydown", alt);
      window.removeEventListener("keyup", alt);
    };
  });

  const down = (item: LayoutObject) => (event: ThreeEvent<PointerEvent>) => {
    if (placing || drawingZone || event.button !== 0) return;
    event.stopPropagation();
    if(onInspect){onInspect(item.id);return;}
    if (locked || drag.current || resize.current || !event.nativeEvent.isPrimary) return;
    const toggle = multi || event.nativeEvent.shiftKey;
    const wasSelected = selected.has(item.id);
    if (!wasSelected) onSelect(item.id, toggle);
    const point = picked(event);
    if (!point) return;
    const [cx, cy] = (item.footprint as RectFootprint).center as Point;
    drag.current = { id: item.id, dx: cx - point.x, dy: cy - point.y,
      x: event.nativeEvent.clientX, y: event.nativeEvent.clientY, pointer: event.nativeEvent.pointerId,
      removeOnTap: toggle && wasSelected };
    if (controls) controls.enabled = false;
  };

  const startResize = (item: LayoutObject, corner: Point) => (event: ThreeEvent<PointerEvent>) => {
    if (event.button !== 0 || locked) return;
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
      const p = picked(event);
      if (!p) return;
      const [lx, ly] = rotate([p.x - anchor[0], p.y - anchor[1]], -rotation);
      const size: Point = [Math.max(MIN_SIZE_M, snap(Math.abs(lx))), Math.max(MIN_SIZE_M, snap(Math.abs(ly)))];
      const [hx, hy] = rotate([(Math.sign(lx) || 1) * (size[0] / 2), (Math.sign(ly) || 1) * (size[1] / 2)], rotation);
      const next: Override = { id, center: [Number((anchor[0] + hx).toFixed(3)), Number((anchor[1] + hy).toFixed(3))], size: [Number(size[0].toFixed(2)), Number(size[1].toFixed(2))] };
      latestOverride.current = next;
      setOverride(next);
    } else if (drag.current) {
      const { dx, dy, x, y, pointer } = drag.current;
      const mouse = event.nativeEvent;
      if (pointer !== mouse.pointerId || (!latestOverride.current && Math.hypot(x - mouse.clientX, y - mouse.clientY) < 4)) return;
      const point = picked(event);
      if (!point) return;
      previewMove([point.x + dx, point.y + dy], mouse.altKey);
    } else if (placing) {
      const point = picked(event);
      setHover(point ? [point.x, point.y] : null);
      setBypass(event.nativeEvent.altKey);
    }
  };

  const click = (event: ThreeEvent<MouseEvent>) => {
    if (event.delta > 4 || drawingZone) return;
    if (placing) {
      const point = picked(event);
      if (point) onPlace(placeAt([point.x, point.y], event.nativeEvent.altKey).delta);
    }
    else onSelect(null);
  };

  const ghostFootprint: RectFootprint | null =
    placing && ghost ? { shape: "rect", center: ghost, size: placing.size, rotation_deg: placingRotation } : null;
  const ghostBase = ghostFootprint && placing ? (placing.mount != null
    ? catalogMountOffset(placing, ghostFootprint.center, floor)
    : placementLevel(floor, ghostFootprint, placing.shape === "circle")) : 0;
  const layered = placing && (placing.mount != null || placing.modelPreset === "woven_rug");
  // Compare the displayed positions, including a live group translation or a new placement.
  const gap = useMemo(() => {
    if (!showGap || view !== "top" || drawingZone) return;
    const targets = (low: number, height: number, preset?: string | null) =>
      shapes.filter((_, index) => {
        const other = doc.objects[index];
        const base = report.object_bases_m?.[other.id] ?? 0;
        if ((preset === "woven_rug") !== (other.model_preset === "woven_rug") && low === base) return false;
        return base < low+height && low < base+other.height_m;
      });
    if (placing) {
      if (!ghost) return;
      const moving: GuideShape = placing.shape === "circle"
        ? { id: "", points: [ghost], radius: placing.size[0] / 2 }
        : rectShape("", ghost, placing.size[0], placing.size[1], placingRotation);
      return closestGap([moving], targets(ghostBase, placing.height, placing.modelPreset));
    }
    if (!selected.size) return;
    const moving = doc.objects.filter(o => selected.has(o.id)).map(item => {
      if (item.footprint.shape === "polygon") return guideFootprint(item);
      const fp = rectOf(item);
      return item.footprint.shape === "circle"
        ? { id: item.id, points: [fp.center], radius: item.footprint.radius_m }
        : rectShape(item.id, fp.center, fp.size[0], fp.size[1], fp.rotation_deg ?? 0);
    });
    const item = moving.length === 1 && doc.objects.find(o => o.id === moving[0].id);
    return closestGap(moving, item ? targets(report.object_bases_m?.[item.id] ?? 0, item.height_m, item.model_preset) : shapes);
  }, [showGap, view, drawingZone, placing, ghost, ghostBase, placingRotation, shapes, selected, doc, report, override]);
  const blockers = override || ghostFootprint
    ? objects.filter(o => !moves(o.id) && o.blocks_walking !== false)
      .map(o => ({ box: boxOf(rectOf(o)), base: baseOf(o, rectOf(o)), height: o.height_m })) : [];
  const ghostBox = ghostFootprint ? boxOf(ghostFootprint) : null;
  const collides = (box: Box | null, base: number, height: number, preset?: string | null) =>
    box !== null && !(preset === "woven_rug" && height <= .025) && blockers.some(other =>
      other.base < base + height && base < other.base + other.height && overlaps(box, other.box));
  const invalidGhost = placing && collides(ghostBox, ghostBase, placing.height, placing.modelPreset);

  return (
    <>
      {!fixed && <mesh rotation={[-Math.PI / 2, 0, 0]} onPointerDown={startSketch} onPointerMove={move} onClick={click} onPointerLeave={() => setHover(null)}>
        <planeGeometry args={[600, 600]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
      </mesh>}
      {shadows && <GroundShadows floor={floor} doc={doc} hidden={!!override}/>}
      {gap && <GapMeasure gap={gap} target={doc.objects.find(item => item.id === gap.fixedId)?.label} />}
      {view === "top" && magnetic &&
        <AlignmentLines guides={activeGuides} />}
      {(doc.objects ?? []).map(item => item.footprint.shape === "polygon" && <group key={item.id} {...archiveProps(item)}
        position-y={report.object_bases_m?.[item.id] ?? 0} onClick={layered ? undefined : event => { event.stopPropagation(); onSelect(item.id); }}>
        <PolygonItem points={item.footprint.points as Point[]} height={item.height_m}
          color={errors.has(item.id) ? colors.invalid : item.id === selectedId ? colors.selectedFace : item.color ?? colors.face} />
      </group>)}
      {objects.map((item) => {
        const fp = rectOf(item);
        const [cx, cy] = fp.center as Point;
        const isSelected = selected.has(item.id);
        // A floor rug or a suspended fixture should not intercept the placement plane.
        const clickThrough = fixed || layered || (autoDecor && item.id.startsWith("style_") && !item.blocks_walking)
          || (placing && (item.model_preset === "woven_rug" || (item.mount_offset_m ?? 0) > 0));
        const invalid = moves(item.id) ? collides(boxOf(fp), baseOf(item, fp), item.height_m, item.model_preset) : errors.has(item.id);
        return (
          <group key={item.id} {...archiveProps(item)} position-y={baseOf(item, fp)}>
            {item.footprint.shape === "circle" ? (
              <group position={[cx, 0, -cy]}><RoundItem design={designs.get(item.id)} model={item} top={view === "top"} radius={item.footprint.radius_m} height={item.height_m} onDown={clickThrough ? undefined : down(item)}
                tint={invalid ? colors.invalid : item.color}
                color={invalid ? colors.invalid : isSelected ? colors.selectedFace : item.color || colors.face} />
                {isSelected && <Line points={Array.from({ length: 33 }, (_, i): [number, number, number] => [Math.cos(i * Math.PI / 16) * fp.size[0] / 2, item.height_m + .03, Math.sin(i * Math.PI / 16) * fp.size[0] / 2])} color={invalid ? colors.invalid : colors.selectedEdge} lineWidth={2.5} raycast={() => null} />}
              </group>
            ) : <ObjectItem
              design={designs.get(item.id)}
              item={item}
              playingScreenId={playingScreenId}
              onStopScreen={onStopScreen}
              footprint={fp}
              selected={isSelected}
              invalid={invalid}
              view={view}
              onDown={clickThrough ? undefined : down(item)}
              colors={colors}
            />}
            {view === "perspective" && isSelected && selected.size === 1 && !placing && !drawingZone && !locked && onRotate ? (
              <SpatialHandles center={fp.center} angle={fp.rotation_deg ?? 0} base={baseOf(item, fp)}
                height={item.height_m} canTurn={item.footprint.shape === "rect"}
                onPreview={pose => setOverride(pose ? { id: item.id, ...pose } : null)}
                onCommit={(pose, turn) => {
                  const next = { id: item.id, ...pose };
                  setOverride(next);
                  void Promise.resolve(turn ? onRotate(item.id, pose.angle) : onMove(item.id, pose.center))
                    .then(ok => { if (ok === false) setOverride(value => value === next ? null : value); });
                }} />
            ) : (showLabels || (isSelected && selected.size === 1)) && !(activeGuides.length && (isSelected || activeGuides.some(g => g.targetId === item.id))) && (
              <Label text={item.label} position={[cx, Math.max(item.height_m, 0.3) + 0.42, -cy]} size={0.44} />
            )}
          </group>
        );
      })}
      {(() => {
        const item = objects.find((o) => o.id === selectedId);
        if (!onResize || !item || item.footprint.shape !== "rect" || placing || drawingZone || selected.size > 1 || multi) return null;
        const footprint = rectOf(item);
        const [cx, cy] = footprint.center as Point;
        const [w, d] = footprint.size as Point;
        const rotation = footprint.rotation_deg ?? 0;
        // Leave the centre available for moving small seats and props.
        const shortEdge = Math.min(w, d);
        const handleSize = Math.min(HANDLE_M, shortEdge * .3);
        const hitSize = Math.min(HANDLE_HIT_M, shortEdge * .55);
        const corners: Point[] = [
          [1, 1],
          [-1, 1],
          [-1, -1],
          [1, -1],
        ];
        const [, y0] = boxOf(footprint);
        const base = baseOf(item, footprint);
        const handleY = base + (view === "top" ? item.height_m + 0.03 : 0.06);
        return (
          <>
            <group position={[cx, 0, -cy]} rotation={[0, (rotation * Math.PI) / 180, 0]}>
              {corners.map(([sx, sy]) => (
                <group key={`${sx}${sy}`} position={[(sx * w) / 2, handleY, (-sy * d) / 2]}>
                  <mesh raycast={() => null}>
                    <boxGeometry args={[handleSize, 0.07, handleSize]} />
                    <meshBasicMaterial color={colors.selectedEdge} />
                  </mesh>
                  <mesh
                    position={[0, 0.04, 0]}
                    onPointerDown={startResize(item, [sx, sy])}
                    onPointerOver={() => (document.body.style.cursor = sx * sy > 0 ? "nesw-resize" : "nwse-resize")}
                    onPointerOut={() => !resize.current && (document.body.style.cursor = "")}
                    onClick={(event) => event.stopPropagation()}
                  >
                    <boxGeometry args={[hitSize, 0.04, hitSize]} />
                    <meshBasicMaterial transparent opacity={0} depthWrite={false} />
                  </mesh>
                </group>
              ))}
            </group>
            <Label text={`${w.toFixed(1)} × ${d.toFixed(1)}m`} position={[cx, base + 0.38, -(y0 - 0.52)]} size={0.4} tone="brand" />
          </>
        );
      })()}
      {ghostFootprint && placing && (
        <group
          position={[ghostFootprint.center[0], ghostBase, -ghostFootprint.center[1]]}
          rotation={[0, (placingRotation * Math.PI) / 180, 0]}
          raycast={() => null}
        >
          {placing.shape === "circle" ? <RoundItem model={{ model_preset: placing.modelPreset, model_asset_id: placing.modelAssetId }}
            tint={invalidGhost ? colors.invalid : placing.color}
            top={view === "top"} radius={placing.size[0] / 2} height={placing.height}
            color={invalidGhost ? colors.invalid : placing.color} ghost /> : <Prop3DObject
            item={{
              type: placing.type,
              height_m: placing.height,
              blocks_walking: placing.blocks,
              model_preset: placing.modelAssetId ? null : placing.modelPreset,
              color: placing.modelAssetId ? null : placing.color,
              model_asset_id: placing.modelAssetId ?? null,
            }}
            footprint={ghostFootprint}
            invalid={!!invalidGhost}
            ghost
            selectedColor={colors.selectedEdge}
            invalidColor={colors.invalid}
          />}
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

function StructureCut({ floor, doc }: { floor: Floor; doc: LayoutDoc }) {
  const geometry = useMemo(() => unseenGeometry(planCutRings(floor,doc)), [floor,doc]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  if (!geometry.attributes.position.count) return null;
  return <mesh geometry={geometry} position={[0,.045,0]} rotation={[-Math.PI/2,0,0]} raycast={() => null}>
    <meshBasicMaterial color="#57616a" toneMapped={false} />
  </mesh>;
}

function UnseenFloor({ polygons, span }: { polygons: Point[][]; span: number }) {
  const geometry = useMemo(() => unseenGeometry(polygons), [polygons]);
  const map = useMemo(() => unseenHatch(span), [span]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => map.dispose(), [map]);
  return <mesh geometry={geometry} position={[0,.011,0]} rotation={[-Math.PI/2,0,0]} raycast={() => null}>
    <meshBasicMaterial map={map} transparent depthWrite={false} toneMapped={false} />
  </mesh>;
}

export default function LayoutScene({
  still,
  onInspect,
  floor,
  connectedLevel,
  playingScreenId,
  onStopScreen,
  glbUrl,
  bundle = null,
  doc,
  report,
  selectedId,
  selection = [],
  multi = false,
  locked = false,
  selectedZoneId,
  placing,
  placingRotation = 0,
  drawingZone,
  view,
  showZones = true,
  showNarrow = true,
  magnetic = false,
  showGap = false,
  showLabels = true,
  showCeiling = false,
  showRoomProps = false,
  autoDecor = false,
  placeStructure = false,
  unseen,
  checkedRoute,
  zoom = null,
  onSelect,
  onMove,
  onRotate,
  onResize,
  onPlace,
  onDrawZone,
}: ScreenPlayback & {
  /** A still reuses the editor framing but renders on demand, with no orbit or editing controls. */
  still?: {capture?:ReactNode;archive?:boolean};
  floor: Floor;
  glbUrl: string | null;
  connectedLevel?: ConnectedLevel;
  onInspect?:(id:string)=>void;
  bundle?: ResolvedVenueBundle | null;
  doc: LayoutDoc;
  report: LayoutReport;
  selectedId: string | null;
  selection?: string[];
  multi?: boolean;
  locked?: boolean;
  selectedZoneId: string | null;
  placing: CatalogItem | null;
  placingRotation?: number;
  drawingZone: boolean;
  view: ViewMode;
  showZones?: boolean;
  showNarrow?: boolean;
  magnetic?: boolean;
  showGap?: boolean;
  showLabels?: boolean;
  showCeiling?: boolean;
  showRoomProps?: boolean;
  autoDecor?: boolean;
  placeStructure?: boolean;
  unseen?: Point[][];
  checkedRoute?: EventAssessment["route"];
  zoom?: ZoomCommand | null;
  onSelect: (id: string | null, toggle?: boolean) => void;
  onMove: (id: string, center: Point) => void | Promise<boolean>;
  onRotate?: (id: string, angle: number) => Promise<boolean>;
  onResize?: (id: string, center: Point, size: Point) => void;
  onPlace: (center: Point) => void;
  onDrawZone: (rect: ZoneRect) => void;
}) {
  const bounds = useMemo((): Box => {
    const points = (floor.spaces as Space[]).flatMap((s) => s.boundary as Point[]);
    if (!points.length) return [-5, -5, 5, 5];
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }, [floor]);

  const colors = useMemo(sceneColors, []);

  const isRender = view === "render";
  const fixed = isRender && !!still;
  const useBaked = isRender && Boolean(bundle);
  const cutFrontY = isRender && !useBaked && glbUrl && !showCeiling ? bounds[1] : undefined;
  const hasPhotoOpenings = floor.openings?.some(o => o.photo_candidate || (o.kind==="window" && o.source==="drawing"));
  const structured = placeStructure && (floor.spaces.length>1 || floor.columns?.length>0 ||
    floor.fixed_objects?.some(o=>o.kind==="partition") || floor.spaces.some(room=>room.boundary.length>4));
  const showWalls = structured || hasPhotoOpenings || doc.objects.some(o =>
    ["framed_art", "wall_sconce", "linen_curtain"].includes(o.model_preset ?? ""));
  const bakedTuning = useMemo(() => defaultTuning(bundle?.manifest.three.toneMappingExposure ?? 1.0), [bundle]);
  const center: [number, number] = [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2];
  const span = Math.max(bounds[2] - bounds[0], bounds[3] - bounds[1]) + 4;
  const appearance = isRender ? doc.appearance : undefined;
  const light = roomLighting(appearance);
  const bg = useBaked ? "#0F172A" : isRender ? "#ffffff" : colors.background;

  return (
    <Canvas style={roomDisplay(appearance)} shadows={isRender && !useBaked ? "percentage" : false}
      frameloop={fixed ? "demand" : "always"} onCreated={({ gl }) => (gl.localClippingEnabled = true)}
      dpr={[1, fixed && !still?.capture ? 1.5 : 2]}>
      <color attach="background" args={[bg]} />
      <RendererSync view={view} still={still} exposure={(useBaked ? bakedTuning.exposure : 1.05) * (appearance?.exposure ?? 1)} />

      {/* 조명 구성: 고화질 베이크 번들 / 일반 스튜디오 3D 렌더 / 2D·3D 도면 */}
      {useBaked && bundle ? (
        <>
          <PubEnvironment emitters={bundle.config?.env_emitters ?? []} center={center} gain={bakedTuning.emitterGain} />
          <PropLights lights={bundle.config?.prop_lights ?? []} gain={bakedTuning.propLights} fill={Math.max(bakedTuning.propFill, 0.5)} />
          <directionalLight position={[center[0] + 8, 18, -center[1] + 10]} intensity={.45 * (light?.energy ?? 1)} color={light?.key ?? "#fff2de"} />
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
          <RoomLighting floor={floor} doc={doc}/>
        </>
      ) : (
        <>
          <ambientLight intensity={1.25} />
          <directionalLight position={[12, 30, 18]} intensity={1.45} />
        </>
      )}

      <Camera view={view} bounds={bounds} height={Math.max(2, ...floor.spaces.map(s => s.ceiling_m))} zoom={zoom} fixed={fixed} />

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
          />
        </Suspense>
      ) : isRender && glbUrl ? (
        <Suspense fallback={null}>
          <WhiteboxModel floor={floor} doc={doc} url={glbUrl} appearance={appearance} dollhouse={!showCeiling}
            wallCutHeight={showCeiling ? undefined : .55} cutFrontY={bounds[1]} />
          <RoomTrim floor={floor} doc={doc} cutFrontY={cutFrontY}/>
          {still?.capture}
        </Suspense>
      ) : glbUrl ? (
        <Suspense fallback={null}>
          <CutawayVenueModel url={glbUrl} cutFrontY={showWalls && view === "perspective" ? bounds[1] : undefined} />
        </Suspense>
      ) : null}

      {/* 평면/3D 도면에서는 흰 바닥 슬래브를 깔고, 3D 렌더에서는 실제 공간 바닥 재질이 보이도록 생략합니다 */}
      {!isRender && !(glbUrl && floor.floor_zones?.some(z => z.level_m < 0 || z.slope || z.survey)) &&
        (floor.spaces as Space[]).map((space) => (
          <Slab key={space.id} polygon={{ exterior: space.boundary as [number, number][] }} color={colors.floor} lift={0.004} flat={view==="top"} />
        ))}

      {connectedLevel && <ConnectionLayer {...connectedLevel} render={isRender}/>}
      {structured && view==="top" && <StructureCut floor={floor} doc={doc} />}
      {view==="top" && checkedRoute?.path && checkedRoute.path.length>1 && <>
        <Line points={checkedRoute.path.map(([x,y]):[number,number,number]=>[x,.12,-y])}
          color={colors.selectedEdge} lineWidth={2.5} dashed dashSize={.24} gapSize={.1}
          depthTest={false} depthWrite={false} transparent renderOrder={1000} toneMapped={false} raycast={()=>null}/>
        {checkedRoute.bottleneck && <Html center position={[checkedRoute.bottleneck[0],.12,-checkedRoute.bottleneck[1]]}
          zIndexRange={[2,1]} wrapperClass="sa-bottleneck">
          <span title={checkedRoute.label}>최소 {checkedRoute.width_m}m</span>
        </Html>}
      </>}
      {!!unseen?.length && <UnseenFloor polygons={unseen} span={Math.max(bounds[2]-bounds[0], bounds[3]-bounds[1])} />}
      <Doors floor={floor} doc={doc} colors={colors} dimmed={isRender} />
      <ClosedDoors panels={report.closed_doors} />
      {hasPhotoOpenings && !useBaked && <PhotoWindows floor={floor} top={view === "top"}
        cutFrontY={cutFrontY} />}
      {isRender && <DecorLights floor={floor} doc={doc} bases={report.object_bases_m} cutFrontY={cutFrontY} />}
      {showZones && <ZoneLayer zones={(doc.zones ?? []) as Zone[]} selectedZoneId={selectedZoneId} colors={colors} />}
      <Editing
        fixed={fixed}
        archive={fixed && !!still?.archive}
        onInspect={onInspect}
        floor={floor}
        cutFrontY={cutFrontY}
        autoDecor={autoDecor}
        shadows={isRender && !useBaked}
        playingScreenId={playingScreenId}
        onStopScreen={onStopScreen}
        doc={doc}
        report={report}
        selectedId={selectedId}
        multi={multi}
        locked={locked}
        selection={selection}
        placing={placing}
        placingRotation={placingRotation}
        drawingZone={drawingZone}
        showNarrow={showNarrow}
        magnetic={magnetic}
        showGap={showGap}
        showLabels={showLabels}
        view={view}
        colors={colors}
        onSelect={onSelect}
        onMove={onMove}
        onRotate={onRotate}
        onResize={onResize}
        onPlace={onPlace}
        onDrawZone={onDrawZone}
      />
    </Canvas>
  );
}
