"use client";

/**
 * GLB 불러오기와 프로필 준비. useLoader 캐시는 앱 전체와 공유하므로 항상 isolate()로 복제한 뒤에만 바꿉니다.
 * - BakedModels: room_static.glb(+ room_props.glb) + 라이트맵. UV1이 없으면 화이트박스로 내려갑니다.
 * - WhiteboxModel: 도메인 mesh.py GLB 같은 라이트맵 없는 모델.
 */

import { useLoader } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { isolate, type Isolated } from "./isolate";
import { applyBakedTuning, prepareBaked, type BakedParts } from "./profiles/baked";
import { prepareWhitebox } from "./profiles/whitebox";
import type { Tuning } from "./tuning";
import type { LightmapManifest } from "./types";

export interface SceneParts {
  profile: "baked" | "whitebox";
  colliders: THREE.Mesh[];
  dollhouseHidden: THREE.Object3D[];
  baked: BakedParts | null;
}

interface Prepared {
  isolates: Isolated[];
  parts: SceneParts;
}

function useIsolates(prepared: Prepared, onParts: (parts: SceneParts) => void, dollhouse: boolean) {
  // 원본 오염 검사(개발 모드)는 준비 직후 한 번, 해제는 언마운트 때
  useEffect(() => {
    for (const iso of prepared.isolates) iso.check("격리 준비 직후");
    return () => {
      for (const iso of prepared.isolates) iso.dispose();
    };
  }, [prepared]);
  useEffect(() => onParts(prepared.parts), [prepared, onParts]);
  useEffect(() => {
    for (const obj of prepared.parts.dollhouseHidden) obj.visible = !dollhouse;
  }, [prepared, dollhouse]);
}

export function WhiteboxModel({ url, dollhouse, onParts }: { url: string; dollhouse: boolean; onParts: (parts: SceneParts) => void }) {
  const gltf = useLoader(GLTFLoader, url);
  const prepared = useMemo((): Prepared => {
    const iso = isolate(gltf, "whitebox");
    const parts = prepareWhitebox(iso);
    return { isolates: [iso], parts: { profile: "whitebox", colliders: parts.colliders, dollhouseHidden: parts.dollhouseHidden, baked: null } };
  }, [gltf]);
  useIsolates(prepared, onParts, dollhouse);
  return <primitive object={prepared.isolates[0].root} />;
}

interface BakedModelsProps {
  urls: { static: string; props?: string | null };
  assetBase: string;
  manifest: LightmapManifest;
  tuning: Tuning;
  dollhouse: boolean;
  showProps: boolean;
  onParts: (parts: SceneParts) => void;
}

export function BakedModels({ urls, assetBase, manifest, tuning, dollhouse, showProps, onParts }: BakedModelsProps) {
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
    const baked = prepareBaked(staticIso, propsIso, manifest, textures);
    if (!baked) {
      const fallback = prepareWhitebox(staticIso);
      return { isolates: [staticIso, ...(propsIso ? [propsIso] : [])], parts: { profile: "whitebox", colliders: fallback.colliders, dollhouseHidden: fallback.dollhouseHidden, baked: null } };
    }
    return { isolates: [staticIso, ...(propsIso ? [propsIso] : [])], parts: { profile: "baked", colliders: baked.colliders, dollhouseHidden: baked.dollhouseHidden, baked } };
  }, [gltfs, manifest, textures]);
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
