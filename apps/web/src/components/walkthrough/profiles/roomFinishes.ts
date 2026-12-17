import { useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { Floor, LayoutDoc } from "@/lib/api";
import { patchWatercolorMaterial } from "@/lib/watercolorMaterial";
import { projectedSurface, surfaceMaps } from "../../three/interiorSurface";
import { roomDesigns } from "../../three/roomDesign";
import { groupRoomFinishes } from "../../three/roomFinishGroups";
import { roomFinish } from "../../three/roomSurface";

/** Only decorate the generated, unwrapped domain meshes. The GLB loader
 * shares geometry across callers. Restore it without disposing shared maps. */
export function useRoomFinishes(root: THREE.Group | null, appearance: LayoutDoc["appearance"], daylight: boolean,
  floor?: Floor, doc?: LayoutDoc) {
  const designs=useMemo(()=>floor && doc ? roomDesigns(floor,doc) : {},[floor,doc]);
  const rooms=JSON.stringify(Object.keys(designs).sort());
  const targets=useRef(new Map<THREE.MeshStandardMaterial,string|undefined>());
  useLayoutEffect(()=>{
    if (!root) return;
    const styled=new Set<string>(JSON.parse(rooms));
    const materials=targets.current;
    const restore:(()=>void)[]=[];
    root.traverse(mesh=>{
      if (!(mesh instanceof THREE.Mesh)) return;
      const source=mesh.material;
      if (!(source instanceof THREE.MeshStandardMaterial) || source.map || source.normalMap || source.roughnessMap) return;
      const previous=mesh.geometry;
      if (previous.hasAttribute("uv")) return;
      const config=roomFinish(source.name);
      if (!config) return;
      // All architectural maps share a metric UV scale. Changing the finish,
      // light temperature or brightness only needs a material update below.
      const geometry=projectedSurface(previous,config.surface);
      const owners=floor ? groupRoomFinishes(geometry,floor,styled,source.name==="walls") : [undefined];
      const paints=owners.map(owner=>{
        // A source may also belong to an authored, UV-mapped mesh.
        const m=source.clone();
        if(!daylight)patchWatercolorMaterial(m,{architectural:true,washNoise:.048,poolStrength:.13});
        materials.set(m,owner);
        return m;
      });
      const assigned=paints.length===1 ? paints[0] : paints;
      const {castShadow,receiveShadow}=mesh;
      mesh.material=assigned;
      mesh.geometry=geometry;
      // Do not let a hidden ceiling block the key light in walkthrough mode.
      mesh.castShadow=source.name!=="ceiling";
      mesh.receiveShadow=true;
      restore.push(()=>{
        mesh.geometry=previous;
        geometry.dispose();
        mesh.castShadow=castShadow;
        mesh.receiveShadow=receiveShadow;
        if(mesh.material===assigned)mesh.material=source;
      });
    });
    return ()=>{
      for(const undo of restore.reverse())undo();
      for(const m of materials.keys())m.dispose();
      materials.clear();
    };
  },[root,daylight,floor,rooms]);

  useLayoutEffect(()=>{
    for(const [m,id] of targets.current){
      const config=roomFinish(m.name,appearance,id===undefined ? undefined : designs[id])!;
      const maps=surfaceMaps(config.surface);
      if(m.map!==maps.map)Object.assign(m,maps,{needsUpdate:true});
      m.roughness=config.roughness;
      m.color.set(config.color);
    }
  },[root,daylight,floor,rooms,appearance,designs]);
  return rooms;
}
