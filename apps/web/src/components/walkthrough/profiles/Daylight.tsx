"use client";

import { Environment, Lightformer } from "@react-three/drei";
import { useThree } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { Floor, LayoutDoc } from "@/lib/api";
import { roomLighting } from "@/lib/roomLighting";
import { keyDirection } from "../../three/roomLightPlan";
import type { SceneParts } from "../VenueModels";
import type { boundsCenter } from "../types";
import { useRoomFinishes } from "./roomFinishes";

/** Keep the original GLB maps, but remove the pub's baked night lighting while the sun is on. */
function prepareSunlight(parts: SceneParts) {
  const restored: (() => void)[] = [];
  const daylight = new Map<THREE.Material, THREE.Material>();
  for (const { material } of parts.baked?.baked ?? []) {
    // Cloning also drops the baked-only onBeforeCompile hook that blocks direct sunlight.
    const plain = material.clone();
    plain.lightMap = null;
    daylight.set(material, plain);
  }
  const swap = (m: THREE.Material) => daylight.get(m) ?? m;
  const overhead = new Set<THREE.Object3D>();
  for (const ceiling of parts.dollhouseHidden) ceiling.traverse(node => overhead.add(node));
  for (const root of [parts.isolates[0].root, parts.baked?.propsMerged]) {
    root?.traverse(node => {
      if (!(node instanceof THREE.Mesh)) return;
      const { castShadow, receiveShadow, material } = node;
      // Let daylight reach the furniture even in rooms without modeled skylights.
      node.castShadow = !overhead.has(node);
      node.receiveShadow = true;
      if (daylight.size) node.material = Array.isArray(material) ? material.map(swap) : swap(material);
      restored.push(() => Object.assign(node, { castShadow, receiveShadow, material }));
    });
  }
  return () => {
    for (const restore of restored) restore();
    for (const material of daylight.values()) material.dispose();
  };
}

export function Daylight({ bounds, parts, furnishings, showProps, appearance, floor, doc }: {
  appearance?: LayoutDoc["appearance"];
  floor?: Floor;
  doc?: LayoutDoc;
  bounds: ReturnType<typeof boundsCenter>;
  parts: SceneParts;
  furnishings: THREE.Mesh[];
  showProps: boolean;
}) {
  const gl = useThree(s => s.gl);
  const light = roomLighting(appearance);
  const sun = useRef<THREE.DirectionalLight>(null);
  const [x, y] = bounds.center;
  const [dx, dz] = useMemo(() => floor && !parts.baked ? keyDirection(floor) : [-.8, .47], [floor, parts.baked]);
  const span = Math.max(8, Math.hypot(...bounds.size));
  const extent = span * .64;
  const target = useMemo(() => new THREE.Object3D(), []);
  useLayoutEffect(() => prepareSunlight(parts), [parts]);
  useRoomFinishes(parts.baked ? null : parts.isolates[0].root, appearance, true, floor, doc);
  useLayoutEffect(() => {
    const { toneMapping, toneMappingExposure } = gl;
    gl.toneMapping = THREE.NeutralToneMapping;
    gl.toneMappingExposure = appearance?.exposure ?? 1;
    return () => {
      gl.toneMapping = toneMapping;
      gl.toneMappingExposure = toneMappingExposure;
    };
  }, [gl, appearance?.exposure]);
  // The camera and player move, the occluders don't. Rebuild only for changed geometry.
  useLayoutEffect(() => {
    if (sun.current) sun.current.shadow.needsUpdate = true;
  }, [bounds, parts, furnishings, showProps, dx, dz]);
  return <>
    <color attach="background" args={[light?.sky ?? "#dbe8f0"]} />
    <hemisphereLight args={[light?.fill ?? "#ebf4ff", "#f5d7b5", 1.35 * (light?.energy ?? 1)]} />
    <primitive object={target} position={[x, 0, -y]} />
    <directionalLight ref={sun} target={target} color={light?.key ?? "#fff0d6"} intensity={2.6 * (light?.energy ?? 1)}
      position={[x + span * dx, span * 1.2, -y + span * dz]}
      castShadow shadow-autoUpdate={false} shadow-mapSize={[1536, 1536]}
      shadow-normalBias={.012} shadow-bias={-.00015}>
      <orthographicCamera attach="shadow-camera" args={[-extent, extent, extent, -extent, .1, span * 3]} />
    </directionalLight>
    <Environment frames={1} resolution={128}>
      <color attach="background" args={["#888f9a"]} />
      <Lightformer color="#fff6e0" intensity={3} position={[-4, 3, 1]} rotation-y={Math.PI / 2} scale={[6, 5, 1]} />
    </Environment>
  </>;
}
