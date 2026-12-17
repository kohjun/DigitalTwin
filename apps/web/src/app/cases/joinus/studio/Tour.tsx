import TourMap from "./TourMap";
import type { CollisionDoc } from "@/components/walkthrough/collision";
import { useEffect, useRef, useState } from "react";
import { ChevronUp } from "lucide-react";
import { Vector3, type PerspectiveCamera } from "three";
import Panorama, { type Pose } from "@/components/event/Panorama";
import { arrivalYaw, bearing, byId, lensShift, neighbors, type Stop } from "./tourNavigation";
import s from "./studio.module.css";

type Shot = { src: string; stop: Stop; initial?: Pose };

// Blender bearings run clockwise from +Y. The panorama centre faces -X in Three.
function project(camera:PerspectiveCamera, from:Stop, markers:Map<string,HTMLButtonElement>) {
  const w=camera.view!.width, h=camera.view!.height;
  const point=new Vector3();
  for (const [id,button] of markers) {
    const to=byId(id), dx=to.x-from.x, dy=to.y-from.y;
    const angle=Math.atan2(dx,dy)-bearing(from);
    const distance=Math.max(4.3,Math.hypot(dx,dy));
    point.set(-Math.cos(angle)*distance,-from.z,-Math.sin(angle)*distance)
      .normalize().multiplyScalar(5).project(camera);
    const x=(1+point.x)*w/2, y=(1-point.y)*h/2;
    const visible=Math.abs(point.z)<=1 && x>0 && x<w && y>96 && y<h*1.08;
    button.style.visibility=visible?"visible":"hidden";
    if (visible) {
      const left=Math.max(53,Math.min(w-53,x));
      const bottom=w<380 && x>w-90 ? 148 : Math.abs(x-w/2)<168 ? 105 : 54;
      button.style.transform="translate("+left+"px,"+Math.min(y,h-bottom)+"px) translate(-50%,-50%)";
    }
  }
}

type Props = {
  onReady:()=>void;
  entry?:{id:string; yaw:number; pitch:number};
  onLook:(id:string,yaw:number,pitch:number)=>void;
  floor:CollisionDoc; src:string; id:string; enabled:string[]; onMove:(id:string)=>void;
};
export default function Tour({src,id,enabled,onMove,floor,entry,onLook,onReady}:Props) {
  const direction=useRef<SVGGElement>(null);
  const cone=useRef<SVGPathElement>(null);
  function remember(p:Pose,camera:PerspectiveCamera){
    pose.current=p;
    if(!shown)return;
    const worldYaw=bearing(shown.stop)+p.yaw;
    onLook(shown.stop.id,worldYaw,p.pitch);
    const angle=worldYaw*180/Math.PI;
    direction.current?.setAttribute("transform","rotate("+angle+")");
    // The horizontal field of view narrows both on tall phones and at higher zoom.
    const half=Math.atan(camera.aspect*Math.tan(camera.fov*Math.PI/360)/camera.zoom);
    const x=5*Math.sin(half),y=-5*Math.cos(half);
    cone.current?.setAttribute("d","M0 0L"+-x+" "+y+"A5 5 0 0 1 "+x+" "+y+"Z");
  }
  const [shown,setShown]=useState<Shot>();
  const [painted,paint]=useState("");
  const [failed,fail]=useState("");

  const pose=useRef<Pose | undefined>(undefined);
  const walking=useRef("");
  const focusAfterMove=useRef(false);
  const root=useRef<HTMLDivElement>(null);
  const moving=shown?.src!==src;
  const crossing=moving && painted===src;
  useEffect(()=>{
    if(!moving || failed===src)onReady();
  },[moving,failed,src,onReady]);
  useEffect(()=>{
    if(!crossing)return;
    const timer=setTimeout(()=>{
      focusAfterMove.current=walking.current===id;
      walking.current="";
      setShown({src,stop:byId(id)});
    },shown && !matchMedia("(prefers-reduced-motion: reduce)").matches ? (walking.current===id ? 470 : 360) : 0);
    return ()=>clearTimeout(timer);
  },[crossing,id,src,shown]);
  useEffect(()=>{
    if(!moving && focusAfterMove.current){
      root.current?.querySelector("canvas")?.focus({preventScroll:true});
      focusAfterMove.current=false;
    }
  },[moving]);
  useEffect(()=>{paint("");fail("");},[src]);
  const stop=byId(id);
  const keep=shown && (walking.current===id || shown.stop.id===id);
  const initial=keep && pose.current ? {
    ...pose.current, yaw:arrivalYaw(shown.stop,stop,pose.current.yaw),
    pitch:shown.stop.id===id ? pose.current.pitch : Math.max(-.12,Math.min(.12,pose.current.pitch)),
  } : !shown && entry?.id===id ? {yaw:entry.yaw-bearing(stop),pitch:entry.pitch,lens:1} : undefined;
  const layers=shown?[shown]:[];
  if(moving && failed!==src)layers.push({src,stop,initial});
  return <div className={s.layers} ref={root} data-step={crossing && walking.current===id}>
    {layers.map(shot=><Layer key={shot.src} shot={shot} enabled={enabled}
      active={!moving} incoming={shot.src!==shown?.src} visible={shot.src===shown?.src || crossing}
      remember={remember}
      onReady={()=>paint(shot.src)} onError={()=>fail(shot.src)}
      go={next=>{walking.current=next;onMove(next);}}/>)}
    {shown && <TourMap floor={floor} id={crossing && walking.current===id ? id : shown.stop.id} enabled={enabled} direction={direction} cone={cone}/>}
    {moving && !crossing && <div className={s.travel} data-loading={!!shown && failed!==src} role="status">
      {failed===src ? <>사진을 열지 못했어요. <button onClick={()=>fail("")}>다시 시도</button>
        {shown && shown.stop.id!==id && <button onClick={()=>onMove(shown.stop.id)}>돌아가기</button>}</> :
        stop.label+" 불러오는 중…"}</div>}
  </div>;
}

