"use client";

/**
 * 실내 둘러보기 진입점: 1인칭(1) · 3인칭(2) · 전체 보기(3, T로 45° 궤도/2D 탑뷰).
 *
 * - source.manifest가 있으면 고화질(라이트맵) 프로필, 없거나 UV1이 없으면 화이트박스 프로필입니다.
 * - source.layout이 있으면("현재 배치 그대로") 번들의 기본 가구(room_props.glb)는 숨긴 채 시작하고 HUD 토글로만 켭니다.
 * - useLoader GLTF 캐시는 isolate()로 복제해서만 씁니다(LayoutScene·GlbPreview와 서로 영향 없음).
 * - 디버그 패널·통계·window.__walkthrough는 개발 모드에서만 나옵니다.
 *
 * next/dynamic(ssr: false)으로 불러 쓰세요. 기본 내보내기입니다.
 */

import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { Floor, TourStop } from "@/lib/api";
import { roomDisplay, roomLighting } from "@/lib/roomLighting";
import { GroundShadows, RoomLighting } from "../three/RoomLighting";
import { RoomTrim } from "../three/RoomTrim";
import { useConfirm } from "@/components/feedback/Confirm";
import { TourEditor, TourRoute } from "./TourRoute";
import { buildingNavigation, createWorld, previewStart, screenViewpoint } from "./collision";
import { Dollhouse } from "./Dollhouse";
import { isControlTarget } from "./input";
import { EMPTY_STATUS, Player, type PlayerApi, type PlayerStatus } from "./Player";
import { centerOf, LayoutObjects } from "./LayoutObjects";
import { screenPanel } from "@/components/three/PropModels";
import { ClosedDoors } from "@/components/three/ClosedDoors";
import { PhotoWindows } from "@/components/three/PhotoWindows";
import { humanKinds, type HumanKind } from "../three/humanProfiles";
import { TouchMovement, type TravelDirection } from "./TouchMovement";
import { escapeMayClose, releaseLook } from "./pointerLock";
import { PropContactShadows, PropEmitterGlows, PropLights, PubEnvironment } from "./profiles/BakedLighting";
import { toneMappingFor, type AgxLook } from "./profiles/toneMapping";
import { WHITEBOX_LIGHTS } from "./profiles/whitebox";
import { Daylight } from "./profiles/Daylight";
import { defaultTuning, loadTuning, saveTuning, type Tuning } from "./tuning";
import { boundsCenter, EYE_HEIGHT_M, STATIC_LAYER, type DollView, type Mode, type WalkSource } from "./types";
import { Rehearsal } from "./Rehearsal";
import { BakedModels, WhiteboxModel, type SceneParts } from "./VenueModels";
import { WalkHud, type GpuInfo } from "./WalkHud";
import { sightStatus, type SightView } from "@/components/venue/SightlineReport";
import "./walkthrough.css";

const DEV = process.env.NODE_ENV !== "production";
const NO_COLLIDERS: THREE.Mesh[] = [];
const PERSON_KEY = "edt:walkthrough:person:v1";

function preferredPerson(): HumanKind {
  try {
    const saved = window.localStorage.getItem(PERSON_KEY);
    return humanKinds.find(kind => kind === saved) ?? "man";
  } catch { return "man"; }
}

export interface WalkthroughViewProps {
  layoutFloor?: Floor;
  rehearsalKey?: string;
  sight?: SightView;
  onFloorChange?: (id: string) => void;
  visitor?: boolean;
  onSaveTour?: (stops: TourStop[]) => Promise<boolean>;
  source: WalkSource;
  initialMode?: Mode;
  /** 주면 HUD에 닫기 버튼이 생기고, 포인터 락이 아닐 때 ESC로도 닫힙니다(락을 푼 ESC로는 닫히지 않음) */
  onClose?: () => void;
  /** 닫기 버튼 문구. 기본 "닫기" */
  closeLabel?: string;
}

