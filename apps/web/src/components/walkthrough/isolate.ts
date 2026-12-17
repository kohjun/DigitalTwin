/**
 * useLoader가 캐시한 GLTF를 둘러보기 전용으로 격리 복제합니다.
 *
 * 같은 URL의 GLTF는 앱 전체(LayoutScene의 컷어웨이 편집, GlbPreview)가 공유합니다. LayoutScene은 그 원본 재질에
 * clippingPlanes·DoubleSide를 넣고 천장을 숨기므로, 둘러보기는 원본을 직접 올리거나 바꾸지 않습니다.
 *
 * - `scene.clone(true)`로 노드를 복제하고, 재질은 중복 없이 `clone()`합니다(지오메트리·텍스처는 읽기 전용으로 공유).
 * - 복제 재질은 원본 glTF 기준으로 되돌립니다: `clippingPlanes = null`, `side`는 `parser.associations`로 찾은
 *   glTF `doubleSided`, 모든 노드 `visible = true`.
 * - 이 모듈과 프로필이 새로 만든 재질·지오메트리는 `own()`으로 등록해 `dispose()`에서 해제합니다.
 * - 개발 모드에서는 격리 직전 원본 상태를 기록해 두고 `check()`·`dispose()` 때 원본이 바뀌었으면 경고합니다.
 */

import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";

const DEV = process.env.NODE_ENV !== "production";

interface Snapshot {
  nodes: { node: THREE.Object3D; visible: boolean }[];
  materials: { material: THREE.Material; side: THREE.Side; clipping: THREE.Plane[] | null; version: number; lightMap: THREE.Texture | null }[];
}

export interface Isolated {
  root: THREE.Group;
  /** 복제 원본(useLoader 캐시의 gltf.scene). 읽기 전용, 개발 모드 점검용 */
  source: THREE.Object3D;
  /** 새로 만든 재질·지오메트리를 등록합니다(dispose 대상). 같은 값을 돌려줍니다. */
  own: <T extends THREE.Material | THREE.BufferGeometry>(resource: T) => T;
  /** 개발 모드: 원본 GLTF가 격리 이후 바뀌었는지 확인하고 경고합니다. */
  check: (when: string) => void;
  dispose: () => void;
}

function materialsOf(mesh: THREE.Mesh): THREE.Material[] {
  return Array.isArray(mesh.material) ? mesh.material : [mesh.material];
}

function snapshot(scene: THREE.Object3D): Snapshot {
  const nodes: Snapshot["nodes"] = [];
  const seen = new Set<THREE.Material>();
  const materials: Snapshot["materials"] = [];
  scene.traverse((node) => {
    nodes.push({ node, visible: node.visible });
    const mesh = node as THREE.Mesh;
    if (!mesh.isMesh) return;
    for (const material of materialsOf(mesh)) {
      if (seen.has(material)) continue;
      seen.add(material);
      const std = material as THREE.MeshStandardMaterial;
      materials.push({ material, side: material.side, clipping: material.clippingPlanes, version: material.version, lightMap: std.lightMap ?? null });
    }
  });
  return { nodes, materials };
}

function diff(before: Snapshot): string[] {
  const changes: string[] = [];
  for (const { node, visible } of before.nodes) if (node.visible !== visible) changes.push(`node ${node.name || node.uuid}.visible`);
  for (const m of before.materials) {
    const std = m.material as THREE.MeshStandardMaterial;
    if (m.material.side !== m.side) changes.push(`material ${m.material.name}.side`);
    if (m.material.clippingPlanes !== m.clipping) changes.push(`material ${m.material.name}.clippingPlanes`);
    if ((std.lightMap ?? null) !== m.lightMap) changes.push(`material ${m.material.name}.lightMap`);
    if (m.material.version !== m.version) changes.push(`material ${m.material.name}.version`);
  }
  return changes;
}

