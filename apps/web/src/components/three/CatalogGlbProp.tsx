"use client";

/**
 * 외부 정규화 GLB(`apps/web/public/assets/props/*.glb`) 공용 로더 컴포넌트.
 * - 편집기, 시뮬레이터, 둘러보기에서 같은 실측 변환과 수채화 재질·윤곽선을 적용합니다.
 * - GLB 파일이 존재하지 않거나 로드 실패 시 `fallback`(프로시저럴 메시)으로 즉시 폴백합니다.
 */

import { useLoader } from "@react-three/fiber";
import type { ThreeEvent } from "@react-three/fiber";
import { Component, Suspense, useEffect, useLayoutEffect, useMemo } from "react";
import type { ReactNode } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { isolate, mergeByMaterial } from "@/components/walkthrough/isolate";
import { resolveCatalogGlbUrl, type PropCatalogEntry } from "@/lib/propCatalog";
import { applyWatercolorToObject } from "@/lib/watercolorMaterial";
import { catalogSurface, projectedSurface, surfaceMaps } from "./interiorSurface";

export type GlbPlacement = {
  x: number; y?: number; z: number; yaw: number;
  paint?: (geometry: THREE.BufferGeometry) => void;
};

class CatalogGlbBoundary extends Component<
  { url:string; fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    // A transient download failure must not be cached across the next capture.
    useLoader.clear(GLTFLoader,this.props.url);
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
  walk = false,
  layer,
  onDown,
  onMeshes,
  placements,
}: {
  entry: PropCatalogEntry;
  size: [number, number];
  height: number;
  tint?: string | null;
  opacity?: number;
  watercolor?: boolean;
  walk?: boolean;
  layer?: number;
  onDown?: (event: ThreeEvent<PointerEvent>) => void;
  onMeshes?: (meshes: THREE.Mesh[]) => void;
  placements?: GlbPlacement[];
}) {
  const url = resolveCatalogGlbUrl(entry);
  const gltf = useLoader(GLTFLoader, url);
  const [width, depth] = size;

  const prepared = useMemo(() => {
    const iso = isolate(gltf, `catalog_${entry.id}`);
    const root = new THREE.Group();
    root.userData.dlLoadedModel = true;
    root.add(iso.root);

    if (entry.rotationDeg) {
      iso.root.rotation.y = (entry.rotationDeg * Math.PI) / 180;
    }
    root.updateMatrixWorld(true);

    const box = new THREE.Box3().setFromObject(root);
    const curSize = new THREE.Vector3();
    box.getSize(curSize);

    const sx = curSize.x > 1e-4 ? width / curSize.x : 1;
    const sy = curSize.y > 1e-4 ? Math.max(height, 0.001) / curSize.y : 1;
    const sz = curSize.z > 1e-4 ? depth / curSize.z : 1;
    root.scale.set(sx, sy, sz);
    root.updateMatrixWorld(true);

    const box2 = new THREE.Box3().setFromObject(root);
    const center2 = new THREE.Vector3();
    box2.getCenter(center2);
    root.position.x -= center2.x;
    root.position.z -= center2.z;
    root.position.y -= box2.min.y;
    root.updateMatrixWorld(true);

    // Project once in local metres before cloning, rotating or merging repeated furniture.
    root.traverse(node => {
      if (!(node instanceof THREE.Mesh)) return;
      const surface = catalogSurface(entry.id, url, node.material);
      if (!surface) return;
      if (!node.geometry.attributes.uv) {
        node.geometry = iso.own(projectedSurface(node.geometry, surface, node.matrixWorld));
      }
      const { normalScale, ...maps } = surfaceMaps(surface);
      Object.assign(node.material, maps);
      node.material.normalScale.copy(normalScale);
    });

    let model = root;
    if (placements) {
      const copies = new THREE.Group();
      for (const at of placements) {
        const placed = new THREE.Group();
        placed.position.set(at.x, at.y ?? 0, at.z);
        placed.rotation.y = at.yaw;
        const copy = root.clone(true);
        const paint = at.paint;
        // Only a private copy may receive a finish: the loader caches the GLB
        // across editors and every placement shares its source vertex data.
        if (paint) copy.traverse(node => {
          if (!(node instanceof THREE.Mesh)) return;
          node.geometry = iso.own(node.geometry.clone());
          paint(node.geometry);
        });
        placed.add(copy);
        copies.add(placed);
      }
      model = mergeByMaterial(copies, iso);
    }
    const meshes: THREE.Mesh[] = [];

    model.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      if (layer !== undefined) mesh.layers.set(layer);
      mesh.castShadow = opacity > 0.85;
      mesh.receiveShadow = true;
      meshes.push(mesh);
    });

    return { iso, root: model, meshes };
  }, [gltf, entry, url, width, depth, height, opacity, layer, placements]);

  useLayoutEffect(() => {
    if (!watercolor) return;
    return applyWatercolorToObject(prepared.root, {
      tint: tint ?? entry.washTint, opacity, edgeThresholdDeg: entry.edgeThresholdDeg ?? 30,
      edgeOpacity: walk ? .08 : 0.54, wcOptions:{walk}, layer,
    }).dispose;
  }, [prepared, entry, tint, opacity, watercolor, layer, walk]);
  useEffect(() => () => prepared.iso.dispose(), [prepared]);

  useEffect(() => {
    onMeshes?.(prepared.meshes);
    return () => onMeshes?.([]);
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
  walk = false,
  layer,
  onDown,
  onMeshes,
  fallback,
  placements,
}: {
  entry: PropCatalogEntry;
  size: [number, number];
  height: number;
  tint?: string | null;
  opacity?: number;
  watercolor?: boolean;
  walk?: boolean;
  layer?: number;
  onDown?: (event: ThreeEvent<PointerEvent>) => void;
  onMeshes?: (meshes: THREE.Mesh[]) => void;
  fallback: ReactNode;
  placements?: GlbPlacement[];
}) {
  return (
    <CatalogGlbBoundary key={entry.glb} url={resolveCatalogGlbUrl(entry)} fallback={fallback}>
      <Suspense fallback={<><group userData={{dlLoadingModel:true}}/>{fallback}</>}>
        <CatalogGlbInner
          entry={entry}
          size={size}
          height={height}
          tint={tint}
          opacity={opacity}
          watercolor={watercolor} walk={walk}
          layer={layer}
          onDown={onDown}
          onMeshes={onMeshes}
          placements={placements}
        />
      </Suspense>
    </CatalogGlbBoundary>
  );
}