/** 실제로 쓰고 있는 GPU 이름(노트북에서 브라우저가 내장 그래픽으로 도는지 확인용) */
function readGpu(gl: THREE.WebGLRenderer): GpuInfo {
  const ctx = gl.getContext();
  const ext = ctx.getExtension("WEBGL_debug_renderer_info");
  const raw = String(ext ? ctx.getParameter(ext.UNMASKED_RENDERER_WEBGL) : ctx.getParameter(ctx.RENDERER));
  const angle = /^ANGLE \(([^,]+), (.+?)(?: \(0x[0-9a-f]+\))?(?: Direct3D| OpenGL| Vulkan|, |\)$)/i.exec(raw);
  const name = angle ? angle[2].trim() : raw;
  const integrated = /intel|iris|uhd|radeon\(tm\) graphics|amd radeon graphics|microsoft basic|swiftshader|llvmpipe/i.test(raw) && !/nvidia|geforce|rtx|arc a\d/i.test(raw);
  return { raw, name, integrated };
}

/** 고화질 프로필: AgX(+Blender Medium High Contrast)와 노출. R3F 기본값(ACES)을 매 프레임 덮어씁니다 */
function BakedRenderer({ exposure, look }: { exposure: number; look: AgxLook }) {
  const gl = useThree((s) => s.gl);
  const mapping = useMemo(() => toneMappingFor(look), [look]);
  useFrame(() => {
    if (gl.toneMapping !== mapping) gl.toneMapping = mapping;
    gl.toneMappingExposure = exposure;
  });
  return null;
}

/** 개발 모드에서만: 브라우저 콘솔·자동 점검용으로 장면 상태를 window.__walkthrough에 노출합니다 */
function DebugBridge({ extra }: { extra: Record<string, unknown> }) {
  const get = useThree((s) => s.get);
  useEffect(() => {
    if (!DEV) return;
    const w = window as unknown as { __walkthrough?: unknown };
    w.__walkthrough = { get, THREE, ...extra };
    return () => {
      delete w.__walkthrough;
    };
  }, [get, extra]);
  return null;
}

function SightCamera({ view, elevation }: {view: SightView; elevation: number}) {
  const camera = useThree(s => s.camera);
  const invalidate = useThree(s => s.invalidate);
  useLayoutEffect(() => {
    const {observer, target} = view.result;
    if (!observer || !target) return;
    camera.layers.enable(STATIC_LAYER);
    camera.position.set(observer[0], observer[2]+elevation, -observer[1]);
    camera.lookAt(target[0], target[2]+elevation, -target[1]);
    invalidate();
  }, [camera, invalidate, view, elevation]);
  return null;
}

