"use client";

/**
 * "현재 배치 그대로 둘러보기"에서 배치안 시설물·소품(LayoutDoc.objects)을 실제 3D 가구·소품 형상으로 그립니다.
 * 배치 편집기(LayoutScene)와 동일한 PropModels.tsx 프리셋·커스텀 GLB 렌더러를 공유하므로
 * 편집기에서 배치한 의자·테이블·소파·조명·커스텀 GLB가 둘러보기에서도 100% 똑같이 보입니다.
 */

import { useCallback, useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { CatalogGlbProp } from "@/components/three/CatalogGlbProp";
import { CustomGlbProp, buildPropParts, presetOf, styleOfItem } from "@/components/three/PropModels";
import type { LayoutDoc, RectFootprint } from "@/lib/api";
import { matchCatalogProp, usePropCatalog, type PropCatalogEntry } from "@/lib/propCatalog";
import { FONT_STACK, token } from "@/lib/tokens";
import { STATIC_LAYER } from "./types";

type LayoutObject = LayoutDoc["objects"][number];

function toWorld(g: THREE.BufferGeometry, cx: number, cy: number, rotDeg: number): THREE.BufferGeometry {
  if (rotDeg) g.rotateY((rotDeg * Math.PI) / 180);
  g.translate(cx, 0, -cy);
  return g;
}

function geometryPartsOf(item: LayoutObject): { body: THREE.BufferGeometry; accent: THREE.BufferGeometry | null; glow: THREE.BufferGeometry | null } | null {
  const fp = item.footprint;
  const h = Math.max(item.height_m, 0.03);
  if (fp.shape === "rect") {
    const rot = fp.rotation_deg ?? 0;
    const { body, accent, glow } = buildPropParts(presetOf(item), fp.size[0], fp.size[1], h);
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
  const shape = new THREE.Shape(fp.points.map(([x, y]) => new THREE.Vector2(x, y)));
  const g = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false });
  g.rotateX(-Math.PI / 2);
  return { body: g, accent: null, glow: null };
}

function centerOf(item: LayoutObject): [number, number] {
  const fp = item.footprint;
  if (fp.shape === "polygon") return [fp.points.reduce((s, p) => s + p[0], 0) / fp.points.length, fp.points.reduce((s, p) => s + p[1], 0) / fp.points.length];
  return [fp.center[0], fp.center[1]];
}

function labelTexture(text: string): { texture: THREE.Texture; aspect: number } {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) throw new Error("2D 캔버스를 만들 수 없습니다");
  const font = `600 42px ${FONT_STACK}`;
  context.font = font;
  canvas.width = Math.ceil(context.measureText(text).width) + 56;
  canvas.height = 74;
  context.font = font;
  context.globalAlpha = 0.86;
  context.fillStyle = token("gray-900") || "#161412";
  context.beginPath();
  context.roundRect(0, 0, canvas.width, canvas.height, 14);
  context.fill();
  context.strokeStyle = "rgba(229, 169, 93, 0.55)";
  context.lineWidth = 3;
  context.stroke();
  context.globalAlpha = 1;
  context.fillStyle = token("gray-0") || "#f5efe6";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(text, canvas.width / 2, canvas.height / 2 + 2);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return { texture, aspect: canvas.width / canvas.height };
}

