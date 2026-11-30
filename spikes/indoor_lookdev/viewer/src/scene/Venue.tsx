/**
 * room_static.glb(라이트맵) + room_props.glb(실시간 보정) 불러오기와 재질 바인딩.
 *
 * 이중 조명을 막는 규칙
 * - 구운 정적 메시(manifest.meshes): lightMap(UV1)만 난반사로 쓰고, 셰이더에서 실시간 직접광 난반사와
 *   환경광 난반사(getIBLIrradiance)를 뺍니다. 환경광(PMREM)은 반사(스페큘러)로만 들어갑니다.
 *   반구광(가구 채움광)도 뺍니다. 벽·천장은 실시간 스폿을 통째로 끄고, 바닥·시설은 핵심 스폿의 반사 하이라이트만 받습니다.
 *   → 장면의 스폿·반구광·환경광을 아무리 바꿔도 구운 그림자와 난반사 명암은 그대로입니다.
 * - 가구(room_props)와 굽지 않은 조명 기구(lamp_fixtures): 환경광 난반사+반사, 핵심 스폿, 반구광을 받습니다.
 * - 가구 발광면(네온·다트)의 번짐은 광원이 아니라 Lighting.tsx의 가산 글로우 평면입니다.
 * - 정적 메시는 레이어 1에 둡니다(접촉 그림자는 레이어 0인 가구만 찍음). 카메라는 레이어 0·1을 모두 봅니다.
 */

import { useLoader, useThree } from '@react-three/fiber'
import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

import type { SiteData } from '../data.ts'
import type { Tuning } from '../tuning.ts'

export const STATIC_LAYER = 1

type Category = 'floor' | 'shell' | 'fixture' | 'lamp'

interface BakedMaterial {
  material: THREE.MeshStandardMaterial
  atlas: string
  category: Category
  baseRoughness: number
}

/** 가구 발광면(네온·화면·다트) 하나의 위치·크기·색. 베이크 때 가구를 숨겨 이 빛은 라이트맵에 없어 글로우 평면으로 채웁니다 */
export interface PropEmitter {
  name: string
  position: THREE.Vector3
  normal: THREE.Vector3
  width: number
  height: number
  color: THREE.Color
  /** GLB의 emissiveIntensity(= KHR_materials_emissive_strength). 글로우 세기 계산에 씁니다 */
  base: number
}

export interface VenueParts {
  baked: BakedMaterial[]
  live: THREE.MeshStandardMaterial[]
  colliders: THREE.Mesh[]
  dollhouseHidden: THREE.Object3D[]
  lightmaps: Record<string, THREE.Texture>
  emitters: PropEmitter[]
  propEmissive: { material: THREE.MeshStandardMaterial; base: number }[]
  /** 움직이지 않는 가구를 재질별로 합친 그룹(가구 드로우콜 118 → 재질 수) */
  propsMerged: THREE.Group
  stats: { bakedMeshes: number; propMeshes: number; propDrawCalls: number; emissive: string[] }
}

/**
 * 가구 메시를 월드 좌표로 옮겨 재질(과 정점 속성 구성)별로 하나씩 합칩니다. 가구는 정적이라 합쳐도 동작이 같고,
 * 드로우콜 오버헤드(ANGLE/D3D11에서 특히 큼)가 크게 줄어듭니다. 원본 장면은 발광면 위치 계산에만 씁니다.
 */
function mergeByMaterial(root: THREE.Object3D): THREE.Group {
  root.updateMatrixWorld(true)
  const buckets = new Map<string, { material: THREE.Material; geometries: THREE.BufferGeometry[] }>()
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh
    if (!mesh.isMesh || Array.isArray(mesh.material)) return
    const geometry = mesh.geometry.clone()
    geometry.applyMatrix4(mesh.matrixWorld)
    geometry.morphAttributes = {}
    const signature = Object.keys(geometry.attributes).sort().join(',') + (geometry.index ? ':i' : ':n')
    const key = `${mesh.material.uuid}|${signature}`
    const bucket = buckets.get(key) ?? { material: mesh.material, geometries: [] }
    bucket.geometries.push(geometry)
    buckets.set(key, bucket)
  })
  const group = new THREE.Group()
  group.name = 'props_merged'
  for (const [key, { material, geometries }] of buckets) {
    const merged = geometries.length === 1 ? geometries[0] : mergeGeometries(geometries, false)
    if (!merged) {
      console.warn('[viewer] 가구 합치기 실패, 원본 유지:', key)
      continue
    }
    merged.computeBoundingSphere()
    const mesh = new THREE.Mesh(merged, material)
    mesh.name = `props_${material.name || 'mat'}`
    group.add(mesh)
  }
  return group
}

