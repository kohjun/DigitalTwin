"use client";

import { useId, useRef, useState } from "react";
import { Grid2X2, Columns3 } from "lucide-react";
import type { ArraySpec } from "@/lib/seatArray";
import "./seat-array.css";

export type Arrangement = ArraySpec | "x" | "y";
type Props = {
  onOpenChange?:(open:boolean)=>void;
  count:number; error:string; busy?:boolean;
  onPreview:(request:Arrangement|null)=>void;
  onApply:()=>void|boolean|Promise<void|boolean>;
};
const fields=[
  ["rows","행 수",1,61],["columns","열 수",1,61],
  ["gapX","좌우 간격 (cm)",0,1000],["gapY","앞뒤 간격 (cm)",0,1000],["aisle","중앙 통로 (cm)",0,1000],
] as const;
const initial={rows:"2",columns:"3",gapX:"20",gapY:"45",aisle:"0"};
type Key=keyof typeof initial;

export default function SeatArrayPanel({onOpenChange,count,error,busy,onPreview,onApply}:Props){
  const id=useId();
  const [open,toggle]=useState(false);
  const [values,setValues]=useState(initial);
  const [direction,setDirection]=useState<1|-1>(1);
  const [axis,setAxis]=useState<"x"|"y">("x");
  const [pending,setPending]=useState(false);
  const trigger=useRef<HTMLButtonElement>(null);
  const distribute=count>=3, locked=busy||pending;
  const title=distribute?"간격 분배":"반복 배치";
  const invalid=(v:typeof initial)=>fields.filter(([key,,min,max])=>{
    const n=Number(v[key]);return !v[key].trim()||!Number.isInteger(n)||n<min||n>max;
  });
  function update(v:typeof initial,dir:1|-1) {
    const total=+v.rows * +v.columns;
    if(invalid(v).length || total<2 || total>61){onPreview(null);return;}
    onPreview({rows:+v.rows,columns:+v.columns,gapX:+v.gapX/100,gapY:+v.gapY/100,aisle:+v.aisle/100,direction:dir});
  }
  function close(){
    onOpenChange?.(false);toggle(false);onPreview(null);
    requestAnimationFrame(()=>trigger.current?.focus({preventScroll:true}));
  }
  if(count<1||count===2)return null;
  if(!open)return <button className="seat-open" ref={trigger} type="button" disabled={busy}
    onClick={()=>{onOpenChange?.(true);toggle(true);if(distribute)onPreview(axis);else update(values,direction);}}>
    {distribute?<Columns3 size={16}/>:<Grid2X2 size={16}/>}{title}</button>;
  const total=+values.rows * +values.columns;
  const bad=invalid(values);
  const problem=distribute?error:bad.length?bad[0][1]+"에 "+bad[0][2]+"~"+bad[0][3]+" 사이 정수를 입력하세요.":
    total<2||total>61?"원본을 포함해 2~61개로 설정하세요.":error;
  function change(key:Key,value:string){
    const v={...values,[key]:value};
    setValues(v);update(v,direction);
  }
  return <section className="seat-array" aria-label={title} onKeyDown={e=>{
    if(e.key==="Escape"&&!locked){e.preventDefault();e.stopPropagation();close();}
  }}>
    <header><strong>{title}</strong><span>{distribute?count+"개 선택":!bad.length&&total<=61&&total>=2?"원본 포함 "+total+"개":"미리보기"}</span></header>
    {!distribute && <div className="seat-inputs">{fields.map(([key,label,min,max])=><div key={key}>
      <label htmlFor={id+key}>{label}</label>
      <input id={id+key} type="number" required min={min} max={max} step={1} inputMode="numeric" value={values[key]}
        disabled={locked} aria-invalid={bad.some(([k])=>key===k)} aria-describedby={id+"message"} onChange={e=>change(key,e.target.value)}/>
    </div>)}<div><label htmlFor={id+"dir"}>행 방향</label>
      <select disabled={locked} id={id+"dir"} value={direction} onChange={e=>{const dir=e.target.value==="1"?1:-1;setDirection(dir);update(values,dir);}}>
        <option value="1">앞쪽</option><option value="-1">뒤쪽</option>
      </select></div></div>}
    {distribute&&<div className="seat-axis">{(["x","y"] as const).map(k=>
      <button key={k} type="button" disabled={locked} aria-pressed={axis===k} onClick={()=>{setAxis(k);onPreview(k);}}>
        {k==="x"?"가로 균등":"세로 균등"}</button>)}</div>}
    <p role="status" id={id+"message"} data-error={!!problem}>{problem || (distribute?"양끝 가구는 고정하고 외곽 간격을 맞춥니다.":"가구 외곽 기준입니다. 중앙 통로는 열 사이 최소 폭이며 0이면 일반 간격을 씁니다.")}</p>
    <footer><button type="button" disabled={locked} onClick={close}>취소</button>
      <button type="button" disabled={locked||!!problem} onClick={async()=>{
        setPending(true);
        try{if(await onApply()!==false)close();}finally{setPending(false);}
      }}>적용</button></footer>
  </section>;
}
