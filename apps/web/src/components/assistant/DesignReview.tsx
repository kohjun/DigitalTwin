import {useEffect,useMemo,useRef,useState} from "react";
import {Check, Plus, X} from "lucide-react";
import {choiceLimit,type Choice} from "./conversation";
import {changedItems,designReport,type DesignRoom} from "./designReport";
import {interiors,themes} from "./interiors";
import {roomDesigns,type Theme} from "../three/roomDesign";
import type {SpaceAgent} from "./useSpaceAgent";
import DesignScene from "./DesignScene";
import "./design-review.css";

const attributes=[
  ["스타일","style"],["바닥","floor"],["벽","wall"],["천장","ceiling"],
  ["밝기","brightness"],["색온도","temperature"],
] as const;
function RoomComparison({a,b}:{a?:DesignRoom;b?:DesignRoom}){
  const changes=a && b ? changedItems(a,b) : undefined;
  const oldItems=new Map(a?.items.map(item=>[item.id,item]));
  const newItems=new Map(b?.items.map(item=>[item.id,item]));
  return <section className="dr-room">
    <h3>{a?.name??b?.name}{changes!==undefined && <span>{changes ? "집기·소품 변경 "+changes+"건" : "집기·소품 동일"}</span>}</h3>
    <table aria-label={(a?.name??b?.name)+" 사양 비교"}>
      <thead><tr><th>항목</th><th>A</th><th>B</th></tr></thead>
      <tbody>{attributes.map(([name,key])=>{
        const cell=(room?:DesignRoom)=>{
          if(!room)return "공간 없음";
          const value=room[key];
          if(value==null)return "기본";
          return key==="brightness"?value+"%":key==="temperature"?value+" K":value;
        };
        const x=cell(a),y=cell(b);
        return <tr key={key} className={x!==y?"dr-changed":""}><th scope="row">{name}</th><td>{x}</td><td>{y}</td></tr>;
      })}</tbody>
    </table>
    {!!changes && a && b && <details>
      <summary>달라진 집기와 소품 보기</summary>
      <p>집기를 교체하면 이전 항목의 삭제와 새 항목의 추가를 각각 집계해요.</p>
      {Array.from(new Set([...oldItems.keys(),...newItems.keys()])).map(id=>{
        const left=oldItems.get(id),right=newItems.get(id);
        if(JSON.stringify(left)===JSON.stringify(right))return null;
        const moved=left && right && (left.x!==right.x||left.y!==right.y||left.rotation!==right.rotation);
        return <div key={id}>{[left,right].map((o,i)=>
          <div key={i}>{!o?"—":<>
            <b>{o.name}</b> {o.style} · {o.material} {o.color.startsWith("#") && <i style={{background:o.color}}/>} {o.color}
            {left?.size!==right?.size && <small>{o.size}</small>}
            {moved && <small>{o.x.toFixed(3)}, {o.y.toFixed(3)} m · {o.rotation}°</small>}
          </>}</div>)}</div>;
      })}
    </details>}
  </section>;
}

