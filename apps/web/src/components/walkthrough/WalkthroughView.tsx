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
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { token } from "@/lib/tokens";
import { createWorld } from "./collision";
import { Dollhouse } from "./Dollhouse";
import { isTextTarget } from "./input";
import { EMPTY_STATUS, Player, type PlayerApi, type PlayerStatus } from "./Player";
import { LayoutObjects } from "./LayoutObjects";
import { escapeMayClose, releaseLook } from "./pointerLock";
import { PropContactShadows, PropEmitterGlows, PropLights, PubEnvironment } from "./profiles/BakedLighting";
import { toneMappingFor, type AgxLook } from "./profiles/toneMapping";
import { WHITEBOX_LIGHTS } from "./profiles/whitebox";
import { defaultTuning, loadTuning, saveTuning, type Tuning } from "./tuning";
import { boundsCenter, EYE_HEIGHT_M, type DollView, type Mode, type WalkSource } from "./types";
import { BakedModels, WhiteboxModel, type SceneParts } from "./VenueModels";
import { WalkHud, type GpuInfo } from "./WalkHud";
import "./walkthrough.css";

const DEV = process.env.NODE_ENV !== "production";
const NO_COLLIDERS: THREE.Mesh[] = [];

export interface WalkthroughViewProps {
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

export default function WalkthroughView({ source, initialMode = "fp", onClose, closeLabel = "닫기" }: WalkthroughViewProps) {
  const { walk, manifest, config, layout } = source;
  const world = useMemo(() => createWorld(walk), [walk]);
  const bounds = useMemo(() => boundsCenter(walk), [walk]);
  const defaults = useMemo(() => defaultTuning(manifest?.three.toneMappingExposure ?? 1), [manifest]);
  const [tuning, setTuning] = useState<Tuning>(() => (DEV ? loadTuning(defaults) : defaults));
  const [mode, setMode] = useState<Mode>(initialMode);
  const [dollView, setDollView] = useState<DollView>("orbit");
  const [locked, setLocked] = useState(false);
  const [parts, setParts] = useState<SceneParts | null>(null);
  const [gpu, setGpu] = useState<GpuInfo | null>(null);
  // "현재 배치 그대로" 진입이면 번들 기본 가구가 사용자의 배치와 겹치지 않게 숨긴 채 시작합니다
  const [showProps, setShowProps] = useState(!layout);
  const [layoutMeshes, setLayoutMeshes] = useState<THREE.Mesh[]>(NO_COLLIDERS);
  const colliders = useMemo(() => [...(parts?.colliders ?? NO_COLLIDERS), ...layoutMeshes], [parts, layoutMeshes]);
  const player = useRef<PlayerApi>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const status = useRef<PlayerStatus>(EMPTY_STATUS);

  useEffect(() => {
    if (DEV) saveTuning(tuning);
  }, [tuning]);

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
      if (isTextTarget(e.target) || e.repeat) return;
      const digit = e.code.replace("Numpad", "Digit");
      if (digit === "Digit1") setMode("fp");
      else if (digit === "Digit2") setMode("tp");
      else if (digit === "Digit3") setMode("dollhouse");
      else if (e.code === "KeyT" && mode === "dollhouse") setDollView((v) => (v === "orbit" ? "top" : "orbit"));
      else if (e.code === "KeyR" && mode !== "dollhouse") player.current?.respawn();
      else if (e.code === "Escape" && onClose && escapeMayClose()) onClose();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [mode, onClose]);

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
        dpr={[1, 1.5]}
        gl={{ antialias: true, powerPreference: "high-performance" }}
        camera={{ fov: 70, near: 0.05, far: 300, position: [bounds.center[0], EYE_HEIGHT_M, -bounds.center[1]] }}
        onCreated={({ gl }) => {
          canvas.current = gl.domElement;
          gl.outputColorSpace = THREE.SRGBColorSpace;
          setGpu(readGpu(gl));
        }}
      >
        {DEV && <DebugBridge extra={debugExtra} />}
        {baked && <BakedRenderer exposure={tuning.exposure} look={tuning.agxLook} />}
        {parts?.profile === "whitebox" && (
          <>
            <color attach="background" args={[token("canvas-bg") || "#f3f5f7"]} />
            <ambientLight intensity={WHITEBOX_LIGHTS.ambient} />
            <directionalLight position={WHITEBOX_LIGHTS.directional.position} intensity={WHITEBOX_LIGHTS.directional.intensity} />
          </>
        )}
        <Suspense fallback={null}>
          {manifest ? (
            <BakedModels urls={source.glb} assetBase={source.assetBase ?? ""} manifest={manifest} tuning={tuning} dollhouse={mode === "dollhouse"} showProps={showProps} onParts={setParts} />
          ) : (
            <WhiteboxModel url={source.glb.static} dollhouse={mode === "dollhouse"} onParts={setParts} />
          )}
          {baked && (
            <>
              <PubEnvironment emitters={config?.env_emitters ?? []} center={bounds.center} gain={tuning.emitterGain} />
              <PropLights lights={config?.prop_lights ?? []} gain={tuning.propLights} fill={tuning.propFill} />
              {showProps && <PropEmitterGlows emitters={baked.emitters} colliders={baked.colliders} gain={tuning.propEmissive * tuning.emitterSpill} />}
              {showProps && baked.propsMerged && tuning.contactShadows && <PropContactShadows center={bounds.center} size={bounds.size} />}
            </>
          )}
          {layout && <LayoutObjects doc={layout} onMeshes={setLayoutMeshes} />}
          <Player ref={player} mode={mode} world={world} walk={walk} colliders={colliders} status={status} sensitivity={tuning.mouseSensitivity} />
        </Suspense>
        {mode === "dollhouse" && <Dollhouse walk={walk} view={dollView} />}
      </Canvas>
      <WalkHud
        title={source.title ?? "실내 둘러보기"}
        mode={mode}
        setMode={setMode}
        dollView={dollView}
        setDollView={setDollView}
        locked={locked}
        viewpoints={viewpoints}
        onViewpoint={onViewpoint}
        onRespawn={() => player.current?.respawn()}
        onClose={onClose}
        closeLabel={closeLabel}
        props={layout && baked?.propsMerged ? { shown: showProps, toggle: setShowProps } : null}
        parts={parts}
        status={status}
        gpu={gpu}
        debug={DEV ? { tuning, setTuning, defaults, lightmapIntensity } : null}
      />
    </div>
  );
}
