"use client";

import { OrbitControls } from "@react-three/drei";
import { Canvas, useLoader, useThree } from "@react-three/fiber";
import { Suspense, useEffect, useLayoutEffect, useRef } from "react";
import type { ComponentRef } from "react";
import * as THREE from "three";
import { token } from "@/lib/tokens";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

function Model({ url }: { url: string }) {
  const gltf = useLoader(GLTFLoader, url);
  const camera = useThree((state) => state.camera);
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null);

  useLayoutEffect(() => {
    // 내부가 보이도록 천장은 숨깁니다.
    gltf.scene.traverse((node) => {
      if (node.name.toLowerCase().includes("ceiling")) node.visible = false;
    });
  }, [gltf]);

  useEffect(() => {
    const box = new THREE.Box3().setFromObject(gltf.scene);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const span = Math.max(size.x, size.z);
    camera.position.set(center.x, span * 0.8, center.z + span * 0.95);
    controls.current?.target.set(center.x, 0, center.z);
    controls.current?.update();
  }, [gltf, camera]);

  return (
    <>
      <primitive object={gltf.scene} />
      <OrbitControls ref={controls} makeDefault enableDamping dampingFactor={0.12} />
    </>
  );
}

export default function GlbPreview({ url, onClose }: { url: string; onClose: () => void }) {
  return (
    <div className="et-scrim" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="gp-modal" role="dialog" aria-modal="true" aria-label="3D 모델 확인" onKeyDown={(event) => event.key === "Escape" && onClose()}>
      <header className="gp-modal__head">
        <strong className="t-heading">3D 모델 확인</strong>
        <span className="et-caption et-muted" style={{ flex: 1 }}>
          천장은 숨겨서 표시합니다. 실제 공간 사진과 비교해 보세요.
        </span>
        <button type="button" className="et-btn et-btn--secondary et-btn--sm" onClick={onClose} autoFocus>
          닫기
        </button>
      </header>
      <div className="gp-modal__body">
        <Canvas camera={{ fov: 42, near: 0.1, far: 800, position: [10, 20, 30] }} dpr={[1, 2]}>
          <color attach="background" args={[token("canvas-bg")]} />
          <ambientLight intensity={1.2} />
          <directionalLight position={[12, 30, 18]} intensity={1.8} />
          <Suspense fallback={null}>
            <Model url={url} />
          </Suspense>
        </Canvas>
      </div>
      </div>
    </div>
  );
}
