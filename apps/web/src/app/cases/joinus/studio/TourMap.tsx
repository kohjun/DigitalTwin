import { neighbors } from "./tourNavigation";
import { useState, type RefObject } from "react";
import type { CollisionDoc } from "@/components/walkthrough/collision";
import stops from "./tourStops.json";
import s from "./studio.module.css";

const labels: Record<string,[number,number]>={
  hall:[8.6,15.8], lounge:[8.1,8.1], bar:[15.5,9.1],
  poker:[4.2,4.4], billiards:[17.7,19.1], entrance:[21.5,3.6],
};

export default function TourMap({floor,id,enabled,direction,cone,position}:{
  floor:CollisionDoc; id:string; enabled:string[];
  position?:RefObject<SVGGElement|null>;
  direction:RefObject<SVGGElement|null>; cone:RefObject<SVGPathElement|null>;
}) {
  const [large,setLarge]=useState(false);
  const here=stops.find(p=>p.id===id)??stops[0];
  const points=stops.filter(p=>enabled.includes(p.id));
  return <button className={s.miniMap} aria-expanded={large}
    aria-label={id?"미니맵 · 현재 "+here.label:"미니맵 · 자유 보행"} title={large?"미니맵 축소":"미니맵 확대"}
    onClick={()=>setLarge(!large)} onKeyDown={e=>{
      if(large && e.key==="Escape"){e.preventDefault();setLarge(false);}
    }}>
    <svg viewBox="-1 -23.5 27 24.8" aria-hidden="true">
      {floor.polygons.map((p,i)=><path key={i} fill="var(--brand-50)" fillRule="evenodd"
        stroke="#fff" strokeWidth=".22" strokeLinejoin="round"
        d={[p.outer,...p.holes??[]].map(r=>"M"+r.map(([x,y])=>x+","+-y).join("L")+"Z").join("")}/>)}
      {points.map(p=>neighbors(p.id,enabled).map(id=>{
        const q=points.find(x=>x.id===id);
        return q && id>p.id && <line key={id} x1={p.x} y1={-p.y} x2={q.x} y2={-q.y}
          stroke="var(--ui-accent)" strokeWidth=".29" strokeDasharray=".55 .28"/>;
      }))}
      {points.map(p=><circle key={p.id} cx={p.x} cy={-p.y} r={p.intermediate ? .32 : .57} stroke="white" strokeWidth=".19" fill="var(--ui-accent)"/>)}
      <g ref={position} className={s.mapPosition} style={position?undefined:{transform:"translate("+here.x+"px,"+-here.y+"px)"}}>
        <g ref={direction}>
          <path ref={cone} fill="var(--ui-accent)" fillOpacity=".45"/>
          <path d="M0 -2.1 L.99 -.04 L0 -.41 L-.99 -.04 Z" fill="#f6a62a" stroke="var(--ui-ink)" strokeWidth=".14"/>
        </g>
        <circle r=".78" fill="#ffb52a" stroke="var(--ui-ink)" strokeWidth=".21"/>
      </g>
      {large && points.map(p=>labels[p.id] && <text key={p.id} x={labels[p.id][0]} y={-labels[p.id][1]}
        textAnchor="middle" fontSize="1.13" fontWeight="750" paintOrder="stroke" stroke="#fff" strokeWidth=".29" fill="var(--ui-ink)">{p.label}</text>)}
    </svg>
  </button>;
}
