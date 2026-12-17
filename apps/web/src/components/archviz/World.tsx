import { useEffect, useMemo, useRef, type MutableRefObject } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import type {SyncTarget} from "@/lib/projectScope";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import * as THREE from "three";
import type { Floor, LayoutDoc } from "@/lib/api";
import { buildup, direct, house, ramp, type Site } from "./direction";
import { buildVilla } from "./villa";
import { buildGarden } from "./garden";
import { buildProject } from "./project";
import { skyV1 as sky } from "./skyV1";
import { levelLighting } from "../three/roomLightPlan";
import { itemDesigns } from "../three/roomDesign";
import { fixtureLights, tourWallDecor } from "../three/decorLighting";
import { thickness as defaultThickness } from "./project-path";
import { axis } from "../walkthrough/input";
import { headingToYaw } from "../walkthrough/types";
import { projectWalk } from "./project-walk";
import { houseWalk } from "./house-walk";
import { advance, goToSpot, startWalking, type Walker } from "./walk-map";
import { buildConnectedScene } from "./connected-scene";
import { connectedWalk } from "./connected-walk";
import type { Connection } from "./connected-types";
import type { View } from "./tour-path";
import type { FrozenModel } from "./editionV1";

export type Source = {floor:Floor;doc:LayoutDoc;title:string;basis?:string;connection?:Connection;configure?:()=>void;linkError?:string;
  start?:{index:number;outside:boolean};editionId?:string;frozen?:FrozenModel;sync?:SyncTarget;openPaths?:boolean};
export type Transport = {
  progress:number; poster:boolean; free:boolean; hidden:number;
  request?:()=>void; canvas?:HTMLCanvasElement;
  enter?:()=>Walker|undefined; walker?:Walker;
  pathView?:View; sample?:(view:View)=>void;
};

type WorldData={site:Site; plan:THREE.Group; layers:THREE.Group[]; dispose:()=>void};
function geometry(source?:Source):WorldData {
  if(source?.frozen)return source.frozen.film;
  if(source) {
    const model=buildProject(source.floor,source.doc);
    return {...model,site:model};
  }
  const villa=buildVilla(), site=buildGarden();
  return {site:house,plan:villa.plan,layers:[...villa.layers,site.garden],
    dispose:()=>{villa.dispose();site.dispose();}};
}

function opacity(groups:THREE.Group[]) {
  const paints=new Map<THREE.Material,{alpha:number;transparent:boolean;depth:boolean}>();
  const shadows:THREE.Mesh[]=[];
  for(const group of groups)group.traverse(item=>{
    if(!(item instanceof THREE.Mesh || item instanceof THREE.Line))return;
    if(item instanceof THREE.Mesh && item.castShadow)shadows.push(item);
    for(const m of Array.isArray(item.material)?item.material:[item.material])
      paints.set(m,{alpha:m.opacity,transparent:m.transparent,depth:m.depthWrite});
  });
  let previous=-1;
  return (amount:number)=>{
    if(previous===amount)return;
    previous=amount;
    for(const [m,s] of paints){
      m.opacity=s.alpha*amount;
      m.transparent=s.transparent || amount<1;
      m.depthWrite=s.depth && amount===1;
    }
    for(const mesh of shadows)mesh.castShadow=amount>.55;
  };
}

type Props={ source?:Source; clock:MutableRefObject<Transport>; onReady:(walkable:boolean)=>void };

