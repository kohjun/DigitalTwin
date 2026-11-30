/**
 * 고화질(라이트맵) 프로필: room_static.glb(UV1 라이트맵) + room_props.glb(실시간 보정).
 *
 * 이중 조명을 막는 규칙
 * - 구운 정적 메시(manifest.meshes): lightMap(UV1)만 난반사로 쓰고, 셰이더에서 실시간 스폿 난반사·반구광·환경광 난반사를
 *   뺍니다. 환경광(PMREM)은 반사로만 들어갑니다. 벽·천장은 실시간 스폿을 통째로 끄고, 바닥·시설은 핵심 스폿의 반사
 *   하이라이트만 받습니다. → 스폿·반구광·환경광을 바꿔도 구운 그림자와 난반사 명암은 그대로입니다.
 * - 가구와 굽지 않은 조명 기구(lamp_*): 환경광 난반사+반사, 핵심 스폿, 반구광을 받습니다.
 * - 가구 발광면(네온·다트)의 번짐은 광원이 아니라 BakedLighting의 가산 글로우 평면입니다(라이트맵에 없는 빛).
 *
 * 모든 변경은 isolate()로 격리한 복제본에만 합니다. manifest 노드에 UV1이 없으면 null(화이트박스로 내려감).
 */

import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Isolated } from "../isolate";
import type { Tuning } from "../tuning";
import { STATIC_LAYER, type LightmapManifest } from "../types";

type Category = "floor" | "shell" | "fixture" | "lamp";

interface BakedMaterial {
  material: THREE.MeshStandardMaterial;
  atlas: string;
  category: Category;
}

/** 가구 발광면 하나의 위치·크기·색. 베이크 때 가구를 숨겨 이 빛은 라이트맵에 없으므로 글로우 평면으로 채웁니다 */
export interface PropEmitter {
  name: string;
  position: THREE.Vector3;
  normal: THREE.Vector3;
  width: number;
  height: number;
  color: THREE.Color;
  /** GLB의 emissiveIntensity(= KHR_materials_emissive_strength) */
  base: number;
}

export interface BakedParts {
  baked: BakedMaterial[];
  live: THREE.MeshStandardMaterial[];
  colliders: THREE.Mesh[];
  dollhouseHidden: THREE.Object3D[];
  lightmaps: Record<string, THREE.Texture>;
  emitters: PropEmitter[];
  propEmissive: { material: THREE.MeshStandardMaterial; base: number }[];
  /** 가구를 재질별로 합친 그룹(드로우콜 118 → 재질 수). 가구 GLB가 없으면 null */
  propsMerged: THREE.Group | null;
  stats: { bakedMeshes: number; propMeshes: number; propDrawCalls: number; emissive: string[] };
}

const IBL_DIFFUSE = "iblIrradiance += getIBLIrradiance( geometryNormal );";
const RECT_AREA_LOOP = "#if ( NUM_RECT_AREA_LIGHTS > 0 ) && defined( RE_Direct_RectArea )";
const HEMI_IRRADIANCE = "irradiance += getHemisphereLightIrradiance( hemisphereLights[ i ], geometryNormal );";
/** 바닥·시설 하이라이트 세기(모든 구운 재질이 같은 uniform 객체를 공유) */
const highlightGain = { value: 1 };
/** 샹들리에 촛불은 샹들리에 조명이 이미 라이트맵에 들어 있어 글로우를 만들지 않습니다 */
const NO_SPILL = new Set(["prop_flame"]);

/**
 * 구운 메시용 셰이더 수정. 난반사는 라이트맵만 씁니다(환경광 난반사·실시간 직접광 난반사·반구광 끔).
 * - 'none': 실시간 직접광을 통째로 끔(벽·천장). 환경광 반사만 남음
 * - 'specular': 실시간 스폿의 반사(하이라이트)만 남기고 직접광 난반사는 0(바닥·시설)
 */
function patchBaked(material: THREE.MeshStandardMaterial, direct: "none" | "specular"): void {
  const maps = THREE.ShaderChunk.lights_fragment_maps;
  const beginChunk = THREE.ShaderChunk.lights_fragment_begin;
  if (!maps.includes(IBL_DIFFUSE) || !beginChunk.includes(RECT_AREA_LOOP) || !beginChunk.includes(HEMI_IRRADIANCE)) {
    console.warn("[walkthrough] three 셰이더 청크가 바뀌어 구운 재질 패치가 일부 적용되지 않습니다");
  }
  const noHemi = beginChunk.replace(HEMI_IRRADIANCE, "/* baked: 반구광 끔(가구 전용) */");
  const begin =
    direct === "none"
      ? `#undef RE_Direct\n#undef RE_Direct_RectArea\n${noHemi}`
      : `#undef RE_Direct_RectArea\n${noHemi.replace(RECT_AREA_LOOP, `reflectedLight.directDiffuse = vec3( 0.0 ); /* baked: 스폿 난반사는 라이트맵에 있음 */\nreflectedLight.directSpecular *= bakedHighlightGain;\n${RECT_AREA_LOOP}`)}`;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.bakedHighlightGain = highlightGain;
    shader.fragmentShader =
      (direct === "specular" ? "uniform float bakedHighlightGain;\n" : "") +
      shader.fragmentShader.replace("#include <lights_fragment_begin>", begin).replace("#include <lights_fragment_maps>", maps.replace(IBL_DIFFUSE, "/* baked: 환경광 난반사 끔(라이트맵이 대신함) */"));
  };
  material.customProgramCacheKey = () => `walkthrough-baked-${direct}`;
}