export default function WalkthroughView({ source, layoutFloor, initialMode = "fp", visitor = false, onClose, onSaveTour, rehearsalKey, onFloorChange, sight, closeLabel = "닫기" }: WalkthroughViewProps) {
  const { walk, manifest, config, building } = source;
  const [floorId, setFloorId] = useState(source.initialFloor);
  const [passage, setPassage] = useState<string | null>(null);
  const navigation = useMemo(() => building && buildingNavigation(building), [building]);
  const floor = floorId ? navigation?.get(floorId)?.floor : undefined;
  const flight = passage ? building?.flights.find(f => f.link.id === passage) : undefined;
  const layout = floor?.layout ?? source.layout;
  const [playingScreenId, setPlayingScreenId] = useState<string | null>(null);
  useEffect(() => { setPlayingScreenId(null); }, [floorId, layout, sight]);
  const appearance = layout?.appearance;
  const light = roomLighting(appearance);
  const [draft, setDraft] = useState<TourStop[] | null>(null);
  const stops = draft ?? layout?.tour ?? [];
  const confirm = useConfirm();
  const leave = useCallback(async () => {
    if (draft && !(await confirm({ title: "편집한 투어 경로를 닫을까요?", body: "저장하려면 편집으로 돌아가 경로 저장을 누르세요.", confirmLabel: "저장하지 않고 닫기" })).confirmed) return;
    onClose?.();
  }, [confirm, draft, onClose]);
  const world = useMemo(() => createWorld(walk), [walk]);
  const bounds = useMemo(() => boundsCenter(walk), [walk]);
  const start = useMemo(() => {
    if (source.layout?.tour?.length) return source.layout.tour[0];
    if (!onSaveTour || building || manifest || walk.spawn?.via.length || walk.polygons.length !== 1 || !layout?.objects.length) return;
    const target = { x: 0, y: 0 };
    const centers = layout.objects.map(centerOf);
    for (const [x, y] of centers) {
      target.x += x / layout.objects.length;
      target.y += y / layout.objects.length;
    }
    return previewStart(world, bounds, target, centers);
  }, [layout, source.layout, onSaveTour, building, manifest, walk, world, bounds]);
  const defaults = useMemo(() => defaultTuning(manifest?.three.toneMappingExposure ?? 1), [manifest]);
  const studioDebug = DEV && !visitor;
  const [tuning, setTuning] = useState<Tuning>(() => (studioDebug ? loadTuning(defaults) : defaults));
  const [mode, setMode] = useState<Mode>(initialMode);
  const [person, setPerson] = useState<HumanKind>(preferredPerson);
  function choosePerson(kind: HumanKind) {
    setPerson(kind);
    setMode("tp");
    try { window.localStorage.setItem(PERSON_KEY, kind); }
    catch { /* Private browsing can still use the current selection. */ }
  }
  const [daylight, setDaylight] = useState(false);
  const [dollView, setDollView] = useState<DollView>("orbit");
  const [locked, setLocked] = useState(false);
  const [parts, setParts] = useState<SceneParts | null>(null);
  const [gpu, setGpu] = useState<GpuInfo | null>(null);
  // "현재 배치 그대로" 진입이면 번들 기본 가구가 사용자의 배치와 겹치지 않게 숨긴 채 시작합니다
  const [showProps, setShowProps] = useState(!layout);
  const [selectedId, setSelectedId] = useState("");
  const changeFloor = useCallback((id: string) => {
    setFloorId(id);
    setSelectedId("");
    onFloorChange?.(id);
  }, [onFloorChange]);
  const selected = layout?.objects?.find((item) => item.id === selectedId);
  const [layoutMeshes, setLayoutMeshes] = useState<THREE.Mesh[]>(NO_COLLIDERS);
  const floorListeners = useMemo(() => {
    const groups = new Map<string, THREE.Mesh[]>();
    return new Map(building?.floors.map(f => [f.id, (meshes: THREE.Mesh[]) => {
      groups.set(f.id, meshes);
      setLayoutMeshes([...groups.values()].flat());
    }]));
  }, [building]);
  const colliders = useMemo(() => [...(parts?.colliders ?? NO_COLLIDERS), ...layoutMeshes], [parts, layoutMeshes]);
  const player = useRef<PlayerApi>(null);
  const jumpToStop = useCallback((stop: TourStop) => {
    const arrived = player.current?.teleport({ x: stop.pos[0], y: stop.pos[1] },
      stop.heading_deg * Math.PI / 180, stop.pitch_deg * Math.PI / 180, "fp");
    if (arrived) setMode("fp");
    return Boolean(arrived);
  }, []);
  const touch = useMemo(() => new Map<number, TravelDirection>(), []);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const status = useRef<PlayerStatus>(EMPTY_STATUS);

  useEffect(() => {
    if (studioDebug) saveTuning(tuning);
  }, [tuning, studioDebug]);

  useEffect(() => {
    const change = () => setLocked(!!canvas.current && document.pointerLockElement === canvas.current);
    document.addEventListener("pointerlockchange", change);
    return () => {
      document.removeEventListener("pointerlockchange", change);
      releaseLook();
    };
  }, []);

  // 돌하우스(OrbitControls)로 갈 때는 포인터 락을 풉니다
  useEffect(() => {
    if (mode === "dollhouse") releaseLook();
  }, [mode]);

  const viewpoints = useMemo(() => config?.viewpoints ?? [], [config]);
  function playScreen(id: string | null) {
    setPlayingScreenId(id);
    const screen = layout?.objects.find(item => item.id === id);
    if (!screen || screen.footprint.shape !== "rect") return;
    const { center, size, rotation_deg } = screen.footprint;
    const angle = (rotation_deg ?? 0) * Math.PI / 180;
    const panel = screenPanel(size[0], size[1], screen.height_m);
    const elevation = (floor?.walk ?? walk).object_bases_m?.[screen.id] ?? 0;
    // 배치된 가구와 벽을 고려해 스크린 앞의 보행 가능한 시점을 찾는다.
    const aspect = (canvas.current?.clientWidth || 1) / (canvas.current?.clientHeight || 1);
    const ideal = Math.max(panel.width / aspect, panel.height, 1.2);
    const current = floorId ? navigation?.get(floorId)?.world ?? world : world;
    const view = screenViewpoint(current, center, angle, panel.width, size[1], ideal + panel.z);
    if (!view) return;
    const pitch = Math.atan2(elevation + panel.y - EYE_HEIGHT_M, view.distance - panel.z);
    if (player.current?.teleport(view.pos, view.heading, pitch, "fp")) setMode("fp");
  }

  const onViewpoint = useCallback(
    (index: number) => {
      const vp = viewpoints[index];
      if (!vp) return;
      const heading = Math.atan2(vp.target[1] - vp.pos[1], vp.target[0] - vp.pos[0]);
      const pitch = Math.atan2(vp.target[2] - EYE_HEIGHT_M, Math.hypot(vp.target[0] - vp.pos[0], vp.target[1] - vp.pos[1]));
      if (mode === "dollhouse") setMode("fp");
      player.current?.teleport({ x: vp.pos[0], y: vp.pos[1] }, heading, pitch);
    },
    [viewpoints, mode],
  );

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.code === "Escape" && canvas.current && document.pointerLockElement === canvas.current) {
        e.preventDefault();
        releaseLook();
        return;
      }
      if (isControlTarget(e.target, e.code) || e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
      if (sight && e.code !== "Escape") return;
      const digit = e.code.replace("Numpad", "Digit");
      if (digit === "Digit1") setMode("fp");
      else if (digit === "Digit2") setMode("tp");
      else if (digit === "Digit3") setMode("dollhouse");
      else if (e.code === "KeyT" && mode === "dollhouse") setDollView((v) => (v === "orbit" ? "top" : "orbit"));
      else if (e.code === "KeyR" && mode !== "dollhouse") player.current?.respawn();
      else if (e.code === "Escape" && onClose && escapeMayClose() && !document.querySelector('[aria-modal="true"], dialog[open]')) void leave();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [mode, onClose, leave, sight]);

  const baked = parts?.profile === "baked" ? parts.baked : null;
  const debugExtra = useMemo(() => ({ player, status, parts, setMode, setDollView, setTuning, setShowProps, tuning, world }), [parts, tuning, world]);
  const lightmapIntensity = manifest
    ? Object.entries(manifest.lightmaps)
        .map(([atlas, e]) => `${atlas} ${(e.three.lightMapIntensity * tuning.lightmapScale).toFixed(2)}`)
        .join(" · ")
    : "";

  return (
    <div className="wt-root">
      <Canvas
        style={roomDisplay(appearance)}
        shadows={daylight || (!manifest && layoutFloor && layout) ? "percentage" : false}
        frameloop={sight ? "demand" : "always"}
        dpr={[1, 1.5]}
        gl={{ antialias: false, powerPreference: "high-performance" }}
        camera={{ fov: 70, near: 0.05, far: 300, position: [bounds.center[0], EYE_HEIGHT_M, -bounds.center[1]] }}
        onCreated={({ gl }) => {
          canvas.current = gl.domElement;
          gl.outputColorSpace = THREE.SRGBColorSpace;
          gl.toneMapping = THREE.NeutralToneMapping;
          if (studioDebug) setGpu(readGpu(gl));
        }}
      >
        {DEV && <DebugBridge extra={debugExtra} />}
        {!daylight && baked && <BakedRenderer exposure={tuning.exposure * (appearance?.exposure ?? 1)} look={tuning.agxLook} />}
        {!daylight && parts?.profile === "whitebox" && (layoutFloor && layout ?
          <RoomLighting floor={layoutFloor} doc={layout} staticMeshes={layoutMeshes} walk/> :
          <>
            <color attach="background" args={[light?.sky ?? "#ffffff"]} />
            <ambientLight color={light?.fill ?? "#ffffff"} intensity={WHITEBOX_LIGHTS.ambient * (light?.energy ?? 1) * (appearance?.exposure ?? 1)} />
            <directionalLight color={light?.key ?? "#ffffff"} position={WHITEBOX_LIGHTS.directional.position}
              intensity={WHITEBOX_LIGHTS.directional.intensity * (light?.energy ?? 1) * (appearance?.exposure ?? 1)} />
          </>
        )}
        <Suspense fallback={null}>
          {manifest ? (
            <BakedModels urls={source.glb} assetBase={source.assetBase ?? ""} manifest={manifest} tuning={tuning} dollhouse={mode === "dollhouse"} showProps={showProps} onParts={setParts} />
          ) : (
            <WhiteboxModel floor={layoutFloor} doc={layout??undefined} url={source.glb.static} appearance={appearance} dollhouse={mode === "dollhouse"} onParts={setParts} daylight={daylight} />
          )}
          {daylight && parts && <Daylight doc={layout??undefined} floor={layoutFloor} appearance={appearance} bounds={bounds} parts={parts} furnishings={layoutMeshes} showProps={showProps} />}
          {!daylight && baked && (
            <>
              <PubEnvironment emitters={config?.env_emitters ?? []} center={bounds.center} gain={tuning.emitterGain} />
              <PropLights lights={config?.prop_lights ?? []} gain={tuning.propLights} fill={tuning.propFill} />
              {showProps && <PropEmitterGlows emitters={baked.emitters} colliders={baked.colliders} gain={tuning.propEmissive * tuning.emitterSpill} />}
              {showProps && baked.propsMerged && tuning.contactShadows && <PropContactShadows center={bounds.center} size={bounds.size} />}
            </>
          )}
          {building ? building.floors.map(f => <group key={f.id} position={[0, f.elevation_m, 0]}>
            <ClosedDoors panels={f.walk.closed_doors} />
            <LayoutObjects activeLights={f.id===floorId} playingScreenId={f.id === floorId ? playingScreenId : null} onStopScreen={() => setPlayingScreenId(null)} daylight={daylight} doc={f.layout} bases={f.walk.object_bases_m} onMeshes={floorListeners.get(f.id)!} pinnedCatalog={source.floorCatalogs?.get(f.id)}
              selected={f.id === floorId ? selected : undefined} />
          </group>) : <>
            <ClosedDoors panels={walk.closed_doors} />
            {!manifest && layoutFloor && <PhotoWindows floor={layoutFloor} top={mode === "dollhouse" && dollView === "top"} />}
            {!manifest && layoutFloor && layout && !(mode === "dollhouse" && dollView === "top") &&
              <><GroundShadows floor={layoutFloor} doc={layout}/><RoomTrim floor={layoutFloor} doc={layout}/></>}
            {layout && <LayoutObjects floor={layoutFloor} playingScreenId={playingScreenId} onStopScreen={() => setPlayingScreenId(null)} daylight={daylight} doc={layout} bases={walk.object_bases_m} onMeshes={setLayoutMeshes} pinnedCatalog={source.pinnedCatalog} selected={selected} />}
          </>}
          {sight ? <SightCamera view={sight} elevation={floor?.elevation_m ?? 0} /> : <Player ref={player} mode={mode} kind={person} world={world} walk={walk} start={start}
            navigation={navigation} initialFloor={source.initialFloor} onFloorChange={changeFloor} onPassageChange={setPassage}
            colliders={colliders} status={status} touch={touch} sensitivity={tuning.mouseSensitivity} />}
        </Suspense>
        {!sight && mode === "dollhouse" && <Dollhouse walk={walk} view={dollView} parts={parts} furnishings={layoutMeshes} />}
      </Canvas>
      {!sight && mode !== "dollhouse" && <TouchMovement active={touch} />}
      {sight ? <><i className="wt-sight-target" aria-hidden="true" /><section className="wt-sight-caption" aria-label="관람 시야">
        <div><strong>{sight.label}</strong><span>{sightStatus(sight.result)} · 목표까지 {sight.result.distance_m?.toFixed(2)} m</span></div>
        <button type="button" className="et-btn et-btn--secondary" onClick={onClose}>{closeLabel}</button></section></> : <><WalkHud
        visitor={visitor}
        title={source.title ?? "실내 둘러보기"}
        mode={mode}
        person={person}
        choosePerson={choosePerson}
        daylight={daylight}
        onToggleDaylight={() => setDaylight(value => !value)}
        setMode={setMode}
        dollView={dollView}
        setDollView={setDollView}
        locked={locked}
        playingScreenId={playingScreenId}
        playScreen={playScreen}
        objects={layout?.objects}
        selected={selected}
        selectObject={setSelectedId}
        viewpoints={viewpoints}
        onViewpoint={onViewpoint}
        onRespawn={() => player.current?.respawn()}
        onClose={onClose ? leave : undefined}
        closeLabel={closeLabel}
        props={layout && baked?.propsMerged ? { shown: showProps, toggle: setShowProps } : null}
        parts={parts}
        status={status}
        gpu={gpu}
        debug={studioDebug ? { tuning, setTuning, defaults, lightmapIntensity } : null}
        floorStatus={rehearsalKey && layout && onSaveTour && !building
          ? <Rehearsal key={rehearsalKey} storageId={rehearsalKey} objects={layout.objects}
              capture={() => player.current?.pose()} ready={mode === "fp" && Boolean(parts)} />
          : floor && <div className="wt-building-floor" role="status" aria-label="현재 보행 층" aria-live="polite">
          {flight ? <>
            <strong>{flight.link.kind === "stairs" ? `외부 계단 · ${flight.treads}단` : "외부 경사로"}</strong>
            <span>{navigation?.get(flight.link.from_floor)?.floor.name} ↔ {navigation?.get(flight.link.to_floor)?.floor.name}</span>
          </> : <>
            <strong>{floor.name}</strong><span>표고 {floor.elevation_m.toFixed(2)} m</span>
            {floor.layout_name && <small>{floor.layout_name} · r{floor.layout_revision}</small>}
          </>}
        </div>}
        tourEditor={onSaveTour && <TourEditor stops={stops} changed={draft !== null} ready={mode === "fp" && Boolean(parts)}
          capture={() => player.current?.pose()} update={setDraft} save={async () => {
            if (!draft) return;
            if (await onSaveTour(draft)) { setDraft(null); onClose?.(); }
          }} />}
      />
      {stops.length > 0 && <TourRoute key={floorId} stops={stops} visit={jumpToStop}
        startsAtFirst={initialMode === "fp" && floorId === source.initialFloor} ready={Boolean(parts)} />}</>}
    </div>
  );
}