function Stage({source,clock,onReady}:Props){
  const {gl,camera,scene,invalidate,size}=useThree();
  const model=useMemo(()=>geometry(source),[source]);
  const saved=source?.frozen?.recipe.levels;
  const lighting=useMemo(()=>saved?.[0].light??(source && levelLighting(source)),[saved,source]);
  const floors=useMemo(()=>saved?.map(l=>l.light)??source?.connection?.levels.map(levelLighting),[saved,source]);
  // The mounted positions are local to each plan. Reuse a single pool of
  // bulbs across floors and the film, including when entering during playback.
  const fixtures=useMemo(()=>saved ? [saved[0].bulbs,...saved.map(l=>l.bulbs)] :
    source ? [source,...(source.connection?.levels ?? [])].map(({floor,doc})=>
    fixtureLights(tourWallDecor(floor,doc,floor.wall_thickness_m ?? defaultThickness),undefined,undefined,itemDesigns(floor,doc))) : [],[source,saved]);
  const fixtureGroup=useRef<THREE.Group>(null);
  const skyLight=useRef<THREE.HemisphereLight>(null);
  const connected=useMemo(()=>new THREE.Group(),[model]);
  const walkScene=useRef<Pick<ReturnType<typeof buildConnectedScene>,"group"|"update"|"dispose">|null>(null);
  const fill=useRef<THREE.PointLight>(null);
  const {site,plan,layers}=model;
  const map=useMemo(sky,[]);
  const fade=useMemo(()=>opacity(layers.slice(3,5)),[layers]);
  const ink=useMemo(()=>opacity([plan]),[plan]);
  const wallFade=useMemo(()=>opacity(site===house ? [] : [layers[1]]),[site,layers]);
  const fly=useMemo(()=>direct(site,size.width/Math.max(1,size.height)),[site,size]);
  const controls=useRef<OrbitControls|null>(null);
  const orbitView=useRef<{eye:THREE.Vector3;target:THREE.Vector3;aspect:number}|null>(null);
  const aspect=useRef(0);
  const ready=useRef(false);
  const [x,z]=site.center;
  const span=Math.max(...site.size);
  const key=useRef<THREE.DirectionalLight>(null);
  const interior=useRef<THREE.Group>(null);
  const paper=useMemo(()=>new THREE.Color("#fdfbf6"),[]);
  useEffect(()=>{
    const driver=clock.current;
    driver.request=invalidate;
    driver.canvas=gl.domElement;
    // Create the collision map only when requested, and retain the last
    // walking position when switching back and forth within this tour.
    let visitor:Walker|undefined;
    driver.enter=()=>{
      if(visitor)return visitor;
      if(source?.connection){
        const map=connectedWalk(source.connection);
        visitor=startWalking(map);
        const start=source.start;
        if(visitor && start){
          const here=map.spots.filter(s=>s.point.level===start.index);
          const spot=start.outside?here.at(-1):here[0];
          if(spot)goToSpot(visitor,spot);
        }
      }else visitor=startWalking(source?projectWalk(source.floor,source.doc,site):houseWalk());
      if(visitor && !walkScene.current && (source?.connection || source?.frozen)){
        walkScene.current=source.frozen?.walk??buildConnectedScene(source.connection!);
        connected.add(walkScene.current.group);
      }
      return visitor;
    };
    scene.environment=map;
    scene.environmentIntensity=.38;
    gl.shadowMap.autoUpdate=false;
    gl.shadowMap.needsUpdate=true;
    invalidate();
    return ()=>{
      controls.current?.dispose();
      controls.current=null;
      driver.request=undefined;
      driver.canvas=undefined;
      driver.enter=undefined;
      scene.environment=null;
      scene.background=null;
      if(walkScene.current){
        connected.remove(walkScene.current.group);
        walkScene.current.dispose();
        walkScene.current=null;
      }
      map.dispose();
      model.dispose();
    };
  },[gl,scene,invalidate,map,model,clock,site,source,connected]);

  const lastShadow=useRef("");
  useFrame((_,dt)=>{
    if(!(camera instanceof THREE.PerspectiveCamera))return;
    const {progress,poster,hidden,walker}=clock.current;
    const visitor=walker ?? clock.current.pathView;
    const building=visitor && source?.connection;
    connected.visible=!!building || !!(visitor && source?.frozen);
    const p=visitor?1:progress;
    const free=!visitor && clock.current.free;
    const {ink:alpha,cut,scale}=buildup(p);
    if(controls.current && Math.abs(camera.aspect-aspect.current)>.012){
      controls.current.dispose();
      controls.current=null;
    }
    if(visitor){
      if(controls.current)orbitView.current={eye:camera.position.clone(),target:controls.current.target.clone(),aspect:camera.aspect};
      if(walker && advance(walker,dt,axis(["KeyW","ArrowUp"],["KeyS","ArrowDown"]),
        axis(["KeyD"],["KeyA"]),axis(["ArrowLeft"],["ArrowRight"])))invalidate();
      if(walker)clock.current.sample?.(walker);
      const {point,heading,pitch}=visitor;
      walkScene.current?.update(point);
      camera.position.set(point.x,point.height+1.55,-point.y);
      camera.rotation.set(pitch,headingToYaw(heading),0,"YXZ");
      camera.fov=camera.aspect<.86?82:70;
      camera.updateProjectionMatrix();
    } else if(!free || !controls.current) {
      const pose=fly(p,poster);
      if(free && orbitView.current && Math.abs(camera.aspect-orbitView.current.aspect)<.012){
        pose.eye=orbitView.current.eye;
        pose.focus=orbitView.current.target;
      }
      orbitView.current=null;
      camera.position.copy(pose.eye);
      camera.fov=pose.fov;
      camera.lookAt(pose.focus);
      camera.updateProjectionMatrix();
      if(free){
        const orbit=new OrbitControls(camera,gl.domElement);
        aspect.current=camera.aspect;
        orbit.target.copy(pose.focus);
        orbit.maxPolarAngle=Math.PI*.492;
        orbit.minDistance=.5; orbit.maxDistance=span*9;
        orbit.enableDamping=true;
        orbit.dampingFactor=.12;
        orbit.addEventListener("change",()=>invalidate());
        controls.current=orbit;
        orbit.update();
      }
    }
    if(!free && controls.current){
      controls.current.dispose(); controls.current=null;
    }
    controls.current?.update();
    plan.visible=alpha>0;
    ink(alpha);
    fade(1-cut);
    scene.background=p<.183 ? paper : map;
    if(interior.current) interior.current.visible=scale[2]>.38;
    // Stay anchored in the room as the visitor moves. A yard extending off
    // one side should not pull the indoor bounce light through a window.
    const rig=(visitor && building ? floors?.[visitor.point.level]:undefined)??lighting;
    const structure=source && !visitor ? .48+.52*ramp(.365,.44,p)*(1-ramp(.58,.65,p)) : 1;
    wallFade(structure);
    if(source?.frozen)for(const roof of source.frozen.ceiling)roof.visible=camera.position.y<site.height;
    for(let i=0;i<layers.length;i++) {
      const group=layers[i];
      const pivot=[0,0,0,3.25,6.5,-.55][i];
      const bit= source ? [1,1,2][i] : [1,1,1,2,4,8][i];
      const amount=scale[i];
      group.visible=!connected.visible && amount>.001 && (!(i===3 || i===4) || cut<1) && !(free && (hidden & bit));
      group.scale.y=Math.max(.001,amount);
      group.position.y=pivot*(1-amount);
    }
    if(fixtureGroup.current){
      const level=visitor && building ? building.levels[visitor.point.level] : undefined;
      const bulbs=fixtures[visitor && building ? visitor.point.level+1 : 0];
      fixtureGroup.current.visible=!!level || layers[2].visible;
      fixtureGroup.current.position.set(level?.offset[0] ?? 0, level?.elevation ?? 0, -(level?.offset[1] ?? 0));
      for(const [i,light] of fixtureGroup.current.children.entries()){
        if(!(light instanceof THREE.PointLight))continue;
        const bulb=bulbs?.[i];
        light.intensity=bulb ? bulb.intensity*scale[2] : 0;
        if(!bulb) continue;
        light.position.set(bulb.position[0],bulb.position[1]*scale[2],bulb.position[2]);
        light.distance=bulb.distance;
        light.color.set(bulb.color);
      }
    }
    if(key.current) {
      key.current.intensity=(1.78-.52*cut)*(rig?.light?.energy??1);
      const next=[...scale,structure,cut>.45,free?hidden:0,building?visitor!.point.level:-1].join("/");
      if(next!==lastShadow.current){
        lastShadow.current=next;
        const cx=rig?.x??x,cz=rig?.z??z,elevation=rig?.elevation??0;
        const size=rig?.span??span;
        key.current.target.position.set(cx,elevation,cz);
        key.current.position.set(cx+size*(rig?.dx??.86),elevation+size*(rig?.evening ? .48:.85),cz+size*(rig?.dz??.46));
        if(rig){
          key.current.color.set(rig.light?.key??"#ffdeb9");
          skyLight.current?.color.set(rig.light?.fill??"#e9eaff");
          gl.toneMappingExposure=rig.exposure;
          if(fill.current){
            fill.current.position.set(cx,elevation+rig.h*.67,cz);
            fill.current.color.set(rig.fillColor??"#ffc582");
            fill.current.intensity=rig.inside ? rig.fillGain*(rig.evening?6:3.2) : 0;
          }
        }
        gl.shadowMap.needsUpdate=true;
      }
    }
    if(!ready.current && clock.current.canvas) {
      ready.current=true; onReady(site.walkable);
    }
  });
  const aim=useMemo(()=>{const a=new THREE.Object3D();a.position.set(x,0,z);return a;},[x,z]);
  const shadow=Math.max(6,Math.hypot(...site.size)*.66,...(floors??[]).map(l=>l.span*.66));
  return <>
    <primitive object={plan} dispose={null}/>
    <primitive object={connected} dispose={null}/>
    {layers.map(group=><primitive key={group.uuid} object={group} dispose={null}/>)}
    <mesh rotation-x={-Math.PI/2} position={[x,source?-.22:-.56,z]} receiveShadow>
      <planeGeometry args={[span*4,span*4]}/><shadowMaterial transparent opacity={.21} depthWrite={false} color="#694731"/>
    </mesh>
    <hemisphereLight ref={skyLight} color="#e9eaff" groundColor="#efd6bc" intensity={1.12}/>
    <primitive object={aim}/>
    <directionalLight ref={key} target={aim} position={[x+span*.86,span*.85,z+span*.46]}
      color="#ffdeb9" castShadow shadow-mapSize-width={1536} shadow-mapSize-height={1536}
      shadow-camera-near={.1} shadow-camera-far={Math.max(span,shadow)*4+10} shadow-camera-left={-shadow}
      shadow-camera-right={shadow} shadow-camera-top={shadow} shadow-camera-bottom={-shadow}
      shadow-bias={-.00016} shadow-normalBias={.023} shadow-radius={3}/>
    <group ref={interior}>
      {source && <group ref={fixtureGroup}>
        {Array.from({length:Math.max(...fixtures.map(list=>list.length))},(_,i)=>
          <pointLight key={i} intensity={0} decay={2}/>)}
      </group>}
      {!source ? <>
        <pointLight color="#ffb769" position={[-3.5,2.43,.2]} intensity={5.2} distance={7}/>
        <pointLight color="#ffbd72" position={[3.4,2.45,-1]} intensity={6.2} distance={7}/>
        <pointLight color="#ffb269" position={[-.5,5.65,.4]} intensity={7.1} distance={8}/>
      </> : <pointLight ref={fill} color="#ffc582" position={[x,Math.min(3,site.height*.84),z]} intensity={6} distance={9}/>}
    </group>
  </>;
}

export default function World(props:Props) {
  return <Canvas shadows="percentage" frameloop="demand" dpr={[1,1.5]} camera={{near:.035,far:1600,fov:39}}
    gl={{antialias:true,alpha:false,powerPreference:"high-performance"}}
    onCreated={({gl})=>{gl.toneMapping=THREE.NeutralToneMapping;gl.toneMappingExposure=1;}}
    fallback={<p role="alert">이 기기에서 WebGL을 열 수 없습니다.</p>}>
    <Stage {...props}/>
  </Canvas>;
}