/** 샹들리에 촛불은 샹들리에 조명(light_chandelier)이 이미 라이트맵에 들어 있어 면광원을 만들지 않습니다 */
const NO_SPILL = new Set(['prop_flame'])

/** 발광 메시의 가장 얇은 축을 법선으로, 소속 가구 중심에서 바깥쪽을 앞면으로 봅니다 */
function emitterOf(mesh: THREE.Mesh, material: THREE.MeshStandardMaterial): PropEmitter {
  const box = new THREE.Box3().setFromObject(mesh)
  const size = box.getSize(new THREE.Vector3())
  const center = box.getCenter(new THREE.Vector3())
  const axis: 'x' | 'y' | 'z' = size.x <= size.y && size.x <= size.z ? 'x' : size.y <= size.z ? 'y' : 'z'
  const owner = mesh.parent && !(mesh.parent as THREE.Scene).isScene ? mesh.parent : mesh
  const ownerCenter = new THREE.Box3().setFromObject(owner).getCenter(new THREE.Vector3())
  const normal = new THREE.Vector3()
  normal[axis] = Math.sign(center[axis] - ownerCenter[axis]) || 1
  const width = axis === 'x' ? size.z : size.x
  const height = axis === 'y' ? size.z : size.y
  return { name: mesh.name, position: center.addScaledVector(normal, 0.006), normal, width: Math.max(width, 0.02), height: Math.max(height, 0.02), color: material.emissive.clone(), base: material.emissiveIntensity }
}

const IBL_DIFFUSE = 'iblIrradiance += getIBLIrradiance( geometryNormal );'
const RECT_AREA_LOOP = '#if ( NUM_RECT_AREA_LIGHTS > 0 ) && defined( RE_Direct_RectArea )'
const HEMI_IRRADIANCE = 'irradiance += getHemisphereLightIrradiance( hemisphereLights[ i ], geometryNormal );'
/** 바닥·시설 하이라이트 세기(모든 구운 재질이 같은 uniform 객체를 공유) */
const highlightGain = { value: 1 }

/**
 * 구운 메시용 셰이더 수정. 난반사는 라이트맵만 씁니다(환경광 난반사·실시간 직접광 난반사 끔).
 * - 'none': 실시간 직접광을 통째로 끔(벽·천장). 환경광 반사만 남음
 * - 'specular': 실시간 스폿의 반사(하이라이트)만 남기고 직접광 난반사는 0(바닥·시설). Cycles 광택 바닥의 조명 맺힘을 흉내 냄
 * 두 경우 모두 반구광 난반사는 뺍니다.
 */
function patchBaked(material: THREE.MeshStandardMaterial, direct: 'none' | 'specular'): void {
  const maps = THREE.ShaderChunk.lights_fragment_maps
  const beginChunk = THREE.ShaderChunk.lights_fragment_begin
  if (!maps.includes(IBL_DIFFUSE) || !beginChunk.includes(RECT_AREA_LOOP) || !beginChunk.includes(HEMI_IRRADIANCE)) console.warn('[viewer] three 셰이더 청크가 바뀌어 구운 재질 패치가 일부 적용되지 않습니다')
  // 반구광(가구 채움광)은 구운 메시에 닿지 않게 뺍니다. 스폿은 'none'이면 통째로, 'specular'면 난반사만 0
  const noHemi = beginChunk.replace(HEMI_IRRADIANCE, '/* baked: 반구광 끔(가구 전용) */')
  const begin =
    direct === 'none'
      ? `#undef RE_Direct\n#undef RE_Direct_RectArea\n${noHemi}`
      : `#undef RE_Direct_RectArea\n${noHemi.replace(RECT_AREA_LOOP, `reflectedLight.directDiffuse = vec3( 0.0 ); /* baked: 스폿 난반사는 라이트맵에 있음 */\nreflectedLight.directSpecular *= bakedHighlightGain;\n${RECT_AREA_LOOP}`)}`
  material.onBeforeCompile = (shader) => {
    shader.uniforms.bakedHighlightGain = highlightGain
    shader.fragmentShader = (direct === 'specular' ? 'uniform float bakedHighlightGain;\n' : '') + shader.fragmentShader
      .replace('#include <lights_fragment_begin>', begin)
      .replace('#include <lights_fragment_maps>', maps.replace(IBL_DIFFUSE, '/* baked: 환경광 난반사 끔(라이트맵이 대신함) */'))
  }
  material.customProgramCacheKey = () => `indoor-lookdev-baked-${direct}`
}

