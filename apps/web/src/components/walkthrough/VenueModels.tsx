"use client";

/**
 * GLB 불러오기와 프로필 준비. useLoader 캐시는 앱 전체와 공유하므로 항상 isolate()로 복제한 뒤에만 바꿉니다.
 * - BakedModels: room_static.glb(+ room_props.glb) + 라이트맵. UV1이 없으면 화이트박스로 내려갑니다.
 * - WhiteboxModel: 도메인 mesh.py GLB 같은 라이트맵 없는 모델.
 */

import { useLoader, useThree } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo } from "react";
import { applyWatercolorToObject } from "@/lib/watercolorMaterial";
import type { Floor, LayoutDoc } from "@/lib/api";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { isolate, type Isolated } from "./isolate";
import { applyBakedTuning, prepareBaked, type BakedParts } from "./profiles/baked";
import { prepareWhitebox } from "./profiles/whitebox";
import { useRoomFinishes } from "./profiles/roomFinishes";
import type { Tuning } from "./tuning";
import type { LightmapManifest } from "./types";

export interface SceneParts {
  profile: "baked" | "whitebox";
  colliders: THREE.Mesh[];
  dollhouseHidden: THREE.Object3D[];
  baked: BakedParts | null;
  /** 격리 복제본과 그 원본(개발 모드 점검용, 원본은 읽기만) */
  isolates: Isolated[];
}

interface Prepared {
  isolates: Isolated[];
  parts: SceneParts;
}

function useIsolates(prepared: Prepared, onParts: ((parts: SceneParts) => void) | undefined, dollhouse: boolean) {
  // 원본 오염 검사(개발 모드)는 준비 직후 한 번, 해제는 언마운트 때
  useEffect(() => {
    for (const iso of prepared.isolates) iso.check("격리 준비 직후");
    return () => {
      for (const iso of prepared.isolates) iso.dispose();
    };
  }, [prepared]);
  useEffect(() => onParts?.(prepared.parts), [prepared, onParts]);
  useEffect(() => {
    for (const obj of prepared.parts.dollhouseHidden) obj.visible = !dollhouse;
  }, [prepared, dollhouse]);
}

export function wallCutPlanes(height: number, frontY?: number) {
  const planes = [new THREE.Plane(new THREE.Vector3(0, -1, 0), height)];
  // 사진으로 만든 공간에서는 정면만 낮춰 나머지 벽의 창과 문이 온전히 보이게 합니다.
  if (frontY !== undefined) planes.push(new THREE.Plane(new THREE.Vector3(0, 0, -1), -frontY - .001));
  return planes;
}

export function WhiteboxModel({ url, dollhouse, onParts, wallCutHeight, cutFrontY, daylight = false, appearance, floor, doc }: {
  appearance?: LayoutDoc["appearance"];
  floor?: Floor;
  doc?: LayoutDoc;
  daylight?: boolean;
  cutFrontY?: number;
  url: string; dollhouse: boolean; onParts?: (parts: SceneParts) => void; wallCutHeight?: number;
}) {
  const gltf = useLoader(GLTFLoader, url);
  const prepared = useMemo((): Prepared => {
    const iso = isolate(gltf, "whitebox");
    const parts = prepareWhitebox(iso);
    return { isolates: [iso], parts: { profile: "whitebox", colliders: parts.colliders, dollhouseHidden: parts.dollhouseHidden, baked: null, isolates: [iso] } };
  }, [gltf]);
  useIsolates(prepared, onParts, dollhouse);
  useLayoutEffect(() => {
    if (daylight) return;
    // 개별 노드에 윤곽선을 붙여 전체 보기에서 천장을 숨기면 윤곽선도 함께 사라진다.
    const root = prepared.isolates[0].root;
    const ink = root.children.map((part) => applyWatercolorToObject(part, {
      layer:1, edgeOpacity:.32, wcOptions:{architectural:true, washNoise:.048, poolStrength:.13},
    }));
    return () => { for (const material of ink) material.dispose(); };
  }, [prepared, daylight]);
  const rooms=useRoomFinishes(daylight ? null : prepared.isolates[0].root, appearance, false, floor, doc);
  useLayoutEffect(() => {
    if (wallCutHeight === undefined) return;
    const materials = new Set<THREE.Material>();
    const planes = wallCutPlanes(wallCutHeight, cutFrontY);
    const root = prepared.isolates[0].root;
    root.traverse(node => {
      if (!/^(wall|col)/i.test(node.name)) return;
      node.traverse(part => {
        if (part instanceof THREE.Mesh || part instanceof THREE.LineSegments) {
          for (const mat of Array.isArray(part.material) ? part.material : [part.material]) materials.add(mat);
        }
      });
    });
    for (const mat of materials) {
      mat.clippingPlanes = planes;
      mat.clipIntersection = planes.length > 1;
      mat.clipShadows = true;
      mat.needsUpdate = true;
    }
    return () => {
      for (const mat of materials) {
        mat.clippingPlanes = null;
        mat.clipIntersection = false;
        mat.clipShadows = false;
        mat.needsUpdate = true;
      }
    };
  }, [prepared, wallCutHeight, cutFrontY, daylight, floor, rooms]);
  return <primitive object={prepared.isolates[0].root} />;
}

interface BakedModelsProps {
  urls: { static: string; props?: string | null };
  assetBase: string;
  manifest: LightmapManifest;
  tuning: Tuning;
  dollhouse: boolean;
  showProps: boolean;
  onParts?: (parts: SceneParts) => void;
}

export function BakedModels({ urls, assetBase, manifest, tuning, dollhouse, showProps, onParts }: BakedModelsProps) {
  const gl = useThree((s) => s.gl);
  const anisotropy = Math.min(gl.capabilities.getMaxAnisotropy(), 16);
  const glbUrls = useMemo(() => [urls.static, ...(urls.props ? [urls.props] : [])], [urls.static, urls.props]);
  const gltfs = useLoader(GLTFLoader, glbUrls);
  const lightmapUrls = useMemo(
    () =>
      Object.keys(manifest.lightmaps)
        .sort()
        .map((atlas) => `${assetBase}${manifest.lightmaps[atlas].file}`),
    [assetBase, manifest],
  );
  const textures = useLoader(THREE.TextureLoader, lightmapUrls);
  const prepared = useMemo((): Prepared => {
    const staticIso = isolate(gltfs[0], "room_static");
    const propsIso = gltfs[1] ? isolate(gltfs[1], "room_props") : null;
    const baked = prepareBaked(staticIso, propsIso, manifest, textures, anisotropy);
    const isolates = [staticIso, ...(propsIso ? [propsIso] : [])];
    if (!baked) {
      const fallback = prepareWhitebox(staticIso);
      return { isolates, parts: { profile: "whitebox", colliders: fallback.colliders, dollhouseHidden: fallback.dollhouseHidden, baked: null, isolates } };
    }
    return { isolates, parts: { profile: "baked", colliders: baked.colliders, dollhouseHidden: baked.dollhouseHidden, baked, isolates } };
  }, [gltfs, manifest, textures, anisotropy]);
  useIsolates(prepared, onParts, dollhouse);

  const baked = prepared.parts.baked;
  useEffect(() => {
    if (baked) applyBakedTuning(baked, manifest, tuning);
  }, [baked, manifest, tuning]);

  return (
    <>
      <primitive object={prepared.isolates[0].root} />
      {baked?.propsMerged && showProps && <primitive object={baked.propsMerged} />}
    </>
  );
}
