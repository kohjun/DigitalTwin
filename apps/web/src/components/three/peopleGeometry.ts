import * as THREE from "three";
import { humanGeometry } from "./humanGeometry.ts";
import { humanKinds, humanProfiles, type HumanKind } from "./humanProfiles.ts";

// Preserve identity across seeks, visibility changes and alternative layouts with the same participants.
// These are visual stand-ins, not demographics or inputs to the pedestrian model.
const order: HumanKind[] = ["woman", "man", "olderWoman", "teenBoy", "girl", "olderMan", "teenGirl", "boy"];
const staffKinds: HumanKind[] = ["woman","man","olderWoman","olderMan"];

export function guestKind(index: number) {
  return order[(index + Math.floor(index / order.length) * 3) % order.length];
}
export function staffKind(index: number) {
  return staffKinds[index % staffKinds.length];
}
export function heightScale(kind: HumanKind) {
  return humanProfiles[kind].height / 1.655;
}

// Each part keeps one instanced draw. Absolute targets share UVs, faces and anatomical pivots.
// Populate the texture at the allocated capacity, before the visible instance count drops to zero.
export function peopleGeometry(detail: "full" | "distance" = "full", staff = false) {
  const kinds = staff ? staffKinds : humanKinds;
  const [base, ...targets] = kinds.map(kind=>humanGeometry(detail,kind));
  for(const key of ["head","hair","torso"] as const) {
    for(const attribute of ["position","normal"] as const) {
      base[key].morphAttributes[attribute] = targets.map(t=>t[key].getAttribute(attribute));
    }
  }
  for(const target of targets) {
    for(const key of ["arm","hand","thigh","shin"] as const)target[key].dispose();
  }
  // Only the weights are read by setMorphAt. These helpers are never added to the scene.
  const weights = new Map<HumanKind,THREE.Mesh>();
  kinds.forEach((kind,i)=>{
    const source=new THREE.Mesh(base.torso, []);
    if(i>0)source.morphTargetInfluences![i-1]=1;
    weights.set(kind,source);
  });
  function apply(mesh:THREE.InstancedMesh,index:number,kind:HumanKind) {
    const source=weights.get(kind);
    if(!source)throw new Error("인물 모델을 확인하세요.");
    mesh.setMorphAt(index,source);
  }
  return {base,apply};
}
