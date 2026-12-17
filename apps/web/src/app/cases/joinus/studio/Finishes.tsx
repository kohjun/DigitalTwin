import { Check } from "lucide-react";
import { colors, finishes, floors, walls, type Look } from "./look";
import s from "./studio.module.css";

const names={original:"기본",oak:"오크",walnut:"월넛",stone:"스톤",ivory:"아이보리",sage:"세이지",clay:"테라코타",charcoal:"차콜"};
function Swatches<T extends keyof typeof names>({title,options,value,change}:{
  title:string; options:readonly T[]; value:T; change:(value:T)=>void;
}) {
  return <fieldset className={s.finish}>
    <legend>{title}</legend>
    <div>{options.map(key=>
      <button key={key} aria-pressed={value===key} onClick={()=>change(key)}>
        <span style={{background:key==="original"?undefined:colors[key as keyof typeof colors]}}>
          {value===key && <Check/>}
        </span>{names[key]}
      </button>)}</div>
  </fieldset>;
}
export default function Finishes({look,change,id,highWalls,setHigh}:{
  look:Look;change:(next:Look)=>void;id:string;highWalls:boolean;setHigh:(value:boolean)=>void;
}) {
  return <>
    <Swatches title="바닥" options={floors} value={look.floor} change={floor=>change({...look,floor})}/>
    <Swatches title="벽" options={walls} value={look.wall} change={wall=>change({...look,wall})}/>
    <label className={s.wallToggle}><input type="checkbox" checked={highWalls} onChange={e=>setHigh(e.target.checked)}/>벽 높여 보기</label>
    {id && <Swatches title="선택 가구 마감" options={["original",...finishes] as const}
      value={look.furniture[id]??"original"} change={value=>{
        const furniture={...look.furniture};
        if(value==="original") delete furniture[id]; else furniture[id]=value;
        change({...look,furniture});
      }}/>}
  </>;
}