/** glTF 원본의 doubleSided. 로더 캐시 재질이 아니면(파생 재질) null. */
function originalSide(gltf: GLTF, material: THREE.Material): THREE.Side | null {
  const index = gltf.parser.associations.get(material)?.materials;
  if (index === undefined) return null;
  const def = (gltf.parser.json as { materials?: { doubleSided?: boolean }[] }).materials?.[index];
  return def?.doubleSided ? THREE.DoubleSide : THREE.FrontSide;
}

/** Bake static transforms into geometry and group compatible meshes by shared material. */
export function mergeByMaterial(root: THREE.Object3D, iso: Isolated, include: (mesh: THREE.Mesh) => boolean = () => true): THREE.Group {
  root.updateMatrixWorld(true);
  const group = new THREE.Group();
  group.name = "static_merged";
  const buckets = new Map<string, { material: THREE.Material; geometries: THREE.BufferGeometry[] }>();
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !include(mesh)) return;
    const geometry = mesh.geometry.clone();
    geometry.applyMatrix4(mesh.matrixWorld);
    geometry.morphAttributes = {};
    if (Array.isArray(mesh.material)) {
      group.add(new THREE.Mesh(iso.own(geometry), mesh.material));
      return;
    }
    const signature = Object.entries(geometry.attributes).sort(([a], [b]) => a.localeCompare(b))
      .map(([name, attribute]) => [name, attribute.itemSize, attribute.normalized, attribute.array.constructor.name].join(":"))
      .join(",") + (geometry.index ? ":i" : ":n");
    const key = `${mesh.material.uuid}|${signature}`;
    const bucket = buckets.get(key) ?? { material: mesh.material, geometries: [] };
    bucket.geometries.push(geometry);
    buckets.set(key, bucket);
  });
  for (const { material, geometries } of buckets.values()) {
    const merged = geometries.length === 1 ? geometries[0] : mergeGeometries(geometries, false);
    if (!merged) {
      for (const part of geometries) group.add(new THREE.Mesh(iso.own(part), material));
      continue;
    }
    for (const g of geometries) if (g !== merged) g.dispose();
    merged.computeBoundingSphere();
    const mesh = new THREE.Mesh(iso.own(merged), material);
    mesh.name = `props_${material.name || "mat"}`;
    group.add(mesh);
  }
  return group;
}

export function isolate(gltf: GLTF, label: string): Isolated {
  const before = DEV ? snapshot(gltf.scene) : null;
  const owned = new Set<THREE.Material | THREE.BufferGeometry>();
  const clones = new Map<THREE.Material, THREE.Material>();
  const root = gltf.scene.clone(true) as THREE.Group;
  let unknownSide = 0;
  root.traverse((node) => {
    node.visible = true;
    const mesh = node as THREE.Mesh;
    if (!mesh.isMesh) return;
    const swap = (source: THREE.Material): THREE.Material => {
      let copy = clones.get(source);
      if (!copy) {
        copy = source.clone();
        copy.name = source.name;
        copy.clippingPlanes = null;
        copy.clipShadows = false;
        const side = originalSide(gltf, source);
        if (side === null) unknownSide++;
        else copy.side = side;
        clones.set(source, copy);
        owned.add(copy);
      }
      return copy;
    };
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(swap) : swap(mesh.material);
  });
  if (DEV && unknownSide) console.warn(`[walkthrough] ${label}: 원본 glTF doubleSided를 찾지 못한 재질 ${unknownSide}개는 현재 side를 유지합니다`);

  const check = (when: string) => {
    if (!before) return;
    const changes = diff(before);
    if (changes.length) console.warn(`[walkthrough] ${label}: 원본 GLTF가 ${when}에 바뀌었습니다(다른 화면과 공유하는 캐시 오염)`, changes.slice(0, 12));
  };

  return {
    root,
    source: gltf.scene,
    own: (resource) => {
      owned.add(resource);
      return resource;
    },
    check,
    dispose: () => {
      check("둘러보기를 닫을 때");
      for (const resource of owned) resource.dispose();
      owned.clear();
    },
  };
}
