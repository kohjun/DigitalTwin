import {useRef} from "react";
import type {Point} from "@/lib/api";
import {ground,type Shot} from "@/lib/floorCapture";

const limit=(v:number)=>Math.max(0,Math.min(100,Math.round(v*100)/100));
type Pin={label:string;uv:Point};
function paths(pins:Pin[],shot:Shot){
  if(!shot.panorama)return [pins.map(p=>p.uv.join(",")).join(" ")];
  // A straight edge in metres projects as a curve across the panorama seam.
  const segments:string[]=[];
  for(let i=0;i<pins.length;i++){
    const a=ground(pins[i].uv,shot), b=ground(pins[(i+1)%pins.length].uv,shot);
    if(!a||!b)continue;
    let last=0,part:string[]=[];
    for(let j=0;j<=64;j++){
      const x=a[0]+(b[0]-a[0])*j/64,y=a[1]+(b[1]-a[1])*j/64;
      const u=50+Math.atan2(x,y)*50/Math.PI,v=50+Math.atan2(shot.height,Math.hypot(x,y))*100/Math.PI;
      if(j&&Math.abs(last-u)>50){segments.push(part.join(" "));part=[];}
      part.push(u+","+v);last=u;
    }
    segments.push(part.join(" "));
  }
  return segments;
}

export function CaptureImage({url,shot,pins,add,move,select,active,outline=false,closed=false}:{
  url:string;shot:Shot;pins:Pin[];add:(uv:Point)=>void;move:(i:number,uv:Point)=>void;
  select?:(i:number)=>void;active?:number;outline?:boolean;closed?:boolean;
}){
  const drag=useRef<{x:number;y:number;p:Point}|null>(null);
  return <div className="fc-photo" style={{aspectRatio:shot.aspect,maxWidth:53*shot.aspect+"vh"}}>
    <button className="fc-image" type="button" aria-label="사진에 점 추가" onClick={e=>{
      const rect=e.currentTarget.getBoundingClientRect();
      add(e.detail===0?[50,75]:[limit(100*(e.clientX-rect.left)/rect.width),limit(100*(e.clientY-rect.top)/rect.height)]);
    }}><img src={url} alt="" draggable={false}/></button>
    <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">
      {outline&&pins.length>1&&paths(pins,shot).map((ps,i)=>closed&&!shot.panorama?
        <polygon key={i} points={ps}/>:<polyline key={i} points={ps}/>)}
    </svg>
    {pins.map(({uv,label},i)=><button key={label} type="button" className="fc-pin" aria-label={label+"번 점, 방향키로 이동"}
      aria-pressed={i===active} style={{left:uv[0]+"%",top:uv[1]+"%"}} onFocus={()=>select?.(i)}
      onPointerDown={e=>{
        if(e.button!==0||!e.isPrimary)return;
        select?.(i);drag.current={x:e.clientX,y:e.clientY,p:uv};e.currentTarget.setPointerCapture(e.pointerId);
      }} onPointerMove={e=>{
        const d=drag.current,rect=e.currentTarget.parentElement?.getBoundingClientRect();
        if(!d||!rect||!e.currentTarget.hasPointerCapture(e.pointerId))return;
        move(i,[limit(d.p[0]+100*(e.clientX-d.x)/rect.width),limit(d.p[1]+100*(e.clientY-d.y)/rect.height)]);
      }} onLostPointerCapture={()=>{drag.current=null;}}
      onKeyDown={e=>{
        if(!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key))return;
        e.preventDefault();
        const n=e.shiftKey?1:.1;
        move(i,[limit(uv[0]+(e.key==="ArrowLeft"?-n:e.key==="ArrowRight"?n:0)),
          limit(uv[1]+(e.key==="ArrowUp"?-n:e.key==="ArrowDown"?n:0))]);
      }}><span>{label}</span></button>)}
  </div>;
}
