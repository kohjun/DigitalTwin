"use client";

/**
 * 전체 보기: 45° 댐핑 궤도(원근) 또는 2D 직교 탑뷰. 천장 계열 노드는 WalkthroughView가 숨깁니다.
 * 탑뷰는 화면 위쪽이 venue +y(Three.js -z)가 되도록 남쪽에서 거의 수직으로 내려다봅니다.
 */

import { MapControls, OrbitControls, OrthographicCamera } from "@react-three/drei";
import { useThree } from "@react-three/fiber";
import { useLayoutEffect, useMemo } from "react";
import * as THREE from "three";
import type { DollView, Vec3, WalkthroughDoc } from "./types";
import type { SceneParts } from "./VenueModels";

export function Dollhouse({ walk, view, parts, furnishings }: {
  walk: WalkthroughDoc; view: DollView; parts: SceneParts | null; furnishings: THREE.Mesh[];
}) {
  const frame = useMemo(() => {
    const { min, max } = walk.bounds;
    const box = new THREE.Box3(new THREE.Vector3(min[0], 0, -max[1]), new THREE.Vector3(max[0], 0, -min[1]));
    const item = new THREE.Box3();
    for (const model of parts?.isolates ?? []) box.union(item.setFromObject(model.root));
    for (const mesh of furnishings) box.union(item.setFromObject(mesh));
    return { center: box.getCenter(new THREE.Vector3()), size: box.getSize(new THREE.Vector3()) };
  }, [walk.bounds, parts, furnishings]);
  const { x, y, z } = frame.center;
  const target = useMemo<Vec3>(() => [x, y, z], [x, y, z]);
  return view === "top"
    ? <TopView target={target} size={frame.size} />
    : <OrbitView target={target} size={frame.size} />;
}

const polar = Math.PI / 4;
const azimuth = Math.PI * 0.2;
const halfFovTangent = Math.tan(THREE.MathUtils.degToRad(20));

function OrbitView({ target, size }: { target: Vec3; size: THREE.Vector3 }) {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const aspect = useThree((s) => s.size.width / Math.max(1, s.size.height));
  // 가까운 벽까지의 깊이와 수직·수평 시야각을 모두 고려해 공간 외곽에 여백을 둡니다.
  const halfWidth = (size.x * Math.cos(azimuth) + size.z * Math.sin(azimuth)) / 2;
  const groundDepth = (size.x * Math.sin(azimuth) + size.z * Math.cos(azimuth)) / 2;
  const halfHeight = groundDepth * Math.cos(polar) + size.y * Math.sin(polar) / 2;
  const nearDepth = groundDepth * Math.sin(polar) + size.y * Math.cos(polar) / 2;
  const radius = Math.max(5, nearDepth + 1.1 * Math.max(halfWidth / Math.max(aspect, .01), halfHeight) / halfFovTangent);
  useLayoutEffect(() => {
    if (!camera.isPerspectiveCamera) return;
    camera.fov = 40;
    camera.near = 0.1;
    camera.far = Math.max(300, radius * 4);
    camera.updateProjectionMatrix();
    camera.position.set(target[0] + radius * Math.sin(polar) * Math.sin(azimuth), target[1] + radius * Math.cos(polar), target[2] + radius * Math.sin(polar) * Math.cos(azimuth));
    camera.lookAt(...target);
  }, [camera, radius, target]);
  return <OrbitControls makeDefault target={target} enableDamping dampingFactor={0.08} minDistance={5} maxDistance={radius * 2.2} minPolarAngle={0.12} maxPolarAngle={1.4} />;
}

function TopView({ target, size }: { target: Vec3; size: THREE.Vector3 }) {
  const viewport = useThree((s) => s.size);
  const zoom = Math.min(viewport.width / (size.x + 2), viewport.height / (size.z + 2)) * 0.95;
  const height = Math.max(60, size.y + 5);
  return (
    <>
      <OrthographicCamera makeDefault position={[target[0], target[1] + height, target[2] + 0.001]} zoom={zoom} near={0.1} far={height * 3} />
      <MapControls makeDefault target={target} enableRotate={false} enableDamping dampingFactor={0.12} minZoom={zoom * 0.6} maxZoom={zoom * 10} />
    </>
  );
}