export function LayoutObjects({ doc, onMeshes }: { doc: LayoutDoc; onMeshes: (meshes: THREE.Mesh[]) => void }) {
  const catalog = usePropCatalog();

  const { customItems, catalogItems, catalogIds } = useMemo(() => {
    const custom: LayoutObject[] = [];
    const cat: { item: LayoutObject; entry: PropCatalogEntry }[] = [];
    const catIdSet = new Set<string>();
    for (const item of doc.objects ?? []) {
      if (item.footprint.shape !== "rect") continue;
      if (item.model_asset_id) {
        custom.push(item);
        continue;
      }
      const matched = matchCatalogProp(catalog, {
        objectId: item.id,
        preset: item.model_preset,
        type: item.type,
      });
      if (matched) {
        cat.push({ item, entry: matched });
        catIdSet.add(item.id);
      }
    }
    return { customItems: custom, catalogItems: cat, catalogIds: catIdSet };
  }, [doc, catalog]);
  const customMap = useRef<Map<string, THREE.Mesh[]>>(new Map());

  const built = useMemo(() => {
    const materials: THREE.Material[] = [];
    const meshes: THREE.Mesh[] = [];
    const colliderMeshes: THREE.Mesh[] = [];
    const lines: THREE.LineSegments[] = [];
    const sprites: THREE.Sprite[] = [];
    const edgeMat = new THREE.LineBasicMaterial({ color: "#e5a95d", transparent: true, opacity: 0.35 });
    materials.push(edgeMat);

    for (const item of doc.objects ?? []) {
      if ((item.model_asset_id || catalogIds.has(item.id)) && item.footprint.shape === "rect") {
        // 커스텀·카탈로그 GLB 모델은 아래 JSX에서 개별 렌더하되 라벨 스프라이트만 여기서 만듭니다.
        if (item.label) {
          const { texture, aspect } = labelTexture(item.label);
          const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: true, depthWrite: false }));
          const [cx, cy] = centerOf(item);
          sprite.position.set(cx, Math.max(item.height_m, 0.3) + 0.42, -cy);
          sprite.scale.set(aspect * 0.34, 0.34, 1);
          sprite.layers.set(STATIC_LAYER);
          sprite.renderOrder = 3;
          sprites.push(sprite);
        }
        continue;
      }

      const parts = geometryPartsOf(item);
      if (!parts) continue;
      const style = styleOfItem(item);
      const isFloorZone = item.blocks_walking === false && item.height_m <= 0.05;
      const bodyMat = new THREE.MeshStandardMaterial({
        color: style.body,
        roughness: style.roughness,
        metalness: style.metalness,
        transparent: isFloorZone,
        opacity: isFloorZone ? 0.38 : 1,
      });
      materials.push(bodyMat);

      const bodyMesh = new THREE.Mesh(parts.body, bodyMat);
      bodyMesh.name = `layout_${item.id}`;
      bodyMesh.layers.set(STATIC_LAYER);
      meshes.push(bodyMesh);
      if (!isFloorZone) colliderMeshes.push(bodyMesh);

      if (parts.accent) {
        const accentMat = new THREE.MeshStandardMaterial({
          color: style.accent,
          roughness: Math.max(0.25, style.roughness - 0.1),
          metalness: Math.min(0.65, style.metalness + 0.15),
        });
        materials.push(accentMat);
        const accentMesh = new THREE.Mesh(parts.accent, accentMat);
        accentMesh.name = `layout_${item.id}_accent`;
        accentMesh.layers.set(STATIC_LAYER);
        meshes.push(accentMesh);
        if (!isFloorZone) colliderMeshes.push(accentMesh);
      }

      if (parts.glow) {
        const glowMat = new THREE.MeshStandardMaterial({
          color: style.glowColor ?? "#ffe0b2",
          emissive: style.glowColor ?? "#ffe0b2",
          emissiveIntensity: style.glowIntensity ?? 1.2,
          roughness: 0.25,
        });
        materials.push(glowMat);
        const glowMesh = new THREE.Mesh(parts.glow, glowMat);
        glowMesh.name = `layout_${item.id}_glow`;
        glowMesh.layers.set(STATIC_LAYER);
        meshes.push(glowMesh);
      }

      if (isFloorZone) {
        const outline = new THREE.LineSegments(new THREE.EdgesGeometry(parts.body, 30), edgeMat);
        outline.layers.set(STATIC_LAYER);
        outline.raycast = () => {};
        lines.push(outline);
      }

      if (item.label) {
        const { texture, aspect } = labelTexture(item.label);
        const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: true, depthWrite: false }));
        const [cx, cy] = centerOf(item);
        sprite.position.set(cx, Math.max(item.height_m, 0.3) + 0.42, -cy);
        sprite.scale.set(aspect * 0.34, 0.34, 1);
        sprite.layers.set(STATIC_LAYER);
        sprite.renderOrder = 3;
        sprites.push(sprite);
      }
    }

    const group = new THREE.Group();
    group.name = "layout_objects";
    group.add(...meshes, ...lines, ...sprites);
    return { group, meshes, colliderMeshes, lines, sprites, materials };
  }, [doc, catalogIds]);

  const emitAll = useCallback(() => {
    const customMeshes = [...customMap.current.values()].flat();
    onMeshes([...built.colliderMeshes, ...customMeshes]);
  }, [built.colliderMeshes, onMeshes]);

  useEffect(() => {
    emitAll();
    return () => {
      onMeshes([]);
      for (const m of built.meshes) m.geometry.dispose();
      for (const l of built.lines) l.geometry.dispose();
      for (const s of built.sprites) {
        s.material.map?.dispose();
        s.material.dispose();
      }
      for (const mat of built.materials) mat.dispose();
    };
  }, [built, emitAll, onMeshes]);

  return (
    <>
      {(built.meshes.length > 0 || built.sprites.length > 0) && <primitive object={built.group} />}
      {customItems.map((item) => {
        const fp = item.footprint as RectFootprint;
        const [cx, cy] = fp.center as [number, number];
        const [w, d] = fp.size as [number, number];
        return (
          <group key={item.id} position={[cx, 0, -cy]} rotation={[0, ((fp.rotation_deg ?? 0) * Math.PI) / 180, 0]}>
            <CustomGlbProp
              assetId={item.model_asset_id!}
              size={[w, d]}
              height={Math.max(item.height_m, 0.05)}
              tint={item.color}
              layer={STATIC_LAYER}
              onMeshes={(ms) => {
                if (ms.length) customMap.current.set(item.id, ms);
                else customMap.current.delete(item.id);
                emitAll();
              }}
            />
          </group>
        );
      })}
      {catalogItems.map(({ item, entry }) => {
        const fp = item.footprint as RectFootprint;
        const [cx, cy] = fp.center as [number, number];
        const [w, d] = fp.size as [number, number];
        return (
          <group key={`cat_${item.id}`} position={[cx, 0, -cy]} rotation={[0, ((fp.rotation_deg ?? 0) * Math.PI) / 180, 0]}>
            <CatalogGlbProp
              entry={entry}
              size={[w, d]}
              height={Math.max(item.height_m, 0.05)}
              tint={item.color}
              watercolor={false}
              layer={STATIC_LAYER}
              onMeshes={(ms) => {
                if (ms.length) customMap.current.set(`cat_${item.id}`, ms);
                else customMap.current.delete(`cat_${item.id}`);
                emitAll();
              }}
              fallback={
                <mesh position={[0, Math.max(item.height_m, 0.1) / 2, 0]} layers={STATIC_LAYER}>
                  <boxGeometry args={[w, Math.max(item.height_m, 0.1), d]} />
                  <meshStandardMaterial color={item.color ?? "#9c6d45"} roughness={0.65} />
                </mesh>
              }
            />
          </group>
        );
      })}
    </>
  );
}