function categoryOf(name: string): Category {
  if (name.startsWith("floor_")) return "floor";
  if (name.startsWith("wall_") || name.startsWith("ceiling_")) return "shell";
  if (name.startsWith("lamp_")) return "lamp";
  return "fixture";
}

/** 메시에서 위로 올라가며 manifest 노드 이름을 찾습니다. 여러 재질 노드는 Group 아래 자식 Mesh입니다. */
function nodeName(obj: THREE.Object3D, known: (name: string) => boolean): string | null {
  for (let o: THREE.Object3D | null = obj; o; o = o.parent) if (known(o.name)) return o.name;
  return null;
}

function asStandard(material: THREE.Material): THREE.MeshStandardMaterial | null {
  return (material as THREE.MeshStandardMaterial).isMeshStandardMaterial ? (material as THREE.MeshStandardMaterial) : null;
}

/** 발광 메시의 가장 얇은 축을 법선으로, 소속 가구 중심에서 바깥쪽을 앞면으로 봅니다 */
function emitterOf(mesh: THREE.Mesh, material: THREE.MeshStandardMaterial): PropEmitter {
  const box = new THREE.Box3().setFromObject(mesh);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const axis: "x" | "y" | "z" = size.x <= size.y && size.x <= size.z ? "x" : size.y <= size.z ? "y" : "z";
  const owner = mesh.parent && !(mesh.parent as THREE.Scene).isScene ? mesh.parent : mesh;
  const ownerCenter = new THREE.Box3().setFromObject(owner).getCenter(new THREE.Vector3());
  const normal = new THREE.Vector3();
  normal[axis] = Math.sign(center[axis] - ownerCenter[axis]) || 1;
  const width = axis === "x" ? size.z : size.x;
  const height = axis === "y" ? size.z : size.y;
  return { name: mesh.name, position: center.addScaledVector(normal, 0.006), normal, width: Math.max(width, 0.02), height: Math.max(height, 0.02), color: material.emissive.clone(), base: material.emissiveIntensity };
}

/** 정적 가구 메시를 월드 좌표로 옮겨 재질(과 정점 속성 구성)별로 합칩니다. 원본 노드는 발광면 계산에만 씁니다. */
function mergeByMaterial(root: THREE.Object3D, iso: Isolated): THREE.Group {
  root.updateMatrixWorld(true);
  const buckets = new Map<string, { material: THREE.Material; geometries: THREE.BufferGeometry[] }>();
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || Array.isArray(mesh.material)) return;
    const geometry = mesh.geometry.clone();
    geometry.applyMatrix4(mesh.matrixWorld);
    geometry.morphAttributes = {};
    const signature = Object.keys(geometry.attributes).sort().join(",") + (geometry.index ? ":i" : ":n");
    const key = `${mesh.material.uuid}|${signature}`;
    const bucket = buckets.get(key) ?? { material: mesh.material, geometries: [] };
    bucket.geometries.push(geometry);
    buckets.set(key, bucket);
  });
  const group = new THREE.Group();
  group.name = "props_merged";
  for (const [key, { material, geometries }] of buckets) {
    const merged = geometries.length === 1 ? geometries[0] : mergeGeometries(geometries, false);
    for (const g of geometries) if (g !== merged) g.dispose();
    if (!merged) {
      console.warn("[walkthrough] 가구 합치기 실패:", key);
      continue;
    }
    merged.computeBoundingSphere();
    const mesh = new THREE.Mesh(iso.own(merged), material);
    mesh.name = `props_${material.name || "mat"}`;
    group.add(mesh);
  }
  return group;
}

function enhanceAnisotropy(mat: THREE.MeshStandardMaterial, anisotropy: number): void {
  for (const tex of [mat.map, mat.normalMap, mat.roughnessMap, mat.metalnessMap, mat.emissiveMap, mat.aoMap]) {
    if (tex && tex.anisotropy < anisotropy) {
      tex.anisotropy = anisotropy;
      tex.needsUpdate = true;
    }
  }
}