function categoryOf(name: string): Category {
  if (name.startsWith('floor_')) return 'floor'
  if (name.startsWith('wall_') || name.startsWith('ceiling_')) return 'shell'
  if (name.startsWith('lamp_')) return 'lamp'
  return 'fixture'
}

/** 메시에서 위로 올라가며 이름이 있는 정적 노드(manifest 이름)를 찾습니다. 여러 재질 노드는 Group 아래 자식 Mesh입니다. */
function nodeName(obj: THREE.Object3D, known: (name: string) => boolean): string | null {
  for (let o: THREE.Object3D | null = obj; o; o = o.parent) if (known(o.name)) return o.name
  return null
}

function asStandard(material: THREE.Material): THREE.MeshStandardMaterial | null {
  return (material as THREE.MeshStandardMaterial).isMeshStandardMaterial ? (material as THREE.MeshStandardMaterial) : null
}

function enhanceAnisotropy(mat: THREE.MeshStandardMaterial, anisotropy: number): void {
  const maps = [mat.map, mat.normalMap, mat.roughnessMap, mat.metalnessMap, mat.emissiveMap, mat.aoMap]
  for (const tex of maps) {
    if (tex && tex.anisotropy < anisotropy) {
      tex.anisotropy = anisotropy
      tex.needsUpdate = true
    }
  }
}

function prepare(staticScene: THREE.Group, propsScene: THREE.Group, data: SiteData, textures: THREE.Texture[], anisotropy: number): VenueParts {
  const cached = staticScene.userData.venueParts as VenueParts | undefined
  if (cached) return cached
  const { manifest } = data
  const atlases = Object.keys(manifest.lightmaps).sort()
  const lightmaps: Record<string, THREE.Texture> = {}
  atlases.forEach((atlas, i) => {
    const tex = textures[i]
    const spec = manifest.lightmaps[atlas].three
    tex.flipY = spec.flipY
    tex.channel = spec.channel
    tex.colorSpace = spec.colorSpace === 'srgb' ? THREE.SRGBColorSpace : THREE.LinearSRGBColorSpace
    tex.anisotropy = anisotropy
    tex.needsUpdate = true
    lightmaps[atlas] = tex
  })
  const staticNames = new Set([...Object.keys(manifest.meshes), ...manifest.unbaked])
  const clones = new Map<string, THREE.MeshStandardMaterial>()
  const baked: BakedMaterial[] = []
  const live = new Set<THREE.MeshStandardMaterial>()
  const colliders: THREE.Mesh[] = []
  const emissive = new Set<string>()
  let bakedMeshes = 0
  staticScene.traverse((obj) => {
    const mesh = obj as THREE.Mesh
    if (!mesh.isMesh) return
    mesh.layers.set(STATIC_LAYER)
    const name = nodeName(mesh, (n) => staticNames.has(n)) ?? mesh.name
    const atlas = manifest.meshes[name]
    const category = categoryOf(name)
    if (/^(wall|col|ceiling)_/.test(name)) colliders.push(mesh)
    const swap = (material: THREE.Material): THREE.Material => {
      const std = asStandard(material)
      if (!std) return material
      enhanceAnisotropy(std, anisotropy)
      if (std.emissiveIntensity > 0 && std.emissive.getHex() !== 0) emissive.add(std.name)
      if (!atlas) {
        live.add(std)
        return std
      }
      const key = `${std.uuid}:${atlas}:${category}`
      let clone = clones.get(key)
      if (!clone) {
        clone = std.clone()
        clone.name = std.name
        clone.lightMap = lightmaps[atlas]
        patchBaked(clone, category === 'shell' ? 'none' : 'specular')
        clones.set(key, clone)
        baked.push({ material: clone, atlas, category, baseRoughness: clone.roughness })
      }
      return clone
    }
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(swap) : swap(mesh.material)
    if (atlas) bakedMeshes++
  })
  let propMeshes = 0
  const emitters: PropEmitter[] = []
  const propEmissive = new Map<THREE.MeshStandardMaterial, number>()
  propsScene.updateMatrixWorld(true)
  propsScene.traverse((obj) => {
    const mesh = obj as THREE.Mesh
    if (!mesh.isMesh) return
    propMeshes++
    for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      const std = asStandard(material)
      if (!std) continue
      enhanceAnisotropy(std, anisotropy)
      live.add(std)
      if (std.emissiveIntensity > 0 && std.emissive.getHex() !== 0) {
        emissive.add(std.name)
        if (!propEmissive.has(std)) propEmissive.set(std, std.emissiveIntensity)
        if (!NO_SPILL.has(std.name)) emitters.push(emitterOf(mesh, std))
      }
    }
  })
  const dollhouseHidden = manifest.hide_in_dollhouse.map((n) => staticScene.getObjectByName(n)).filter((o): o is THREE.Object3D => !!o)
  const propsMerged = mergeByMaterial(propsScene)
  const parts: VenueParts = {
    baked,
    live: [...live],
    colliders,
    dollhouseHidden,
    lightmaps,
    emitters,
    propEmissive: [...propEmissive].map(([material, base]) => ({ material, base })),
    propsMerged,
    stats: { bakedMeshes, propMeshes, propDrawCalls: propsMerged.children.length, emissive: [...emissive].sort() },
  }
  staticScene.userData.venueParts = parts
  return parts
}

