import { useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { Floor, LayoutDoc } from "@/lib/api";
import { STATIC_LAYER } from "../walkthrough/types";
import { levelLighting } from "./roomLightPlan";
import { buildGroundShadows } from "./groundShadows";

export function GroundShadows({floor,doc,hidden=false}:{floor:Floor;doc:LayoutDoc;hidden?:boolean}){
  const objects=doc.objects;
  const mesh=useMemo(()=>buildGroundShadows(floor,{objects}),[floor,objects]);
  useLayoutEffect(()=>{
    if(!mesh)return;
    mesh.layers.set(STATIC_LAYER);
    return ()=>{mesh.geometry.dispose();mesh.material.dispose();};
  },[mesh]);
  return mesh?<primitive object={mesh} visible={!hidden} dispose={null}/>:null;
}

type Props={floor:Floor;doc:LayoutDoc;staticMeshes?:THREE.Mesh[];walk?:boolean};
export function RoomLighting({floor,doc,staticMeshes,walk=false}:Props){
  const {x,z,h,dx,dz,span,light,exposure,evening,inside,fillColor,fillGain}=useMemo(()=>levelLighting({floor,doc}),[floor,doc]);
  const sun=useRef<THREE.DirectionalLight>(null);
  const target=useMemo(()=>new THREE.Object3D(),[]);
  const extent=span*.57;
  const energy=(light?.energy??1)*(walk?exposure:1);
  // In first-person mode a camera move never changes the light-space depth map.
  useLayoutEffect(()=>{
    if(sun.current)sun.current.shadow.needsUpdate=true;
  },[floor,doc,staticMeshes]);
  return <>
    {walk && <color attach="background" args={[light?.sky??"#fcf5e9"]}/>}
    <hemisphereLight args={[light?.fill??"#fff8ef","#eed0ae",(walk?1.65:1.12)*energy]}/>
    <primitive object={target} position={[x,h*.28,z]}/>
    <directionalLight ref={sun} target={target} color={light?.key??"#ffe2bb"}
      position={[x+dx*span,h*.28+span*(evening ? .48 : 1.12),z+dz*span]}
      intensity={(walk?2.18:1.86)*energy} castShadow shadow-autoUpdate={!walk}
      shadow-mapSize={[1024,1024]} shadow-normalBias={.016} shadow-bias={-.00016} shadow-radius={2.5}>
      <orthographicCamera attach="shadow-camera" args={[-extent,extent,extent,-extent,.1,span*3]}/>
    </directionalLight>
    <directionalLight target={target} color="#e2edff" intensity={.38*energy}
      position={[x-dx*span,h+span*.43,z-dz*span]}/>
    {inside && <pointLight position={[x,h*.67,z]} color={fillColor??"#ffdaac"}
      intensity={fillGain*(evening?5:2.15)} distance={Math.min(12,span*.8)}/>}
  </>;
}
