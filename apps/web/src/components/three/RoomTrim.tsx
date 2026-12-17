import { useEffect, useMemo } from "react";
import * as THREE from "three";
import type { Floor, LayoutDoc } from "../../lib/api";
import { createWatercolorStandardMaterial } from "../../lib/watercolorMaterial";
import { spansOf } from "../archviz/project-path";
import { STATIC_LAYER } from "../walkthrough/types";
import { mergeParts } from "./furnitureGeometry";
import { projectedSurface, surfaceMaps } from "./interiorSurface";

// Match the procedural tour's skirting on the interior face of the whitebox
// shell. Domain exterior walls are extruded outwards from the measured ring.
export function RoomTrim({floor,doc,cutFrontY}:{floor:Floor;doc:LayoutDoc;cutFrontY?:number}){
  const trim=useMemo(()=>{
    if(floor.floor_zones?.length)return null;
    const thickness=floor.wall_thickness_m??.2;
    const pieces:THREE.BufferGeometry[]=[];
    for(const {a,b,opening} of spansOf(floor,doc)){
      const dx=b[0]-a[0],dy=b[1]-a[1],width=Math.hypot(dx,dy);
      if(width<.03)continue;
      const yaw=Math.atan2(dy,dx);
      const strip=(y:number,h:number,d:number,offset:number)=>
        new THREE.BoxGeometry(width,h,d).translate(0,y,offset).rotateY(yaw)
          .translate((a[0]+b[0])/2,0,-(a[1]+b[1])/2);
      const sill=opening?opening.sill_m??0:Infinity;
      if(sill>.1)pieces.push(strip(.043,.086,.023,-.009),strip(.088,.009,.017,-.007));
      // A thin cap closes the open cross-section left by the GLB clipping
      // plane. Never continue it across a doorway or a floor-to-ceiling pane.
      if(cutFrontY!==undefined && Math.abs(a[1]-cutFrontY)<.001 &&
          Math.abs(b[1]-cutFrontY)<.001 && sill>.55)
        pieces.push(strip(.551,.012,thickness+.005,thickness/2));
    }
    if(!pieces.length)return null;
    const merged=mergeParts(pieces);
    const geometry=projectedSurface(merged,"oak");
    merged.dispose();
    const mat=createWatercolorStandardMaterial({color:"#b18d69",...surfaceMaps("oak")},
      {architectural:true,inkRim:.06,washNoise:.048});
    const mesh=new THREE.Mesh(geometry,mat);
    mesh.receiveShadow=true;
    mesh.layers.set(STATIC_LAYER);
    return mesh;
  },[floor,doc.door_states,cutFrontY]);
  useEffect(()=>()=>{trim?.geometry.dispose();trim?.material.dispose();},[trim]);
  return trim?<primitive object={trim} dispose={null}/>:null;
}
