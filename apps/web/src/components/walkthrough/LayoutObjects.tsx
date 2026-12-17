"use client";

/**
 * "현재 배치 그대로 둘러보기"에서 배치안 시설물·소품(LayoutDoc.objects)을 실제 3D 가구·소품 형상으로 그립니다.
 * 배치 편집기(LayoutScene)와 동일한 PropModels.tsx 프리셋·커스텀 GLB 렌더러를 공유하므로
 * 편집기에서 배치한 의자·테이블·소파·조명·커스텀 GLB가 둘러보기에서도 100% 똑같이 보입니다.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { polygonFurnitureGeometry } from "@/components/three/primitives";
import { CatalogGlbProp, type GlbPlacement } from "@/components/three/CatalogGlbProp";
import { patchWatercolorMaterial, WC_PALETTE } from "@/lib/watercolorMaterial";
import { itemDesigns, isRoomLamp, type Theme } from "../three/roomDesign";
import { designSurface, buildInteriorParts, presetOf, styleOfItem } from "@/components/three/PropModels";
import { isDecor } from "@/components/three/decorGeometry";
import { furnitureLook, isRoundTable } from "@/components/three/furnitureGeometry";
import { surfaceMaps, type Surface } from "@/components/three/interiorSurface";
import { DecorLights } from "@/components/three/DecorLights";
import { ScreenProjection, type ScreenPlayback } from "@/components/three/ScreenProjection";
import { api, type Floor, type LayoutDoc } from "@/lib/api";
import { modelBounds } from "@/lib/plan-geometry";
import { matchCatalogProp, usePropCatalog, type PropCatalogEntry, type PropCatalogIndex } from "@/lib/propCatalog";
import { STATIC_LAYER } from "./types";

type LayoutObject = LayoutDoc["objects"][number];
type ModelGroup = { key: string; entry: PropCatalogEntry; item: LayoutObject; size: [number, number]; placements: GlbPlacement[] };

function toWorld(g: THREE.BufferGeometry, cx: number, cy: number, rotDeg: number): THREE.BufferGeometry {
  if (rotDeg) g.rotateY((rotDeg * Math.PI) / 180);
  g.translate(cx, 0, -cy);
  return g;
}

function geometryPartsOf(item: LayoutObject, theme?:Theme, surface?:Surface): { body: THREE.BufferGeometry; accent: THREE.BufferGeometry | null; glow: THREE.BufferGeometry | null } | null {
  const fp = item.footprint;
  const h = item.model_preset === "dimension_block" || item.model_preset === "woven_rug"
    ? item.height_m : Math.max(item.height_m, 0.03);
  if (fp.shape === "rect" || (fp.shape === "circle" && (isRoundTable(item.model_preset) || (theme && item.model_preset==="banquet_round")))) {
    const { rotation_deg: rot = 0, size } = modelBounds(fp);
    const { body, accent, glow } = buildInteriorParts(presetOf(item), size[0], size[1], h, item.id, theme, surface);
    return {
      body: toWorld(body, fp.center[0], fp.center[1], rot),
      accent: accent ? toWorld(accent, fp.center[0], fp.center[1], rot) : null,
      glow: glow ? toWorld(glow, fp.center[0], fp.center[1], rot) : null,
    };
  }
  if (fp.shape === "circle") {
    const g = new THREE.CylinderGeometry(fp.radius_m, fp.radius_m, h, 32);
    g.translate(fp.center[0], h / 2, -fp.center[1]);
    return { body: g, accent: null, glow: null };
  }
  if (fp.points.length < 3) return null;
  return { body: polygonFurnitureGeometry(fp.points as [number, number][], h), accent: null, glow: null };
}

export function centerOf(item: LayoutObject): [number, number] {
  const fp = item.footprint;
  if (fp.shape === "polygon") return [fp.points.reduce((s, p) => s + p[0], 0) / fp.points.length, fp.points.reduce((s, p) => s + p[1], 0) / fp.points.length];
  return [fp.center[0], fp.center[1]];
}

export function LayoutObjects({ floor, doc, bases, onMeshes, pinnedCatalog, selected, daylight = false, playingScreenId, onStopScreen, activeLights }: ScreenPlayback & {
  daylight?: boolean;
  activeLights?: boolean;
  floor?: Floor;
  doc: LayoutDoc;
  bases?: Record<string, number>;
  onMeshes: (meshes: THREE.Mesh[]) => void;
  pinnedCatalog?: PropCatalogIndex;
  selected?: LayoutObject;
}) {
  const designs=useMemo(()=>itemDesigns(floor,doc),[floor,doc]);
  const catalog = usePropCatalog(pinnedCatalog);

  const { groups, modeledIds } = useMemo(() => {
    const groups = new Map<string, ModelGroup>();
    const modeledIds = new Set<string>();
    const repeat = doc.objects?.some(item => item.repeat_position);
    for (const item of doc.objects ?? []) {
      if (item.footprint.shape === "polygon") continue;
      const design=designs.get(item.id);
      if (!item.model_asset_id && (furnitureLook(presetOf(item),design?.style,item.furniture_design) || (design && isRoomLamp(item)))) continue;
      const fp = modelBounds(item.footprint);
      const entry = pinnedCatalog ? pinnedCatalog.byObjectId.get(item.id) : item.model_asset_id
        ? {id: item.model_asset_id, label: item.label, glb: api.assetUrl(item.model_asset_id)}
        : matchCatalogProp(catalog, {
        objectId: item.id, sourceId: item.repeat_position?.source_id,
        preset: item.model_preset,
        type: item.footprint.shape === "rect" ? item.type : null,
      });
      if (!entry) continue;
      const key = repeat ? JSON.stringify([entry.id, entry.glb, item.color, fp.size, item.height_m, item.footprint.shape]) : item.id;
      const group = groups.get(key) ?? {key, entry, item, size: fp.size as [number, number], placements: [] as GlbPlacement[]};
      group.placements.push({x: fp.center[0], y: bases?.[item.id] ?? 0, z: -fp.center[1], yaw: (fp.rotation_deg ?? 0) * Math.PI / 180});
      groups.set(key, group);
      modeledIds.add(item.id);
    }
    return { groups: [...groups.values()], modeledIds };
  }, [doc, catalog, pinnedCatalog, bases, designs]);
  const customMap = useRef<Map<string, THREE.Mesh[]>>(new Map());

  const built = useMemo(() => {
    const materials: THREE.Material[] = [];
    const meshes: THREE.Mesh[] = [];
    const colliderMeshes: THREE.Mesh[] = [];
    const finishes: { mesh: THREE.Mesh; original: THREE.Material; wash: THREE.Material }[] = [];
    const lines: THREE.LineSegments[] = [];
    const edgeMat = new THREE.LineBasicMaterial({ color: "#e5a95d", transparent: true, opacity: 0.35 });
    const inkMat = new THREE.LineBasicMaterial({ color: WC_PALETTE.inkLine });
    materials.push(edgeMat, inkMat);
    const washDecor = (mesh: THREE.Mesh, original: THREE.MeshStandardMaterial) => {
      const wash = patchWatercolorMaterial(original.clone(), { inkRim: .21, washNoise: .08 });
      materials.push(wash);
      finishes.push({ mesh, original, wash });
    };

    for (const item of doc.objects ?? []) {
      if (modeledIds.has(item.id)) {
        continue;
      }

      const design=designs.get(item.id);
      const style = styleOfItem(item,design);
      const {theme,frame=style}=style;
      const surface = item.footprint.shape === "rect" || (item.footprint.shape === "circle" && (isRoundTable(item.model_preset) || (theme && item.model_preset==="banquet_round")))
        ? designSurface(presetOf(item),style) : undefined;
      const parts = geometryPartsOf(item,theme,surface);
      if (!parts) continue;
      const base = bases?.[item.id] ?? item.mount_offset_m ?? 0;
      if (base) {
        parts.body.translate(0, base, 0);
        parts.accent?.translate(0, base, 0);
        parts.glow?.translate(0, base, 0);
      }
      const decor = !!theme || item.footprint.shape === "rect" && (isDecor(presetOf(item)) || item.model_preset === "plant_indoor");
      const maps = surface ? surfaceMaps(surface) : undefined;
      const weave = item.model_preset === "woven_rug" ? maps : undefined;
      const isFloorZone = item.blocks_walking === false && item.height_m <= 0.05 && !decor;
      const collider = !isFloorZone && item.model_preset !== "woven_rug";
      const bodyMat = new THREE.MeshStandardMaterial({
        ...maps,
        color: style.body,
        side: item.model_preset === "linen_curtain" ? THREE.DoubleSide : THREE.FrontSide,
        roughness: style.roughness,
        metalness: style.metalness,
        transparent: isFloorZone,
        opacity: isFloorZone ? 0.38 : 1,
      });
      materials.push(bodyMat);
      const dimensionModel = item.model_preset === "dimension_block";
      const bodyMesh = new THREE.Mesh(parts.body, bodyMat);
      if (decor || maps) washDecor(bodyMesh, bodyMat);
      else if (dimensionModel || item.footprint.shape !== "rect") {
        const wash = patchWatercolorMaterial(bodyMat.clone());
        materials.push(wash);
        finishes.push({ mesh: bodyMesh, original: bodyMat, wash });
      }
      bodyMesh.name = `layout_${item.id}`;
      bodyMesh.layers.set(STATIC_LAYER);
      meshes.push(bodyMesh);
      if (collider) colliderMeshes.push(bodyMesh);

      if (parts.accent) {
        const accentMat = new THREE.MeshStandardMaterial({
          ...weave,
          color: style.accent,
          roughness: Math.max(0.25, frame.roughness - 0.1),
          metalness: Math.min(0.65, frame.metalness + 0.15),
        });
        materials.push(accentMat);
        const accentMesh = new THREE.Mesh(parts.accent, accentMat);
        if (decor || maps) washDecor(accentMesh, accentMat);
        accentMesh.name = `layout_${item.id}_accent`;
        accentMesh.layers.set(STATIC_LAYER);
        meshes.push(accentMesh);
        if (collider) colliderMeshes.push(accentMesh);
      }

      if (parts.glow) {
        const glowMat = new THREE.MeshStandardMaterial({
          ...weave,
          color: style.glowColor ?? "#ffe0b2",
          emissive: style.glowColor ?? "#ffe0b2",
          emissiveIntensity: style.glowIntensity ?? 1.2,
          roughness: style.glowIntensity === 0 ? .9 : .25,
        });
        materials.push(glowMat);
        const glowMesh = new THREE.Mesh(parts.glow, glowMat);
        if (decor) washDecor(glowMesh, glowMat);
        glowMesh.name = `layout_${item.id}_glow`;
        glowMesh.layers.set(STATIC_LAYER);
        meshes.push(glowMesh);
      }

      if (dimensionModel || isFloorZone || (item.footprint.shape !== "rect" && !maps)) {
        const outline = new THREE.LineSegments(new THREE.EdgesGeometry(parts.body, 30), isFloorZone ? edgeMat : inkMat);
        outline.layers.set(STATIC_LAYER);
        outline.raycast = () => {};
        lines.push(outline);
      }

    }

    const group = new THREE.Group();
    for (const mesh of meshes) mesh.receiveShadow = true;
    for (const mesh of colliderMeshes) mesh.castShadow = true;
    group.name = "layout_objects";
    if (meshes.length) group.add(...meshes, ...lines);
    return { group, meshes, colliderMeshes, lines, materials, finishes };
  }, [doc, modeledIds, bases, designs]);

  // Keep geometry, placement transforms and collision references stable across light changes.
  useLayoutEffect(() => {
    for (const { mesh, original, wash } of built.finishes) mesh.material = daylight ? original : wash;
    for (const line of built.lines) line.visible = !daylight;
  }, [built, daylight]);

  const emitAll = useCallback(() => {
    const customMeshes = [...customMap.current.values()].flat();
    onMeshes([...built.colliderMeshes, ...customMeshes]);
  }, [built.colliderMeshes, onMeshes]);

  const meshListeners = useMemo(() => {
    return new Map(groups.map(({ key: id }) => [id, (meshes: THREE.Mesh[]) => {
      if (meshes.length) customMap.current.set(id, meshes);
      else customMap.current.delete(id);
      emitAll();
    }]));
  }, [groups, emitAll]);

  useEffect(() => {
    emitAll();
    return () => {
      onMeshes([]);
      for (const m of built.meshes) m.geometry.dispose();
      for (const l of built.lines) l.geometry.dispose();
      for (const mat of built.materials) mat.dispose();
    };
  }, [built, emitAll, onMeshes]);

  const marker = selected ? centerOf(selected) : null;
  const screen = playingScreenId && doc.objects?.find(o => o.id === playingScreenId);
  return (
    <>
      {built.meshes.length > 0 && <primitive object={built.group} />}
      <DecorLights floor={floor} doc={doc} bases={bases} active={activeLights} />
      {screen && screen.footprint.shape === "rect" && (
        <group position={[screen.footprint.center[0], bases?.[screen.id] ?? 0, -screen.footprint.center[1]]}
          rotation-y={THREE.MathUtils.degToRad(screen.footprint.rotation_deg ?? 0)}>
          <ScreenProjection item={screen} footprint={screen.footprint} onStopScreen={onStopScreen} />
        </group>
      )}
      {selected && marker && (
        <mesh position={[marker[0], (bases?.[selected.id] ?? 0) + selected.height_m + 0.04, -marker[1]]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[0.09, 0.14, 24]} />
          <meshBasicMaterial color="#2d6451" side={THREE.DoubleSide} />
        </mesh>
      )}
      {groups.map(({ key, item, size, entry, placements }) => {
        const single = placements.length === 1 ? placements[0] : null;
        const [w, d] = size;
        const h = Math.max(item.height_m, .03);
        return (
          <group key={key} position={single ? [single.x, single.y ?? 0, single.z] : undefined} rotation-y={single?.yaw ?? 0}>
            <CatalogGlbProp
              watercolor={!daylight}
              entry={entry}
              size={size}
              height={item.height_m}
              tint={item.color}
              layer={STATIC_LAYER}
              placements={single ? undefined : placements}
              onMeshes={meshListeners.get(key)}
              fallback={<>{placements.map((p, index) =>
                <mesh key={index} position={single ? [0, h / 2, 0] : [p.x, (p.y ?? 0) + h / 2, p.z]} rotation-y={single ? 0 : p.yaw} layers={STATIC_LAYER}>
                  {item.footprint.shape === "circle"
                    ? <cylinderGeometry args={[w / 2, w / 2, h, 32]} />
                    : <boxGeometry args={[w, h, d]} />}
                  <meshStandardMaterial color={item.color ?? "#9c6d45"} roughness={0.65} />
                </mesh>)}</>}
            />
          </group>
        );
      })}
    </>
  );
}
