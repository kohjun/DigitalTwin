"use client";

import { OrbitControls } from "@react-three/drei";
import { Canvas, useLoader, useThree } from "@react-three/fiber";
import dynamic from "next/dynamic";
import { Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ComponentRef } from "react";
import * as THREE from "three";
import { isolate } from "@/components/walkthrough/isolate";
import { escapeMayClose } from "@/components/walkthrough/pointerLock";
import { applyWatercolorToObject } from "@/lib/watercolorMaterial";
import { ClosedDoors } from "@/components/three/ClosedDoors";
import type { ClosedDoorPanel } from "@/lib/api";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

// 둘러보기(1·3인칭·전체 보기)는 고를 때만 불러옵니다. GLB는 isolate()로 복제해 쓰므로 아래 모델 확인과 서로 영향이 없습니다.
const VenueWalkthrough = dynamic(() => import("@/components/walkthrough/ApiWalkthrough").then((m) => m.VenueWalkthrough), {
  ssr: false,
  loading: () => <div className="gp-walk-loading et-caption et-muted">둘러보기를 준비하는 중…</div>,
});

type View = "model" | "walk";

function Model({ url }: { url: string }) {
  const gltf = useLoader(GLTFLoader, url);
  const camera = useThree((state) => state.camera);
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null);

  const iso = useMemo(() => {
    const cloned = isolate(gltf, "glb_preview");
    cloned.root.traverse((node) => {
      if (node.name.toLowerCase().includes("ceiling")) node.visible = false;
    });
    return cloned;
  }, [gltf]);

  useEffect(() => () => iso.dispose(), [iso]);
  useLayoutEffect(() => applyWatercolorToObject(iso.root).dispose, [iso]);

  useEffect(() => {
    const box = new THREE.Box3().setFromObject(iso.root);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const span = Math.max(size.x, size.z);
    camera.position.set(center.x, span * 0.8, center.z + span * 0.95);
    controls.current?.target.set(center.x, 0, center.z);
    controls.current?.update();
  }, [iso, camera]);

  return (
    <>
      <primitive object={iso.root} />
      <OrbitControls ref={controls} makeDefault enableDamping dampingFactor={0.12} />
    </>
  );
}

/** versionId를 주면 "모델 확인 / 둘러보기" 전환이 생깁니다(기본은 모델 확인). */
export default function GlbPreview({ url, versionId, floorId, doors, onClose }: {
  url: string; versionId?: string; floorId?: string; doors?: ClosedDoorPanel[]; onClose: () => void;
}) {
  const [view, setView] = useState<View>("model");
  return (
    <div className="et-scrim" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="gp-modal" role="dialog" aria-modal="true" aria-label="3D 모델 확인" onKeyDown={(event) => event.key === "Escape" && escapeMayClose() && onClose()}>
      <header className="gp-modal__head">
        <strong className="t-heading">3D 모델 확인</strong>
        {versionId && (
          <div className="et-seg" role="group" aria-label="보기 방식">
            <button type="button" className="et-seg__btn" aria-pressed={view === "model"} onClick={() => setView("model")}>
              모델 확인
            </button>
            <button type="button" className="et-seg__btn" aria-pressed={view === "walk"} onClick={() => setView("walk")}>
              둘러보기
            </button>
          </div>
        )}
        <button type="button" className="et-btn et-btn--secondary et-btn--sm" style={{ marginInlineStart: "auto" }} onClick={onClose} autoFocus>
          닫기
        </button>
      </header>
      <div className="gp-modal__body">
        {view === "walk" && versionId ? (
          <VenueWalkthrough versionId={versionId} floorId={floorId} glbUrl={url} />
        ) : (
          <Canvas gl={{ antialias: false }} onCreated={({ gl }) => { gl.toneMapping = THREE.NeutralToneMapping; }} camera={{ fov: 42, near: 0.1, far: 800, position: [10, 20, 30] }} dpr={[1, 1.5]}>
            <color attach="background" args={["#ffffff"]} />
            <ambientLight intensity={1.2} />
            <directionalLight position={[12, 30, 18]} intensity={1.8} />
            <Suspense fallback={null}>
              <Model url={url} />
              <ClosedDoors panels={doors} />
            </Suspense>
          </Canvas>
        )}
      </div>
      </div>
    </div>
  );
}
