import { useEffect, useMemo } from "react";
import * as THREE from "three";
import type { ClosedDoorPanel } from "@/lib/api";
import { createMergedInkEdges, createWatercolorStandardMaterial } from "@/lib/watercolorMaterial";
import { mergeParts } from "./PropModels";

export function ClosedDoors({ panels }: { panels?: ClosedDoorPanel[] }) {
  const prepared = useMemo(() => {
    if (!panels?.length) return null;
    const leaves: THREE.BufferGeometry[] = [], trim: THREE.BufferGeometry[] = [];
    for (const { start, end, base_m, height_m, leaves: count } of panels) {
      const dx = end[0] - start[0], dy = end[1] - start[1];
      const width = Math.hypot(dx, dy), yaw = Math.atan2(dy, dx);
      const box = (w: number, h: number, d: number, x: number, y: number) => new THREE.BoxGeometry(w, h, d)
        .translate(x, y, 0).rotateY(yaw).translate((start[0] + end[0]) / 2, base_m, -(start[1] + end[1]) / 2);
      const total = Math.min(count ?? 1, Math.max(1, Math.floor(width / .25)));
      const leafWidth = width / total;
      const rail = Math.min(.065, leafWidth / 8, height_m / 8);
      for (let i = 0; i < total; i++) {
        const center = -width / 2 + (i + .5) * leafWidth;
        leaves.push(box(leafWidth, height_m, .045, center, height_m / 2));
        for (const side of [-1, 1]) {
          trim.push(box(rail, height_m, .064, center + side * (leafWidth - rail) / 2, height_m / 2));
          trim.push(box(leafWidth - 2 * rail, rail, .064, center, height_m / 2 + side * (height_m - rail) / 2));
        }
        const pullX = center + (i % 2 ? -1 : 1) * leafWidth * .36;
        trim.push(box(Math.min(.16, leafWidth * .18), rail * .68, .115, pullX, Math.min(1.03, height_m * .52)));
      }
    }
    const group = new THREE.Group();
    group.name = "closed-door-panels";
    const meshes = [new THREE.Mesh(mergeParts(leaves), createWatercolorStandardMaterial({ color: "#CAAE8E" })),
      new THREE.Mesh(mergeParts(trim), createWatercolorStandardMaterial({ color: "#8C735C" }))];
    group.add(...meshes);
    const ink = createMergedInkEdges(group, { thresholdDeg: 30 });
    if (ink) group.add(ink);
    return { group, dispose() {
      meshes.forEach(mesh => { mesh.geometry.dispose(); mesh.material.dispose(); });
      if (ink) {
        ink.geometry.dispose();
        const materials = Array.isArray(ink.material) ? ink.material : [ink.material];
        materials.forEach(m => m.dispose());
      }
    } };
  }, [panels]);
  useEffect(() => () => prepared?.dispose(), [prepared]);
  return prepared ? <primitive object={prepared.group} /> : null;
}
