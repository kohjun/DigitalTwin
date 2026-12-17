import {useEffect, useMemo, useRef, useState} from "react";
import {ArrowLeft, Check, X} from "lucide-react";
import type {PlacePreview} from "@/lib/api";
import {defaultFinish, type FinishId} from "../three/roomSurface";
import {furnitureLook} from "../three/furnitureGeometry";
import {roomDesigns} from "../three/roomDesign";
import {customAction, finishesOf, finishNames, materialNames, previewCustom, roomFurniture, samePiece, surfaces,
  type Finishes, type Piece, type Pieces} from "./individualDesign";
import type {SpaceAgent} from "./useSpaceAgent";
import {interiors, themes} from "./interiors";
import type {InteriorPreview} from "./InteriorPicker";

const colors=["#f6efdf","#d4b490","#996345","#553a2e","#a44436","#727e54","#416d84","#292829"];
const materials=Object.keys(materialNames) as (keyof typeof materialNames)[];
const finishes=Object.keys(finishNames) as FinishId[];

export default function DetailEditor({agent:a,model,onPreview,ceiling,onCeiling}:{
  agent:SpaceAgent;model:PlacePreview;onPreview:(preview?:InteriorPreview)=>void;
  ceiling:boolean;onCeiling:(active:boolean)=>void;
}) {
  const {tab,roomId:id="",itemId}=a.styling!;
  const room=model.floor.spaces.find(r=>r.id===id)!;
  const base=useMemo(()=>roomDesigns(model.floor,model.doc)[id],[model,id]);
  const items=useMemo(()=>roomFurniture(model,id),[model,id]);
  const [values,setValues]=useState<Finishes>(()=>finishesOf(base));
  const [changes,setChanges]=useState<Pieces>({});
  const [error,setError]=useState("");
  const panel=useRef<HTMLDivElement>(null);
  const item=items.find(i=>i.id===itemId)??items[0];
  const piece:Piece=item ? (Object.hasOwn(changes,item.id)?changes[item.id]:item.furniture_design??{}) : {};
  const look=item && furnitureLook(item.model_preset||item.type,base.style,piece);
  const action=customAction(id,base,values,items,changes);
  const disabled=!!a.busy;
  const {setStyling}=a;
  const level=a.assembled?.building.levels[a.index];
  const updatePiece=(change:Piece)=>{setError("");setChanges(old=>({...old,[item.id]:change}));};
  const switchTab=(tab:"finishes"|"furniture")=>{
    setStyling({roomId:id,tab,itemId:item?.id});
    onCeiling(false);
    panel.current?.scrollTo(0,0);
  };
  useEffect(()=>{
    const frame=requestAnimationFrame(()=>onPreview({doc:previewCustom(level?.doc??model.doc,id,base,values,changes),report:model.report}));
    return ()=>cancelAnimationFrame(frame);
  },[level,model,id,base,values,changes,onPreview]);
  useEffect(()=>{
    panel.current?.focus();
    return ()=>{onPreview(undefined);onCeiling(false);};
  },[onPreview,onCeiling]);
  useEffect(()=>{
    const escape=(e:KeyboardEvent)=>{if(!disabled && e.key==="Escape")setStyling(undefined);};
    window.addEventListener("keydown",escape);
    return ()=>window.removeEventListener("keydown",escape);
  },[disabled,setStyling]);

  return <div className="sa-interior sa-detail" ref={panel} role="dialog" tabIndex={-1} aria-label="상세 디자인">
    <header>
      <button type="button" aria-label="스타일로 돌아가기" title={action?"변경을 적용하거나 닫기로 취소하세요":"스타일로 돌아가기"}
        disabled={disabled || !!action} onClick={()=>setStyling({roomId:id})}><ArrowLeft size={19}/></button>
      <div><small>{room.name||id} · {interiors[base.style].label}</small><h2>상세 디자인</h2></div>
      <button type="button" aria-label="닫기" disabled={disabled} onClick={()=>setStyling(undefined)}><X size={19}/></button>
    </header>
    <div className="sa-detail-links">
      <button type="button" disabled={disabled} aria-pressed={tab==="finishes"} onClick={()=>switchTab("finishes")}>마감재</button>
      <button type="button" disabled={disabled} aria-pressed={tab==="furniture"} onClick={()=>switchTab("furniture")}>가구</button>
    </div>
    <fieldset disabled={disabled}>
      {tab==="finishes" ? <>
        {surfaces.map(({key,family,label})=>{
          const chosen=values[key],sample=chosen??defaultFinish(base.style,family);
          return <section key={key} className="sa-detail-field" role="group" aria-label={label+" 마감재"}>
            <div><b>{label}</b><span>{finishNames[sample]}{!chosen && " · 기본"}</span>
              {key==="ceiling_finish" && <button type="button" className="sa-roof-toggle" aria-pressed={ceiling}
                onClick={()=>onCeiling(!ceiling)}>{ceiling?"천장 열기":"천장 보기"}</button>}
              <button type="button" disabled={!chosen} onClick={()=>setValues({...values,[key]:undefined})}>기본값</button></div>
            <div className="sa-samples">{finishes.map(value=>
              <button type="button" key={value} aria-pressed={value===sample} onClick={()=>{
                setError("");setValues({...values,[key]:value});onCeiling(key==="ceiling_finish");
              }}>
                <i data-finish={value}>{value===sample && <Check size={14}/>}</i>{finishNames[value]}
              </button>)}</div>
          </section>;
        })}
      </> : !item || !look ? <p>이 방에 편집할 기본 가구가 없어요. 의자나 테이블을 먼저 추가해 주세요.</p> : <>
        <div className="sa-piece-picker">
          <label htmlFor="sa-piece">가구 선택</label>
          <select id="sa-piece" value={item.id} onChange={e=>setStyling({tab,roomId:id,itemId:e.target.value})}>
            {items.map((o,i)=><option value={o.id} key={o.id}>{i+1}. {o.label}{Object.hasOwn(changes,o.id) && !samePiece(changes[o.id],o.furniture_design)?" · 변경":""}</option>)}
          </select>
        </div>
        <p>3D 화면에서도 이 방의 가구를 눌러 선택할 수 있어요.</p>
        <section className="sa-detail-field">
          <div><b>디자인</b><span>{piece.style?"개별 지정":"공간 스타일"}</span>
            <button type="button" disabled={!piece.style} onClick={()=>updatePiece({...piece,style:undefined})}>기본값</button></div>
          <div className="sa-piece-styles">{themes.map(theme=>
            <button type="button" key={theme} aria-pressed={theme===look.theme}
              onClick={()=>updatePiece({...piece,style:theme})}>{interiors[theme].label}</button>)}</div>
        </section>
        <section className="sa-detail-field">
          <div><b>본체 재질</b><button type="button" disabled={!piece.material}
            onClick={()=>updatePiece({...piece,material:undefined})}>기본값</button></div>
          <div className="sa-samples">{materials.map(material=>
            <button type="button" key={material} aria-pressed={material===look.surface}
              onClick={()=>updatePiece({...piece,material})}>
              <i data-finish={material}>{material===look.surface && <Check size={14}/>}</i>{materialNames[material]}</button>)}</div>
        </section>
        <section className="sa-detail-field">
          <div><b>본체 색상</b><span>{look.body.toUpperCase()}</span>
            <button type="button" disabled={!piece.color} onClick={()=>updatePiece({...piece,color:undefined})}>기본값</button></div>
          <div className="sa-colors">{colors.map(color=>
            <button type="button" key={color} aria-label={color} style={{backgroundColor:color}}
              aria-pressed={color===look.body} onClick={()=>updatePiece({...piece,color})}/>)}
            <label title="직접 선택"><input type="color" aria-label="본체 색상 직접 선택" value={look.body}
              onChange={e=>updatePiece({...piece,color:e.target.value})}/>+</label></div>
        </section>
        {!samePiece(piece,{}) && <button className="sa-detail-ceiling" type="button"
          onClick={()=>updatePiece({})}>이 가구를 공간 스타일로 복원</button>}
      </>}
    </fieldset>
    {error && <p role="alert">{error}</p>}
    <footer>
      <button type="button" disabled={disabled} onClick={()=>setStyling(undefined)}>취소</button>
      <button type="button" className="sa-style-main" disabled={disabled || !action} onClick={()=>action && a.applyInterior(action,setError)}>
        {disabled?"적용 중…":"변경 적용"}
      </button>
    </footer>
  </div>;
}
