import * as THREE from "three";
import type { Floor, LayoutDoc, Point } from "../../lib/api.ts";
import { createWatercolorStandardMaterial } from "../../lib/watercolorMaterial.ts";
import { groundShadowGeometry, shadowAtlas } from "./groundShadowGeometry.ts";

let atlas:THREE.DataTexture | undefined;

/** One non-interactive draw per furnished floor. The mesh owns only its
 * geometry and material. The atlas is immutable and shared across views. */
export function buildGroundShadows(floor:Floor, doc:Pick<LayoutDoc,"objects">, shafts?:Point[][]) {
  const geometry=groundShadowGeometry(floor,doc,shafts);
  if (!geometry) return null;
  atlas ??= shadowAtlas();
  const material=createWatercolorStandardMaterial({
    color:"#34271f", map:atlas, transparent:true, depthWrite:false,
    polygonOffset:true, polygonOffsetFactor:-1, polygonOffsetUnits:-1, roughness:1, metalness:0,
  },{poolStrength:0,washNoise:.045,shadowTintMix:.35});
  const mesh=new THREE.Mesh(geometry,material);
  mesh.userData.skipInkEdges=true;
  mesh.raycast=()=>{};
  return mesh;
}
