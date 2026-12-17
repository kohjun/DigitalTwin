"use client";

import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { Canvas, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import { Box, Layers, Maximize2, Pencil } from "lucide-react";
import * as THREE from "three";
import type { Connection } from "./connected-types";
import { buildConnectedScene } from "./connected-scene";
import { overviewLayout, type LevelBox, type View } from "./overview-layout";
import "./building-overview.css";

type Props={building:Connection;onSelect:(index:number)=>void};
type SceneProps={building:Connection;view:View;reset:number};

function OverviewScene({building,view,reset}:SceneProps) {
  const {camera,gl,size,invalidate}=useThree();
  const {model,boxes}=useMemo(()=>{
    const model=buildConnectedScene(building,true);
    const boxes=model.stories.map(({story}):LevelBox=>{
      const {min,max}=new THREE.Box3().setFromObject(story);
      return {min:[min.x,min.y,min.z],max:[max.x,max.y,max.z]};
    });
    return {model,boxes};
  },[building]);
  useEffect(()=>()=>model.dispose(),[model]);

  const {offsets,eye,target,zoom,radius}=useMemo(()=>
    overviewLayout(boxes,view,size.width,size.height),[boxes,view,size.width,size.height]);
  const aim=useMemo(()=>{
    const aim=new THREE.Object3D();
    aim.position.set(...target);
    return aim;
  },[target]);

  useLayoutEffect(()=>{
    for(const [i,{story,walls}] of model.stories.entries()){
      const gap=offsets[i];
      story.visible=gap!==null;
      story.position.y=building.levels[i].elevation+(gap??0);
      walls.scale.y=view==="building" ? 1 : .38;
    }
    if(camera instanceof THREE.OrthographicCamera){
      camera.position.set(...eye);
      camera.lookAt(...target);
      camera.zoom=zoom;
      camera.far=radius*6;
      camera.updateProjectionMatrix();
    }
    gl.shadowMap.autoUpdate=false;
    gl.shadowMap.needsUpdate=true;
    invalidate();
  },[building,model,view,reset,offsets,camera,eye,target,zoom,radius,gl,invalidate]);

  const [x,y,z]=target;
  return <>
    <primitive object={model.group} dispose={null}/>
    <hemisphereLight color="#fffaf1" groundColor="#e8ceb2" intensity={1.65}/>
    <primitive object={aim}/>
    <directionalLight target={aim} position={[x-radius*.62,y+radius*1.7,z+radius*.52]} intensity={2.05}
      color="#ffe7c5" castShadow shadow-mapSize-width={1536} shadow-mapSize-height={1536}
      shadow-camera-near={.1} shadow-camera-far={radius*4} shadow-camera-left={-radius*.62}
      shadow-camera-right={radius*.62} shadow-camera-top={radius*.62} shadow-camera-bottom={-radius*.62}
      shadow-bias={-.00016} shadow-normalBias={.022} shadow-radius={3}/>
    <OrbitControls key={view+"-"+reset} makeDefault target={target} minPolarAngle={.01}
      maxPolarAngle={Math.PI*.49} minZoom={zoom*.3} maxZoom={zoom*15} enableDamping dampingFactor={.12}/>
  </>;
}

export default function BuildingOverview({building,onSelect}:Props) {
  const [choice,choose]=useState<View>("building");
  const [reset,fit]=useState(0);
  const {levels}=building;
  const view=typeof choice==="number" && !levels[choice] ? "building" : choice;
  return <section className="av-building" aria-label="건물 조감도">
    <div className="av-building-tools">
      <div role="group" aria-label="조감도 보기 방식">
        <button type="button" aria-pressed={view==="building"} onClick={()=>choose("building")}><Box size={15}/>전체 건물</button>
        {levels.length>1 && <button type="button" aria-pressed={view==="split"} onClick={()=>choose("split")}><Layers size={15}/>층 분리</button>}
      </div>
      <button type="button" aria-label="조감도 시점 맞춤" title="시점 맞춤" onClick={()=>fit(n=>n+1)}><Maximize2 size={16}/></button>
    </div>
    <div className="av-building-scene" aria-label="드래그로 회전하고 휠이나 두 손가락으로 확대할 수 있습니다">
      <Canvas orthographic shadows="percentage" frameloop="demand" dpr={[1,1.5]}
        gl={{antialias:true,alpha:true,powerPreference:"high-performance"}}
        onCreated={({gl})=>{gl.toneMapping=THREE.NeutralToneMapping;gl.toneMappingExposure=1;}}
        fallback={<p role="alert">이 기기에서 WebGL을 열 수 없습니다.</p>}>
        <OverviewScene building={building} view={view} reset={reset}/>
      </Canvas>
    </div>
    <div className="av-building-bottom">
      <div role="group" aria-label="한 층만 보기">
        {levels.map(({name},i)=><button type="button" aria-pressed={view===i} title={name+"만 보기"}
          key={i} onClick={()=>choose(i)}><span>{name}</span></button>)}
      </div>
      {typeof view==="number" ?
        <button type="button" className="av-building-edit" onClick={()=>onSelect(view)}><Pencil size={14}/>이 층 편집</button> :
        <span>층을 선택하면 내부를 볼 수 있어요</span>}
    </div>
  </section>;
}
