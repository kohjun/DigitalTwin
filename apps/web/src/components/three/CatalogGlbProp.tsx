"use client";

/**
 * 외부 정규화 GLB(`apps/web/public/assets/props/*.glb`) 공용 로더 컴포넌트.
 * - 시뮬레이터(건축 수채화 셰이더 + 30° 펜 윤곽선 자동 적용)와 둘러보기 뷰어(실사 PBR + 충돌 메시 추출) 양쪽에서 공용 사용합니다.
 * - GLB 파일이 존재하지 않거나 로드 실패 시 `fallback`(프로시저럴 메시)으로 즉시 폴백합니다.
 */

import { useLoader } from "@react-three/fiber";
import type { ThreeEvent } from "@react-three/fiber";
import { Component, Suspense, useEffect, useMemo } from "react";
import type { ReactNode } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { isolate } from "@/components/walkthrough/isolate";
import { resolveCatalogGlbUrl, type PropCatalogEntry } from "@/lib/propCatalog";
import { applyWatercolorToObject } from "@/lib/watercolorMaterial";

class CatalogGlbBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function CatalogGlbInner({
  entry,
  size,
  height,
  tint,
  opacity = 1,
  watercolor = true,
  layer,
  onDown,
  onMeshes,
}: {
  entry: PropCatalogEntry;
  size: [number, number];
  height: number;
  tint?: string | null;
  opacity?: number;
  watercolor?: boolean;
  layer?: number;
  onDown?: (event: ThreeEvent<PointerEvent>) => void;
  onMeshes?: (meshes: THREE.Mesh[]) => void;
}) {
  const url = resolveCatalogGlbUrl(entry);
  const gltf = useLoader(GLTFLoader, url);

  const prepared = useMemo(() => {
    const iso = isolate(gltf, `catalog_${entry.id}`);
    const root = iso.root;

    if (entry.rotationDeg) {
      root.rotation.y = (entry.rotationDeg * Math.PI) / 180;
    }
    root.updateMatrixWorld(true);

    const box = new THREE.Box3().setFromObject(root);
    const curSize = new THREE.Vector3();
    const curCenter = new THREE.Vector3();
    box.getSize(curSize);
    box.getCenter(curCenter);

    const sx = curSize.x > 1e-4 ? size[0] / curSize.x : 1;
    const sy = curSize.y > 1e-4 ? Math.max(height, 0.05) / curSize.y : 1;
    const sz = curSize.z > 1e-4 ? size[1] / curSize.z : 1;
    // 비율 보존(최소 축 기준)하되 과도한 왜곡 방지
    const uniform = Math.min(sx, sy, sz);
    root.scale.multiplyScalar(uniform);
    root.updateMatrixWorld(true);

    const box2 = new THREE.Box3().setFromObject(root);
    const center2 = new THREE.Vector3();
    box2.getCenter(center2);
    root.position.x -= center2.x;
    root.position.z -= center2.z;
    root.position.y -= box2.min.y;
    root.updateMatrixWorld(true);

    let disposeWc: (() => void) | null = null;
    const meshes: THREE.Mesh[] = [];

    if (watercolor) {
      const res = applyWatercolorToObject(root, {
        tint: entry.washTint ?? tint ?? null,
        opacity,
        edgeThresholdDeg: entry.edgeThresholdDeg ?? 30,
        edgeOpacity: 0.54,
        layer,
      });
      disposeWc = res.dispose;
    }

    root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      if (layer !== undefined) mesh.layers.set(layer);
      mesh.castShadow = opacity > 0.85;
      mesh.receiveShadow = true;
      meshes.push(mesh);
    });

    return { iso, root, meshes, disposeWc };
  }, [gltf, entry, size, height, tint, opacity, watercolor, layer]);

  useEffect(() => {
    onMeshes?.(prepared.meshes);
    return () => {
      onMeshes?.([]);
      prepared.disposeWc?.();
      prepared.iso.dispose();
    };
  }, [prepared, onMeshes]);

  return (
    <primitive
      object={prepared.root}
      onPointerDown={onDown}
      onClick={onDown ? (e: ThreeEvent<MouseEvent>) => e.stopPropagation() : undefined}
    />
  );
}

export function CatalogGlbProp({
  entry,
  size,
  height,
  tint,
  opacity = 1,
  watercolor = true,
  layer,
  onDown,
  onMeshes,
  fallback,
}: {
  entry: PropCatalogEntry;
  size: [number, number];
  height: number;
  tint?: string | null;
  opacity?: number;
  watercolor?: boolean;
  layer?: number;
  onDown?: (event: ThreeEvent<PointerEvent>) => void;
  onMeshes?: (meshes: THREE.Mesh[]) => void;
  fallback: ReactNode;
}) {
  return (
    <CatalogGlbBoundary fallback={fallback}>
      <Suspense fallback={fallback}>
        <CatalogGlbInner
          entry={entry}
          size={size}
          height={height}
          tint={tint}
          opacity={opacity}
          watercolor={watercolor}
          layer={layer}
          onDown={onDown}
          onMeshes={onMeshes}
        />
      </Suspense>
    </CatalogGlbBoundary>
  );
}