function Layer({shot,active,incoming,visible,enabled,remember,onReady,onError,go}:{
  shot:Shot; active:boolean; incoming:boolean; visible:boolean; enabled:string[];
  remember:(p:Pose,camera:PerspectiveCamera)=>void; onReady:()=>void; onError:()=>void; go:(id:string)=>void;
}) {
  const [initial]=useState(shot.initial);
  const markers=useRef(new Map<string,HTMLButtonElement>());
  const last=useRef<{camera:PerspectiveCamera;pose:Pose} | undefined>(undefined);
  const {stop}=shot;
  useEffect(()=>{
    if(active && last.current){
      remember(last.current.pose,last.current.camera);
      project(last.current.camera,stop,markers.current);
    }
  },[active,enabled,remember,stop]);
  function step(id:string){
    const button=markers.current.get(id);
    if(!button)return;
    const box=button.getBoundingClientRect();
    const layer=button.parentElement!;
    const x=box.left+box.width/2-layer.getBoundingClientRect().left;
    layer.style.setProperty("--step-x",x+"px");
    go(id);
  }
  return <div className={s.layer} onKeyDown={event=>{
    if(event.code!=="KeyW" || event.repeat || event.altKey || event.metaKey || event.ctrlKey ||
       !(event.target instanceof HTMLCanvasElement) || !active)return;
    const bounds=event.target.getBoundingClientRect();
    const center=bounds.left+bounds.width/2;
    let nearest="", best=Infinity;
    for(const [id,el] of markers.current){
      if(el.style.visibility!=="visible")continue;
      const b=el.getBoundingClientRect(),delta=Math.abs(b.left+b.width/2-center);
      if(delta<best){nearest=id;best=delta;}
    }
    if(nearest){event.preventDefault();step(nearest);}
  }} inert={!active} data-visible={visible} data-incoming={incoming}>
    <Panorama src={shot.src} initial={initial} shift={lensShift(stop.id)}
      photoName={"joinus-"+stop.id+"-frame.jpg"} onReady={onReady} onError={onError}
      onFrame={(camera,pose)=>{
        last.current={camera,pose};
        if(active){remember(pose,camera);project(camera,stop,markers.current);}
      }}/>
    {active && neighbors(stop.id,enabled).map(id=>
      <button key={id} className={s.marker} aria-label={byId(id).label+" 이동"}
        ref={el=>{if(el)markers.current.set(id,el);else markers.current.delete(id);}}
        onClick={()=>step(id)}><ChevronUp aria-hidden/>{byId(id).label}</button>)}
  </div>;
}
