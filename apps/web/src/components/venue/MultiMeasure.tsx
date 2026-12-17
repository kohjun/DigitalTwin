import { useState } from "react";
import { ArrowRight } from "lucide-react";
import { fuseWalls, type WallFusion } from "@/lib/multiWall";
import type { Frame } from "./PhotoRoom";
import { WallMeasure } from "./WallMeasure";

type Size=NonNullable<WallFusion["size"]>;

function Model({size,poses,excluded,index}:WallFusion & {size:Size;index:number}) {
  const {width_m:w,depth_m:d,ceiling_m:h}=size;
  const k=Math.min(242/(w+.54*d),132/(h+.38*d));
  const point=(x:number,y:number,z:number)=>[16+k*(x+.54*(d-z)),154-k*(y+.38*(d-z))];
  const wall=[point(0,0,0),point(w,0,0),point(w,h,0),point(0,h,0)];
  const left=point(0,0,d),right=point(w,0,d);
  return <svg viewBox="0 0 275 170" role="img" aria-label="복원한 공간과 촬영 위치. 선택한 시점에서 기준 벽까지 선으로 표시됩니다.">
    <g stroke="#567968" strokeLinejoin="round">
      <polygon fill="#c8ddcf" points={wall.join(" ")}/>
      <polygon fill="#e1e9de" points={[wall[0],wall[3],point(0,h,d),left].join(" ")}/>
      <polygon fill="#fcf9f3" points={[wall[0],wall[1],right,left].join(" ")}/>
      <polyline fill="none" strokeDasharray="4 4" points={[wall[2],point(w,h,d),right].join(" ")}/>
    </g>
    {poses.map((p,i)=>{
      if(!p||excluded.includes(i))return null;
      const [x,y]=point(p.x,p.y,p.distance);
      return <g key={i}>
        {index===i && wall.map(([a,b],j)=><line key={j} x1={x} y1={y} x2={a} y2={b} stroke="#a57530" opacity=".65"/>)}
        <circle cx={x} cy={y} r={index===i?6:4} fill={index===i?"#b95314":"#234e3d"} stroke="white"/>
      </g>;
    })}
  </svg>;
}

export function MultiMeasure({frames,index,select,video,confirm}:{
  frames:Frame[];index:number;select:(i:number)=>void;video:boolean;confirm:(s:Size)=>void;
}) {
  const [values,setValues]=useState(()=>frames.map(f=>f.calibration));
  const [width,setWidth]=useState("");
  const [skip,setSkip]=useState<number[]>([]);
  const ids=frames.map((_,i)=>i).filter(i=>!skip.includes(i));
  const result=fuseWalls(ids.map(i=>({...values[i],aspect:frames[i].aspect,angle:Number(values[i].angle),
    behind:values[i].behind.trim()?Number(values[i].behind):NaN})),Number(width));
  const {size,issue,excluded,spread}=result;
  const ignored=(i:number)=>skip.includes(i)||excluded.includes(ids.indexOf(i));
  const frame=frames[index];
  return <>
    <div className="shot-grid" role="group" aria-label="측정할 장면">
      {frames.map((f,i)=><button key={f.url} type="button" aria-pressed={index===i} onClick={()=>select(i)}>
        <img src={f.url} alt=""/>{f.label}{ignored(i)?" · 제외":""}</button>)}
    </div>
    <div className="shot-hint">
      <span>각 장면에서 같은 벽을 맞추세요. 벽 폭은 공통입니다.</span>
      {frames.length>2 && <label><input type="checkbox" checked={skip.includes(index)}
        disabled={ids.length===2&&!skip.includes(index)}
        onChange={e=>setSkip(e.target.checked?[...skip,index]:skip.filter(i=>i!==index))}/> 이 장면 빼기</label>}
    </div>
    <WallMeasure key={frame.url} src={frame.url} aspect={frame.aspect} edges={frame.edges} suggestedAngle={frame.angle}
      onConfirm={confirm} multi={{value:values[index],width,setWidth,video,change:patch=>{
        setValues(old=>old.map((v,i)=>i===index?{...v,...patch}:video&&patch.angle!==undefined?{...v,angle:patch.angle}:v));
      }}}/>
    <div className="fusion-result">
      {size && <Model {...result} size={size} index={ids.indexOf(index)}/>}
      <div>
        <strong>{size? (ids.length-excluded.length)+"개 시점 복원 결과":"시점 맞추기"}</strong>
        <p role="status">{size?`폭 ${width} m · 깊이 ${size.depth_m} m · 높이 ${size.ceiling_m} m`:issue}</p>
        {size && <small>장면별 깊이 차이 {spread} m · 실제 오차는 화각과 실측값에 따라 달라집니다.</small>}
        {!!excluded.length && <p>{excluded.map(i=>frames[ids[i]].label).join(", ")} 자동 제외 · 중복 위치나 벽 모서리, 치수를 확인하세요.</p>}
      </div>
      <button type="button" className="gp-button" disabled={!size} onClick={()=>size&&confirm(size)}>치수 검토 후 공간 만들기 <ArrowRight size={16}/></button>
    </div>
  </>;
}