export default function DesignReview({agent:a,close}:{agent:SpaceAgent;close:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null);
  const [first,setFirst]=useState(a.pair?.[0]??a.selectedChoice);
  const [second,setSecond]=useState(a.pair?.[1]??a.choices.find(c=>c.draft.id!==first)?.draft.id);
  const [index,setIndex]=useState(a.index);
  const [ceiling,setCeiling]=useState(false);
  const [creating,setCreating]=useState(!second);
  const [space,setSpace]=useState("");
  const [theme,setTheme]=useState<Theme>();
  const [error,setError]=useState("");
  const busy=!!a.busy;
  const left=a.choices.find(c=>c.draft.id===first)??a.active!;
  const right=a.choices.find(c=>c.draft.id===second);
  const reportA=useMemo(()=>designReport(left),[left]);
  const reportB=useMemo(()=>right?designReport(right):[],[right]);
  const levels=Math.max(reportA.length,reportB.length);
  const roomsA=reportA[index]?.rooms??[],roomsB=reportB[index]?.rooms??[];
  const ids=Array.from(new Set([...roomsA,...roomsB].map(r=>r.id)));
  const source=index?left.links?.levels[index-1]:left.model;
  const rooms=source?.floor.spaces.filter(r=>r.kind!=="outdoor")??[];
  const room=rooms.find(r=>r.id===space)??rooms[0];
  const current=source && room && roomDesigns(source.floor,source.doc)[room.id]?.style;
  const alternative=theme && theme!==current ? theme : themes.find(t=>t!==current)!;
  const final=a.choices.find(c=>c.designFinal);
  useEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  function select(i:number,id:string){
    if(i===0){if(id===second)setSecond(first);setFirst(id);}
    else {if(id===first)setFirst(second!);setSecond(id);}
    setError("");setIndex(0);setSpace("");setTheme(undefined);
  }
  async function create(){
    const copy=await a.designVariant(left,index,room.id,alternative,setError);
    if(copy){setSecond(copy.draft.id);setCreating(false);setError("");}
  }
  function panel(choice:Choice,i:number){
    const side=i===0?"A":"B";
    return <section key={side} className="dr-side">
      <div className="dr-side-heading"><b>{side}</b>
        <select aria-label={side+" 시안"} value={choice.draft.id} disabled={busy} onChange={e=>select(i,e.target.value)}>
          {a.choices.map(c=><option key={c.draft.id} value={c.draft.id}>{c.title}{c.designFinal?" · 최종":""}</option>)}
        </select>
      </div>
      <div className="dr-viewport"><DesignScene choice={choice} index={index} ceiling={ceiling}/></div>
      <div className="dr-actions">
        <button type="button" disabled={busy} onClick={()=>{a.selectChoice(choice);close();}}>편집</button>
        <button type="button" className="dr-primary" disabled={busy || !!choice.pendingLinks}
          onClick={()=>{a.chooseDesign(choice.designFinal?undefined:choice);if(!choice.designFinal)close();}}>
          {choice.designFinal?<><Check size={14}/>최종 해제</>:side+"안 최종 선택"}</button>
      </div>
    </section>;
  }
  return <dialog ref={dialog} className="dr-dialog" aria-label="인테리어 시안 비교"
    onCancel={e=>{e.preventDefault();if(!busy)close();}}>
    <header>
      <h2>인테리어 시안 비교</h2>
      {final && <span>최종안 · {final.title}</span>}
      <button type="button" aria-label="비교 닫기" onClick={close} disabled={busy}><X size={20}/></button>
    </header>
    <div className="dr-bar">
      {levels>1 && <select aria-label="비교할 층" value={index} disabled={busy}
        onChange={e=>{setIndex(Number(e.target.value));setSpace("");setError("");}}>
        {Array.from({length:levels},(_,i)=><option key={i} value={i}>{reportA[i]?.name??reportB[i]?.name}</option>)}
      </select>}
      <button type="button" aria-pressed={ceiling} onClick={()=>setCeiling(!ceiling)}>{ceiling?"실내 보기":"천장 보기"}</button>
      {right && <button type="button" disabled={busy} onClick={()=>setCreating(!creating)}><Plus size={15}/>{creating?"추가 취소":"시안 추가"}</button>}
    </div>
    <div className="dr-columns">
      {panel(left,0)}
      {right && !creating ? panel(right,1) :
        <section className="dr-create">
          <h3>A안에서 새 시안 만들기</h3>
          <p>기존 안을 복제하고 선택한 방의 스타일만 바꿔요. 직접 지정한 가구 디자인은 유지돼요.</p>
          {rooms.length>0 ? <>
            <label>공간<select disabled={busy} value={room.id} onChange={e=>{setSpace(e.target.value);setError("");}}>
              {rooms.map(r=><option key={r.id} value={r.id}>{r.name||r.id}</option>)}</select></label>
            <label>새 스타일<select disabled={busy} value={alternative} onChange={e=>setTheme(e.target.value as Theme)}>
              {themes.filter(t=>t!==current).map(t=><option value={t} key={t}>{interiors[t].label}</option>)}</select></label>
            <p>{interiors[alternative].finish}</p>
            <button type="button" className="dr-primary" disabled={busy || a.choices.length>=choiceLimit} onClick={create}>
              {busy?"만드는 중…":a.choices.length>=choiceLimit?"배치안 한도에 도달했어요":"시안 만들기"}</button>
          </> : <p>A안에서 실내 공간이 있는 층을 선택해 주세요.</p>}
          {error && <p role="alert">{error}</p>}
        </section>}
    </div>
    {right && !creating && <>
      <p className="dr-caption">달라진 항목을 베이지색으로 표시했어요. 최종 선택은 모든 층에 적용돼요.</p>
      {ids.map(id=><RoomComparison key={id} a={roomsA.find(r=>r.id===id)} b={roomsB.find(r=>r.id===id)}/>)}
    </>}
    {(right?.pendingLinks||left.pendingLinks) && <p role="alert">불러오지 못한 층이 있는 안은 연결을 복구한 뒤 선택해 주세요.</p>}
  </dialog>;
}
