import { useEffect, useMemo } from "react";
import * as THREE from "three";
import type { Point } from "@/lib/api";
import { STATIC_LAYER } from "../walkthrough/types";
import { batch, material, prism, yardFinish } from "./project";
import type { Connection, Flight } from "./connected-types";
import { connector, finishes, frame, type Parts } from "./connector-mesh";
import { terrace } from "./connected-scene";
import { flightGeometry, flightKeepout } from "./flight-geometry";

export type ConnectedLevel={building:Connection;index:number};

function planSymbol(parts:Parts,flight:Flight,index:number,ink:THREE.Material,fill:THREE.Material,aisle:THREE.Material,render:boolean) {
  const [ring,approach]=flightKeepout(flight,index);
  const {sections,kind,exit,axis}=flightGeometry(flight);
  const lower=flight.from===index;
  const line=(a:Point,b:Point,y:number,size:number)=>{
    const {length,place}=frame(a,b);
    if(length>.0001)parts.add(ink,place(new THREE.BoxGeometry(length+size*.4,.003,size),length/2,y,0));
  };
  parts.add(aisle,prism(approach,.004,.022));
  if(render && lower)return;
  // The imported GLB already contains a solid slab. Show the down-flight
  // on it as a plan symbol rather than adding a second flight above it.
  parts.add(fill,prism(ring,.008,.021));
  ring.forEach((p,i)=>line(p,ring[(i+1)%ring.length],.031,.035));
  if(kind==="lift"){
    const a=sections[0],b=sections[sections.length-1];
    line(a.left,b.right,.031,.027);line(a.right,b.left,.031,.027);
    return;
  }
  let next=.24;
  for(let i=1;i<sections.length;i++){
    const p=sections[i-1],q=sections[i];
    const length=Math.hypot(q.center[0]-p.center[0],q.center[1]-p.center[1]);
    line(p.center,q.center,.038,.044);
    if(kind==="ramp")continue;
    for(;next<length;next+=.24){
      const at=([x,y]:Point,[u,v]:Point):Point=>[x+(u-x)*next/length,y+(v-y)*next/length];
      line(at(p.left,q.left),at(p.right,q.right),.031,.014);
    }
    next-=length;
  }
  const [x,y]=lower?flight.end:flight.start,[u,v]=lower?exit:axis;
  const dir=lower?1:-1;
  for(const sign of [-1,1])line([x,y],[x-dir*u*.28-sign*v*.2,y-dir*v*.28+sign*u*.2],.038,.045);
}

// Keep decorative geometry and the stair keepout off the furniture raycaster.
// All connector coordinates are global; the editing camera uses this plan's origin.
function editorScene(building:Connection,index:number,render:boolean) {
  const level=building.levels[index];
  const group=new THREE.Group(),parts=batch(group);
  if(!level)return {group,dispose(){}};
  const paint=finishes();
  const surface=material(yardFinish(level.yard));
  const ink=new THREE.MeshBasicMaterial({color:"#764c24",toneMapped:false});
  const fill=new THREE.MeshBasicMaterial({color:"#edc68d",toneMapped:false});
  const aisle=new THREE.MeshBasicMaterial({color:"#f6dfbb",toneMapped:false});
  const [x,y]=level.offset;
  group.position.set(-x,0,y);
  const ground=level.floor.spaces.find(s=>s.id==="walk-yard");
  if(ground){
    const perimeter=ground.boundary.map(([a,b]):Point=>[x+a,y+b]);
    if(render)parts.add(surface,prism(perimeter,.16,-.16));
    else parts.add(aisle,prism(perimeter,.009,.005));
    if(render || level.yard?.kind==="parking")terrace(ground.boundary,level,parts,paint);
  }
  for(const flight of building.flights){
    const {from,to}=flight;
    if(index!==from && index!==to)continue;
    planSymbol(parts,flight,index,ink,fill,aisle,render);
    if(!render)continue;
    const lower=from===index;
    const rise=building.levels[to].elevation-building.levels[from].elevation;
    connector(flight,building.levels[from].elevation,rise,parts,parts,group,paint,lower?"lower":"upper");
  }
  parts.finish();
  group.traverse(obj=>obj.layers.set(STATIC_LAYER));
  return {group,dispose(){
    group.traverse(obj=>{if(obj instanceof THREE.Mesh)obj.geometry.dispose();});
    for(const mat of [...Object.values(paint),surface,ink,fill,aisle])mat.dispose();
  }};
}

export default function ConnectionLayer({building,index,render}:ConnectedLevel & {render:boolean}){
  const model=useMemo(()=>editorScene(building,index,render),[building,index,render]);
  useEffect(()=>()=>model.dispose(),[model]);
  return <primitive object={model.group} dispose={null}/>;
}
