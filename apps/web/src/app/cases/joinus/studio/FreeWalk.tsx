"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Aperture, RotateCcw } from "lucide-react";
import { Component, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { STATIC_LAYER } from "@/components/walkthrough/types";
import type { CollisionDoc } from "@/components/walkthrough/collision";
import type { Design } from "./look";
import StudioModel from "./StudioModel";
import TourMap from "./TourMap";
import { bearing, byId, lensShift } from "./tourNavigation";
import stops from "./tourStops.json";
import { createWalkSpace, walkEyeHeight, type WalkPose } from "./walkMotion";
import s from "./studio.module.css";

const ids=stops.map(stop=>stop.id);
const hall=byId("hall");
const directions=[
  ["KeyW","앞으로",ArrowUp],["KeyA","왼쪽으로",ArrowLeft],
  ["KeyS","뒤로",ArrowDown],["KeyD","오른쪽으로",ArrowRight],
] as const;
const keys=new Set<string>([...directions.map(d=>d[0]),"ArrowLeft","ArrowRight","ArrowUp","ArrowDown","Home"]);
const clamp=(v:number)=>Math.max(-1.28,Math.min(1.28,v));
type Inputs={held:Set<string>;wake:()=>void;reset:()=>void};
type DriverProps={
  pose:RefObject<WalkPose>; controls:Inputs; space:ReturnType<typeof createWalkSpace>;
  draw:(p:WalkPose,half:number)=>void;
};

function Driver({pose,controls,space,draw}:DriverProps){
  const {camera,gl,invalidate,size}=useThree();
  const speed=useRef({x:0,y:0});
  useLayoutEffect(()=>{
    if(!("isPerspectiveCamera" in camera))return;
    camera.layers.enable(STATIC_LAYER);
    // Match the unzoomed panorama on both axes across aspect ratios.
    camera.fov=Math.min(68,Math.atan(Math.tan(39*Math.PI/180)/camera.aspect)*360/Math.PI);
    camera.updateProjectionMatrix();
    invalidate();
  },[camera,size,invalidate]);
  useLayoutEffect(()=>{
    const el=gl.domElement;
    el.tabIndex=0;
    el.setAttribute("aria-label","자유 보행. W A S D로 이동하고 방향키나 드래그로 둘러보세요. Home 키는 입구로 돌아갑니다.");
    const {held}=controls;
    let drag:{id:number;x:number;y:number}|undefined;
    const stop=()=>{held.clear();drag=undefined;speed.current={x:0,y:0};};
    controls.wake=invalidate;
    controls.reset=()=>{
      stop();
      const p=byId("entrance");
      pose.current=space.safe({x:p.x,y:p.y,yaw:bearing(p),pitch:0});
      invalidate();
    };
    pose.current=space.safe(pose.current);
    pose.current.pitch=clamp(pose.current.pitch);
    el.focus({preventScroll:true});
    const down=(e:PointerEvent)=>{
      if(e.button!==0 || drag)return;
      el.focus({preventScroll:true});
      el.setPointerCapture(e.pointerId);
      drag={id:e.pointerId,x:e.clientX,y:e.clientY};
    };
    const move=(e:PointerEvent)=>{
      if(drag?.id!==e.pointerId)return;
      const scale=1.55/Math.min(el.clientWidth,el.clientHeight);
      pose.current.yaw+=(drag.x-e.clientX)*scale;
      pose.current.pitch=clamp(pose.current.pitch+(e.clientY-drag.y)*scale);
      drag.x=e.clientX;drag.y=e.clientY;invalidate();
    };
    const release=(e:PointerEvent)=>{if(drag?.id===e.pointerId)drag=undefined;};
    const press=(e:KeyboardEvent)=>{
      if(!keys.has(e.code)||e.ctrlKey||e.metaKey||e.altKey)return;
      e.preventDefault();
      if(e.code==="Home")controls.reset();
      else {held.add(e.code);invalidate();}
    };
    const lift=(e:KeyboardEvent)=>held.delete(e.code);
    el.addEventListener("pointerdown",down);
    el.addEventListener("pointermove",move);
    el.addEventListener("lostpointercapture",release);
    el.addEventListener("keydown",press);
    el.addEventListener("keyup",lift);
    el.addEventListener("blur",stop);
    window.addEventListener("blur",stop);
    document.addEventListener("visibilitychange",stop);
    invalidate();
    return ()=>{
      stop();controls.wake=controls.reset=()=>{};
      el.removeEventListener("pointerdown",down);
      el.removeEventListener("pointermove",move);
      el.removeEventListener("lostpointercapture",release);
      el.removeEventListener("keydown",press);
      el.removeEventListener("keyup",lift);
      el.removeEventListener("blur",stop);
      window.removeEventListener("blur",stop);
      document.removeEventListener("visibilitychange",stop);
    };
  },[gl,pose,controls,space,invalidate]);

  useFrame((_,delta)=>{
    if(!("isPerspectiveCamera" in camera))return;
    const dt=Math.min(delta,.05),v=speed.current;
    const key=(id:string)=>Number(controls.held.has(id));
    const p=pose.current;
    p.yaw+=(key("ArrowRight")-key("ArrowLeft"))*dt*1.55;
    p.pitch=clamp(p.pitch+(key("ArrowUp")-key("ArrowDown"))*dt*1.1);
    const f=key("KeyW")-key("KeyS"),r=key("KeyD")-key("KeyA");
    const rate=(f>0?1.48:1.12)/Math.max(1,Math.hypot(f,r));
    const a=1-Math.exp(-dt*(f||r?10:16));
    v.x+=((f*Math.sin(p.yaw)+r*Math.cos(p.yaw))*rate-v.x)*a;
    v.y+=((f*Math.cos(p.yaw)-r*Math.sin(p.yaw))*rate-v.y)*a;
    const moving=Math.hypot(v.x,v.y)>.006;
    if(moving)pose.current=space.move(p,v.x*dt,v.y*dt);
    const now=pose.current;
    // Match the hall's shifted lens without a jump when walking out of the shot.
    const t=Math.max(0,1-Math.hypot(now.x-hall.x,now.y-hall.y)/2);
    const shift=lensShift("entrance")+(lensShift("hall")-lensShift("entrance"))*t*t*(3-2*t);
    const offset=Math.min(size.height*.32,size.width*shift);
    if(camera.view?.offsetY!==offset || camera.view.width!==size.width || camera.view.height!==size.height)
      camera.setViewOffset(size.width,size.height,0,offset,size.width,size.height);
    camera.position.set(now.x,walkEyeHeight(now.x,now.y),-now.y);
    camera.rotation.set(now.pitch,-now.yaw,0,"YXZ");
    draw(now,Math.atan(camera.aspect*Math.tan(camera.fov*Math.PI/360)));
    if(moving||controls.held.size)invalidate();
  });
  return null;
}

type WalkProps=import("./Render").WalkLighting & {
  onReady:()=>void;enabled:string[];baseOnly:boolean;onPosition:(id:string|undefined)=>void;open:()=>void;
  floor:CollisionDoc;design:Design;pose:RefObject<WalkPose>;
};

class WalkBoundary extends Component<WalkProps,{failed:boolean}>{
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  componentDidCatch(){this.props.onReady();}
  unavailable=()=>{this.setState({failed:true});this.props.onReady();};
  render(){
    if(!this.state.failed)return <WalkScene {...this.props} onUnavailable={this.unavailable}/>;
    return <div className={s.walkError} role="alert">
      자유 보행을 열 수 없어요. 3D 모델과 브라우저의 그래픽 가속 설정을 확인해 주세요.
      <button onClick={this.props.open}>360°로 둘러보기</button>
      <button onClick={()=>location.reload()}>새로고침</button>
    </div>;
  }
}

export default WalkBoundary;

function WalkScene({floor,design,pose,enabled,baseOnly,onPosition,open,onReady,onUnavailable,walkMaps}:WalkProps & {onUnavailable:()=>void}){
  const space=useMemo(()=>createWalkSpace(floor,design.items),[floor,design.items]);
  const controls=useMemo<Inputs>(()=>({held:new Set(),reset:()=>{},wake:()=>{}}),[]);
  const position=useRef<SVGGElement>(null),direction=useRef<SVGGElement>(null),cone=useRef<SVGPathElement>(null);
  const [place,locate]=useState("entrance");
  const [ready,setReady]=useState(false);
  const [near,showNear]=useState("");
  function draw(p:WalkPose,half:number){
    if(!ready){setReady(true);onReady();}
    position.current?.setAttribute("transform","translate("+p.x+" "+-p.y+")");
    direction.current?.setAttribute("transform","rotate("+p.yaw*180/Math.PI+")");
    const x=5*Math.sin(half),y=-5*Math.cos(half);
    cone.current?.setAttribute("d","M0 0L"+-x+" "+y+"A5 5 0 0 1 "+x+" "+y+"Z");
    const id=space.nearest(p,ids)??"";
    if(id!==place)locate(id);
    const candidate=enabled.includes(id)?id:space.nearest(p,enabled);
    const q=candidate && byId(candidate);
    const closest=q && Math.hypot(p.x-q.x,p.y-q.y)<=4 ? q.id : "";
    if(near!==closest)showNear(closest);
    onPosition(closest||undefined);
  }
  return <div className={s.walk}>
    <div className={s.walkScene}>
      <StudioModel walkMaps={walkMaps} onUnavailable={onUnavailable} items={design.items} look={design.look} highWalls selected="" onSelect={()=>{}}>
        <Driver pose={pose} controls={controls} space={space} draw={draw}/>
      </StudioModel>
      {!ready && <span role="status">공간을 준비하는 중…</span>}
    </div>
    <div className={s.tourLabel}>자유 보행{place && " · "+byId(place).label+" 부근"}</div>
    <TourMap floor={floor} enabled={ids} id={place} position={position} direction={direction} cone={cone}/>
    <button className={s.home} onClick={()=>controls.reset()}><RotateCcw/>입구로</button>
    <button className={s.toPhoto} disabled={!near || !ready} onClick={open}>
      <Aperture/>{near ? (baseOnly?"기본 배치 ":"")+"360° · "+byId(near).label : "근처 사진 없음"}
    </button>
    <div className={s.pad} role="group" aria-label="이동">
      {directions.map(([code,label,Icon])=><button key={code} aria-label={label}
        onPointerDown={e=>{
          if(e.button!==0)return;
          e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId);
          controls.held.add(code);controls.wake();
        }}
        onLostPointerCapture={()=>controls.held.delete(code)}
        onKeyDown={e=>{if(e.key===" "||e.key==="Enter"){controls.held.add(code);controls.wake();}}}
        onKeyUp={()=>controls.held.delete(code)} onBlur={()=>controls.held.delete(code)}><Icon/></button>)}
    </div>
  </div>;
}
