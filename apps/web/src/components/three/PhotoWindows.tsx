import { useEffect, useMemo } from "react";
import * as THREE from "three";
import type { Floor } from "@/lib/api";
import { photoWindowFrames } from "@/lib/plan-geometry";
import { createMergedInkEdges, createWatercolorStandardMaterial } from "@/lib/watercolorMaterial";
import { STATIC_LAYER } from "@/components/walkthrough/types";
import { mergeParts } from "./PropModels";

/** GLB에 이미 뚫린 창에 유리와 창틀만 추가합니다. 평면에서는 벽 두께 안에 이중선을 표시합니다. */
export function PhotoWindows({ floor, top = false, cutFrontY }: { floor: Floor; top?: boolean; cutFrontY?: number }) {
  const prepared = useMemo(() => {
    const windows = photoWindowFrames(floor, true, cutFrontY);
    const depth = floor.wall_thickness_m ?? .2;
    if (!windows.length) return null;
    const panes: THREE.BufferGeometry[] = [], frames: THREE.BufferGeometry[] = [];
    for (const { x, y, yaw, width, height, base, ceiling } of windows) {
      const box = (w: number, h: number, d: number, u: number, v: number, z = 0) =>
        new THREE.BoxGeometry(w, h, d).translate(u, v, z).rotateY(yaw).translate(x, base, -y);
      if (top) {
        const level = ceiling - base + .01;
        panes.push(box(width, .01, depth*.7, 0, level));
        for (const side of [-1, 1]) frames.push(box(width, .01, depth*.15, 0, level, side * depth*.425));
        continue;
      }
      const trim = Math.min(.055, width / 6, height / 6);
      panes.push(box(width - 2 * trim, height - 2 * trim, .014, 0, height / 2));
      const panels=Math.ceil(width/1.55);
      for(let i=1;i<panels;i++) frames.push(box(.03,height-2*trim,Math.min(depth,.055),width*(i/panels-.5),height/2));
      if(base>.06)frames.push(box(width,.034,depth+.075,0,.017));
      for (const side of [-1, 1]) {
        frames.push(box(trim, height, Math.min(.115,depth), side * (width - trim) / 2, height / 2));
        frames.push(box(width - 2 * trim, trim, Math.min(.115,depth), 0, height / 2 + side * (height - trim) / 2));
      }
    }
    const group = new THREE.Group();
    const trim = new THREE.Mesh(mergeParts(frames), createWatercolorStandardMaterial({ color: top?"#42606a":"#604d3f" }));
    trim.castShadow=trim.receiveShadow=!top;
    const glass = new THREE.Mesh(mergeParts(panes), createWatercolorStandardMaterial({
      color: top ? "#75c7dc" : "#bfdbde", transparent: !top, opacity: top ? 1 : .26, depthWrite: top,
    }));
    group.add(trim);
    const ink = top ? null : createMergedInkEdges(group, { thresholdDeg: 30 });
    if (ink) group.add(ink);
    group.add(glass);
    const meshes = ink ? [trim, glass, ink] : [trim, glass];
    meshes.forEach(child => child.layers.set(STATIC_LAYER));
    return { group, dispose() {
      for (const mesh of meshes) {
        mesh.geometry.dispose();
        for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) material.dispose();
      }
    } };
  }, [floor, top, cutFrontY]);
  useEffect(() => () => prepared?.dispose(), [prepared]);
  return prepared ? <primitive object={prepared.group} /> : null;
}
