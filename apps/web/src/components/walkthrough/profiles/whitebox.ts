/**
 * 화이트박스 프로필: 도메인 mesh.py가 만든 GLB(노드 floor, walls, columns, fixed, steps, ceiling)처럼 라이트맵·UV1·
 * viewer_config가 없는 모델. 기존 GlbPreview와 같은 조명(ambient + directional)과 R3F 기본 톤매핑을 쓰고 셰이더는
 * 건드리지 않습니다. 모든 변경은 isolate()로 격리한 복제본에만 합니다.
 */

import * as THREE from "three";
import type { Isolated } from "../isolate";
import { STATIC_LAYER, type Vec3 } from "../types";

export interface WhiteboxParts {
  colliders: THREE.Mesh[];
  dollhouseHidden: THREE.Object3D[];
}

/** 기존 GlbPreview·LayoutScene과 같은 조명 */
export const WHITEBOX_LIGHTS = { ambient: 1.2, directional: { position: [12, 30, 18] as Vec3, intensity: 1.8 } };

/** 스프링 암 충돌 대상: walls·columns·ceiling(도메인 GLB)과 wall_*·col_*·ceiling_*(고화질 GLB) 모두 맞습니다 */
const COLLIDER = /^(wall|col|ceiling)/i;

function named(obj: THREE.Object3D, test: (name: string) => boolean): boolean {
  for (let o: THREE.Object3D | null = obj; o; o = o.parent) if (o.name && test(o.name)) return true;
  return false;
}

export function prepareWhitebox(iso: Isolated): WhiteboxParts {
  const colliders: THREE.Mesh[] = [];
  const dollhouseHidden: THREE.Object3D[] = [];
  iso.root.traverse((obj) => {
    if (obj.name.toLowerCase().includes("ceiling") && !named(obj.parent ?? new THREE.Object3D(), (n) => n.toLowerCase().includes("ceiling"))) dollhouseHidden.push(obj);
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.layers.set(STATIC_LAYER);
    if (named(mesh, (n) => COLLIDER.test(n))) colliders.push(mesh);
  });
  return { colliders, dollhouseHidden };
}