export function prepareBaked(staticIso: Isolated, propsIso: Isolated | null, manifest: LightmapManifest, textures: THREE.Texture[], anisotropy = 8): BakedParts | null {
  const atlases = Object.keys(manifest.lightmaps).sort();
  const lightmaps: Record<string, THREE.Texture> = {};
  atlases.forEach((atlas, i) => {
    const tex = textures[i];
    const spec = manifest.lightmaps[atlas].three;
    tex.flipY = spec.flipY;
    tex.channel = spec.channel;
    tex.colorSpace = spec.colorSpace === "srgb" ? THREE.SRGBColorSpace : THREE.LinearSRGBColorSpace;
    tex.anisotropy = anisotropy;
    tex.needsUpdate = true;
    lightmaps[atlas] = tex;
  });

  // UV1 확인: manifest 노드가 하나도 없거나 UV1이 빠진 메시가 있으면 고화질을 포기합니다
  const staticNames = new Set([...Object.keys(manifest.meshes), ...manifest.unbaked]);
  let bakedMeshes = 0;
  let missingUv1 = 0;
  staticIso.root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const name = nodeName(mesh, (n) => staticNames.has(n));
    if (name && manifest.meshes[name]) {
      bakedMeshes++;
      if (!mesh.geometry.attributes.uv1) missingUv1++;
    }
  });
  if (bakedMeshes === 0 || missingUv1 > 0) {
    console.warn(`[walkthrough] 라이트맵 노드 ${bakedMeshes}개 중 UV1 없는 메시 ${missingUv1}개: 화이트박스로 표시합니다`);
    return null;
  }

  const clones = new Map<string, THREE.MeshStandardMaterial>();
  const baked: BakedMaterial[] = [];
  const live = new Set<THREE.MeshStandardMaterial>();
  const colliders: THREE.Mesh[] = [];
  const emissive = new Set<string>();
  staticIso.root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.layers.set(STATIC_LAYER);
    const name = nodeName(mesh, (n) => staticNames.has(n)) ?? mesh.name;
    const atlas = manifest.meshes[name];
    const category = categoryOf(name);
    if (/^(wall|col|ceiling)_/.test(name)) colliders.push(mesh);
    const swap = (material: THREE.Material): THREE.Material => {
      const std = asStandard(material);
      if (!std) return material;
      enhanceAnisotropy(std, anisotropy);
      if (std.emissiveIntensity > 0 && std.emissive.getHex() !== 0) emissive.add(std.name);
      if (!atlas) {
        live.add(std);
        return std;
      }
      const key = `${std.uuid}:${atlas}:${category}`;
      let clone = clones.get(key);
      if (!clone) {
        clone = staticIso.own(std.clone());
        clone.name = std.name;
        clone.lightMap = lightmaps[atlas];
        patchBaked(clone, category === "shell" ? "none" : "specular");
        clones.set(key, clone);
        baked.push({ material: clone, atlas, category });
      }
      return clone;
    };
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(swap) : swap(mesh.material);
  });

  let propMeshes = 0;
  const emitters: PropEmitter[] = [];
  const propEmissive = new Map<THREE.MeshStandardMaterial, number>();
  let propsMerged: THREE.Group | null = null;
  if (propsIso) {
    propsIso.root.updateMatrixWorld(true);
    propsIso.root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      propMeshes++;
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        const std = asStandard(material);
        if (!std) continue;
        enhanceAnisotropy(std, anisotropy);
        live.add(std);
        if (std.emissiveIntensity > 0 && std.emissive.getHex() !== 0) {
          emissive.add(std.name);
          if (!propEmissive.has(std)) propEmissive.set(std, std.emissiveIntensity);
          if (!NO_SPILL.has(std.name)) emitters.push(emitterOf(mesh, std));
        }
      }
    });
    propsMerged = mergeByMaterial(propsIso.root, propsIso);
  }
  const dollhouseHidden = manifest.hide_in_dollhouse.map((n) => staticIso.root.getObjectByName(n)).filter((o): o is THREE.Object3D => !!o);
  return {
    baked,
    live: [...live],
    colliders,
    dollhouseHidden,
    lightmaps,
    emitters,
    propEmissive: [...propEmissive].map(([material, base]) => ({ material, base })),
    propsMerged,
    stats: { bakedMeshes, propMeshes, propDrawCalls: propsMerged?.children.length ?? 0, emissive: [...emissive].sort() },
  };
}

export function applyBakedTuning(parts: BakedParts, manifest: LightmapManifest, tuning: Tuning): void {
  const env = { floor: tuning.envFloor, shell: tuning.envShell, fixture: tuning.envFixture, lamp: tuning.envProps };
  for (const { material, atlas, category } of parts.baked) {
    const map = tuning.lightmaps ? parts.lightmaps[atlas] : null;
    if (material.lightMap !== map) {
      material.lightMap = map;
      material.needsUpdate = true;
    }
    material.lightMapIntensity = manifest.lightmaps[atlas].three.lightMapIntensity * tuning.lightmapScale;
    material.envMapIntensity = env[category];
  }
  for (const material of parts.live) material.envMapIntensity = tuning.envProps;
  for (const { material, base } of parts.propEmissive) material.emissiveIntensity = base * tuning.propEmissive;
  highlightGain.value = tuning.highlights;
}
