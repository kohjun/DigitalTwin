import { useFrame, type RootState } from "@react-three/fiber";
import { Move, RotateCw } from "lucide-react";
import { useEffect, useRef, type RefObject, type PointerEvent as ReactPointerEvent } from "react";
import * as THREE from "three";
import { moveSelection, type Furniture } from "./studioLayout";
import s from "./studio.module.css";

export type HandleEdit = {
  base:Furniture[];
  ids:ReadonlySet<string>;
  preview:(items?:Furniture[])=>void;
  commit:(items:Furniture[])=>void;
  snap:boolean;
  warning:string;
};
type Drag = { pointer:number; start:THREE.Vector3; x:number; y:number; rotating:boolean; moved:boolean;
  base:Furniture[];ids:ReadonlySet<string>;anchor:Furniture;next?:Furniture[]; unlock:()=>void };

export type Binding = {element:HTMLDivElement|null; state?:RootState};
type Link = RefObject<Binding>;

export function ProjectHandles({item,link}:{item:Furniture;link:Link}){
  useFrame(state=>{
    const {camera,size}=state, el=link.current.element;
    link.current.state=state;
    if(!el)return;
    const p=new THREE.Vector3(item.x,1,-item.y).project(camera);
    const x=Math.max(84,Math.min(size.width-84,(1+p.x)*size.width/2));
    const y=Math.max(98,Math.min(size.height-12,(1-p.y)*size.height/2));
    el.style.visibility=Math.abs(p.x)>1.1||Math.abs(p.y)>1.1?"hidden":"visible";
    el.style.transform="translate("+x+"px,"+y+"px) translate(-50%,-50%)";
  });
  return null;
}

export default function FurnitureHandles({item,edit,link}:{item:Furniture;edit:HandleEdit;link:Link}) {
  const gesture=useRef<Drag|null>(null);
  const cancelPreview=edit.preview;
  function floor(clientX:number,clientY:number){
    if(!link.current.state)return null;
    const {camera,gl}=link.current.state;
    const {left,top,width,height}=gl.domElement.getBoundingClientRect();
    const ray=new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(2*(clientX-left)/width-1,1-2*(clientY-top)/height),camera);
    return ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0,1,0),0),new THREE.Vector3());
  }
  useEffect(()=>{
    const cancel=()=>{
      const d=gesture.current;
      if(!d)return;
      gesture.current=null;
      d.unlock();cancelPreview();
    };
    const escape=(e:KeyboardEvent)=>{if(gesture.current&&e.key==="Escape"){e.preventDefault();cancel();}};
    window.addEventListener("keydown",escape,true);
    window.addEventListener("blur",cancel);
    return ()=>{window.removeEventListener("keydown",escape,true);window.removeEventListener("blur",cancel);cancel();};
  },[cancelPreview]);
  function begin(e:ReactPointerEvent<HTMLButtonElement>,rotating:boolean){
    const start=floor(e.clientX,e.clientY);
    if(!start || !e.isPrimary || e.button!==0 || gesture.current)return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const controls=link.current.state?.controls;
    const orbit=controls && "enabled" in controls && typeof controls.enabled==="boolean"?controls:null;
    const wasEnabled=orbit?.enabled;
    if(orbit)orbit.enabled=false;
    gesture.current={pointer:e.pointerId,start,x:e.clientX,y:e.clientY,rotating,moved:false,
      base:edit.base,ids:edit.ids,anchor:item,unlock:()=>{if(orbit)orbit.enabled=wasEnabled;}};
  }
  function move(e:ReactPointerEvent<HTMLButtonElement>){
    const d=gesture.current;
    if(!d||e.pointerId!==d.pointer)return;
    const dx=e.clientX-d.x,dy=e.clientY-d.y;
    if(!d.moved && Math.hypot(dx,dy)<4)return;
    d.moved=true;
    const p=floor(e.clientX,e.clientY);
    if(!p)return;
    const step=e.shiftKey?1:15;
    const degrees=d.rotating?Math.round(-dx/step)*step:0;
    const grid=edit.snap&&!e.altKey?10:100;
    const snap=(n:number)=>d.rotating?0:Math.round(n*grid)/grid;
    d.next=moveSelection(d.base,d.ids,snap(p.x-d.start.x),snap(d.start.z-p.z),degrees,d.anchor);
    edit.preview(d.next);
  }
  function end(e:ReactPointerEvent<HTMLButtonElement>,save:boolean){
    const d=gesture.current;
    if(!d||d.pointer!==e.pointerId)return;
    gesture.current=null;
    d.unlock();edit.preview();
    if(!save)return;
    if(d.next)edit.commit(d.next);
    else if(d.rotating)edit.commit(moveSelection(d.base,d.ids,0,0,-90,d.anchor));
  }
  return <div ref={el=>{link.current.element=el;}} className={s.handleAnchor}>
    <div className={s.handles} role="group" aria-label="3D 가구 조작">
      {([false,true] as const).map(turn=><button key={String(turn)} type="button"
        aria-label={turn?"3D 가구 회전":"3D 가구 이동"}
        title={turn?"좌우로 끌어 회전 · 클릭 90° · Shift 정밀 회전":"끌어 이동 · Alt 정밀 이동"}
        onPointerDown={e=>begin(e,turn)} onPointerMove={move} onPointerUp={e=>end(e,true)}
        onLostPointerCapture={e=>end(e,false)} onPointerCancel={e=>end(e,false)}
        onClick={e=>{if(e.detail===0 && turn)edit.commit(moveSelection(edit.base,edit.ids,0,0,-90,item));}}>
        {turn?<RotateCw size={17}/>:<Move size={17}/>}{turn?"회전":"이동"}
      </button>)}
    </div>
    {gesture.current?.moved && <output className={s.dragValue} data-error={!!edit.warning}>
      {edit.warning || (gesture.current.rotating?item.angle+"°":item.x.toFixed(2)+" m · "+item.y.toFixed(2)+" m")}
    </output>}
  </div>;
}
