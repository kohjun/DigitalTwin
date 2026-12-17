"use client";

import {useId,useState} from "react";
import type {Point,SizedProjectInput} from "@/lib/api";

type Props={
  points:Point[];
  height:number;
  openings:NonNullable<SizedProjectInput["openings"]>;
  activeWall?:number;
  onWall?:(i:number)=>void;
};

const ink="var(--ui-ink)";
const polygon=(pts:Point[])=>"M"+pts.join("L")+"Z";

export function CaptureModel({points,height,openings,activeWall,onWall}:Props) {
  const [plan,setPlan]=useState(false);
  const [reverse,setReverse]=useState(false);
  const pattern=useId();
  if(points.length<3||points.some(([x,y])=>!Number.isFinite(x+y)))return null;
  const h=Number.isFinite(height)?Math.max(height,0):0;
  const side=reverse?-1:1;
  const project=([x,y]:Point,z=0):Point=>plan?[x,-y]:[side*(.866*x+.5*y),side*(.3*x-.52*y)-.8*z];
  const bounds=points.flatMap(p=>[project(p),project(p,h)]);
  const xs=bounds.map(p=>p[0]),ys=bounds.map(p=>p[1]);
  const x0=Math.min(...xs),x1=Math.max(...xs),y0=Math.min(...ys),y1=Math.max(...ys);
  const scale=Math.min(310/Math.max(x1-x0,.001),174/Math.max(y1-y0,.001));
  const pixel=(p:Point,z=0):Point=>{
    const [x,y]=project(p,z);
    return [180+(x-(x0+x1)/2)*scale,109+(y-(y0+y1)/2)*scale];
  };
  const area=points.reduce((sum,[x,y],i)=>{
    const [u,v]=points[(i+1)%points.length];
    return sum+x*v-y*u;
  },0);
  const walls=points.map((a,i)=>{
    const b=points[(i+1)%points.length],dx=b[0]-a[0],dy=b[1]-a[1];
    const length=Math.hypot(dx,dy);
    const along=(d:number,z=0)=>pixel([a[0]+dx*d/length,a[1]+dy*d/length],z);
    const from=pixel(a),to=pixel(b);
    const front=(to[0]-from[0])*area>0;
    const cutouts=openings.filter(o=>o.edge_index===i&&o.offset_m>=0&&o.width_m>0&&
      o.offset_m+o.width_m<=length+.001&&o.height_m>0&&o.sill_m+o.height_m<=h+.001);
    const selected=activeWall===i;
    const edge=selected?"#a04814":ink;
    const holes=cutouts.map(o=>{
      const a=o.offset_m,b=a+o.width_m,z=o.sill_m,t=z+o.height_m;
      return polygon([along(a,z),along(b,z),along(b,t),along(a,t)]);
    });
    return {i,from,to,front,length,selected,edge,along,cutouts,holes,top:[pixel(b,h),pixel(a,h)],order:from[1]+to[1]};
  }).filter(w=>w.length>0);
  return <figure style={{margin:0,padding:8,borderRadius:14,background:"var(--ui-paper)",color:ink}}>
    <div role="group" aria-label="복원 미리보기 시점" style={{display:"flex",gap:4,alignItems:"center",justifyContent:"center"}}>
      {["입체","평면",...(!plan?["반대편"]:[])].map((label,i)=>{
        const pressed=i===2?reverse:i===Number(plan);
        return <button key={label} type="button" aria-pressed={pressed}
          onClick={()=>i===2?setReverse(!reverse):setPlan(i===1)}
          style={{border:0,borderRadius:20,fontSize:13,fontWeight:650,color:pressed?"var(--ui-on-action)":ink,
            background:pressed?"var(--ui-action)":"var(--ui-paper)",minHeight:40,padding:"0 14px",cursor:"pointer"}}>{label}</button>;
      })}
    </div>
    <div style={{position:"relative",width:"100%",maxWidth:360,aspectRatio:"360/222",margin:"auto"}}>
      <svg viewBox="0 0 360 222" role="img" aria-label={plan?"복원한 공간의 평면과 벽 번호":"복원한 공간의 입체도와 개구부"}
        style={{display:"block",width:"100%",height:"100%"}} strokeLinejoin="round">
        <defs><pattern id={pattern} width="20" height="12" patternUnits="userSpaceOnUse" patternTransform={plan?undefined:"rotate(19)"}>
          <path d="M0 0H20M0 6H20M5 0V6M15 6V12" fill="none" stroke="#916943" strokeWidth=".6" opacity=".18"/>
        </pattern></defs>
        <path d={polygon(points.map(p=>pixel(p)))} fill="#b09c7c" transform="translate(0 4)" opacity=".48"/>
        <path d={polygon(points.map(p=>pixel(p)))} fill="#ead2ac" stroke="#886f51"/>
        <path d={polygon(points.map(p=>pixel(p)))} fill={`url(#${pattern})`}/>
        {walls.slice().sort((a,b)=>a.order-b.order).map(({i,front,from,to,selected,top,edge,cutouts,holes,along})=>
          <g key={i}>
            {!plan&&<g opacity={front&&!selected ? .23 : 1}>
              <path d={polygon([from,to,...top])+holes.join("")} fillRule="evenodd" fill={selected?"#efd4ad":to[1]>from[1]?"#fdfaf1":"#d9dfd0"} stroke={edge}/>
              {holes.map((d,j)=><path key={j} d={d} fill={cutouts[j].kind==="window"?"#a5d6dc":"none"} fillOpacity=".65" stroke={edge}/>)}
            </g>}
            <polyline points={[from,to].join(" ")} stroke={edge} strokeWidth={selected?4:plan?2.5:1.5}/>
            {cutouts.map((o,j)=><polyline key={j} points={[along(o.offset_m),along(o.offset_m+o.width_m)].join(" ")}
              stroke={o.kind==="window"?"#468ba6":"#fbf7ee"} strokeWidth={plan?5:2.5}/>)}
            {plan&&onWall&&<polyline points={[from,to].join(" ")} stroke="transparent" strokeWidth="19"
              style={{cursor:"pointer"}} onClick={()=>onWall(i)}/>}
          </g>)}
      </svg>
      {plan&&onWall&&walls.map(({i,selected,length,along,edge})=>{
        const [x,y]=along(length/2);
        return <button type="button" key={i} aria-label={`${i+1}번 벽 선택 · ${length.toFixed(2)} m`}
          aria-pressed={selected} onClick={()=>onWall(i)} style={{position:"absolute",top:y/222*100+"%",left:x/360*100+"%",
            transform:"translate(-50%,-50%)",border:"2px solid white",borderRadius:"50%",background:edge,color:"white",
            width:28,height:28,minHeight:28,fontSize:12,fontWeight:700,padding:0,cursor:"pointer"}}>{i+1}</button>;
      })}
    </div>
  </figure>;
}
