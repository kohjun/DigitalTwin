import { useRef } from "react";
import { Moon, Sun, Sunset } from "lucide-react";
import type { Look } from "./look";
import s from "./studio.module.css";

const presets=[
  ["밝은 낮",Sun,120,5200,75],
  ["따뜻한 저녁",Sunset,95,3300,115],
  ["라운지",Moon,65,2900,90],
] as const;
const controls=[
  ["brightness","전체 밝기",50,150,1,"%","어둡게","밝게"],
  ["warmth","색온도",2700,6500,100," K","따뜻하게","차갑게"],
  ["accent","강조등",0,150,1,"%","끄기","강하게"],
] as const;

export default function Lighting({look,preview,commit}:{
  look:Look;preview:(value?:Look)=>void;commit:(value:Look)=>void;
}) {
  const dragging=useRef<number|null>(null);
  return <div className={s.lighting}>
    <div className={s.presets} role="group" aria-label="조명 분위기">
      {presets.map(([name,Icon,brightness,warmth,accent])=>
        <button key={name} aria-pressed={look.brightness===brightness && look.warmth===warmth && look.accent===accent}
          onClick={()=>commit({...look,brightness,warmth,accent})}><Icon/>{name}</button>)}
    </div>
    {controls.map(([key,label,min,max,step,unit,low,high])=>
      <label key={key} className={s.control}>
        <span>{label}<b>{look[key]}{unit}</b></span>
        <input type="range" aria-label={label} aria-valuetext={look[key]+unit} min={min} max={max} step={step}
          value={look[key]} onPointerDown={e=>{
            if(!e.isPrimary || e.button!==0) return;
            dragging.current=e.pointerId;
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onChange={e=>{
            const next={...look,[key]:e.currentTarget.valueAsNumber};
            if(dragging.current!==null) preview(next); else commit(next);
          }}
          onPointerUp={e=>{
            if(dragging.current!==e.pointerId) return;
            dragging.current=null;
            commit({...look,[key]:e.currentTarget.valueAsNumber});
          }}
          onLostPointerCapture={e=>{
            if(dragging.current===e.pointerId) {dragging.current=null;preview();}
          }}/>
        <small><span>{low}</span><span>{high}</span></small>
      </label>)}
    <p>강조등은 벽과 테이블을 비추는 조명, 펜던트 조명의 밝기를 함께 조절합니다.</p>
  </div>;
}