interface VenueProps {
  data: SiteData
  tuning: Tuning
  dollhouse: boolean
  onParts: (parts: VenueParts) => void
}

export function Venue({ data, tuning, dollhouse, onParts }: VenueProps) {
  const gl = useThree((s) => s.gl)
  const anisotropy = Math.min(gl.capabilities.getMaxAnisotropy(), 16)
  const { base, manifest } = data
  const staticGltf = useLoader(GLTFLoader, `${base}${manifest.glb.static}`)
  const propsGltf = useLoader(GLTFLoader, `${base}${manifest.glb.props}`)
  const urls = useMemo(
    () =>
      Object.keys(manifest.lightmaps)
        .sort()
        .map((atlas) => `${base}${manifest.lightmaps[atlas].file}`),
    [base, manifest],
  )
  const textures = useLoader(THREE.TextureLoader, urls)
  const parts = useMemo(() => prepare(staticGltf.scene, propsGltf.scene, data, textures, anisotropy), [staticGltf, propsGltf, data, textures, anisotropy])

  useEffect(() => onParts(parts), [parts, onParts])

  useEffect(() => {
    const env = { floor: tuning.envFloor, shell: tuning.envShell, fixture: tuning.envFixture, lamp: tuning.envProps }
    const gloss = tuning.quality === 'high' ? tuning.floorGloss : 0
    for (const { material, atlas, category, baseRoughness } of parts.baked) {
      const map = tuning.lightmaps ? parts.lightmaps[atlas] : null
      if (material.lightMap !== map) {
        material.lightMap = map
        material.needsUpdate = true
      }
      material.lightMapIntensity = manifest.lightmaps[atlas].three.lightMapIntensity * tuning.lightmapScale
      material.envMapIntensity = env[category]
      if (category === 'floor') {
        material.roughness = THREE.MathUtils.clamp(baseRoughness * (1 - gloss * 0.42), 0.16, 1.0)
      }
    }
    for (const material of parts.live) material.envMapIntensity = tuning.envProps
    for (const { material, base } of parts.propEmissive) material.emissiveIntensity = base * tuning.propEmissive
    highlightGain.value = tuning.highlights
  }, [parts, manifest, tuning.quality, tuning.lightmaps, tuning.lightmapScale, tuning.envFloor, tuning.floorGloss, tuning.envShell, tuning.envFixture, tuning.envProps, tuning.highlights, tuning.propEmissive])

  useEffect(() => {
    for (const obj of parts.dollhouseHidden) obj.visible = !dollhouse
  }, [parts, dollhouse])

  return (
    <>
      <primitive object={staticGltf.scene} />
      <primitive object={parts.propsMerged} />
    </>
  )
}
