import { useEffect, useMemo, useRef, useState } from "react";
import { Check, X } from "lucide-react";
import { api, type PlacePreview } from "@/lib/api";
import { defaultDesigns, type RoomDesign } from "../three/roomDesign";
import { flightKeepout } from "../archviz/flight-geometry";
import { floorLabel } from "./levelEdits";
import { interiors, styleAction, styleRooms, themes, type InteriorStyle } from "./interiors";
import { ownerOf } from "./individualDesign";
import type { SpaceAgent } from "./useSpaceAgent";
import "./interiors.css";

// Small elevation studies show the fixtures and palette before changing a room.
function Swatch({theme}:{theme:keyof typeof interiors}){
  const lounge=theme==="lounge", wood=theme==="natural", gallery=theme==="gallery";
  const wall=wood?"#f5e8d0":lounge?"#865b48":gallery?"#f8f2e7":"#eee8df";
  const trim=wood?"#a3724e":lounge?"#e3b572":gallery?"#b69a79":"#373735";
  const ink=wood?"#6b543e":lounge?"#4f3026":gallery?"#926c50":"#343634";
  return <svg aria-hidden="true" viewBox="0 0 240 86" width="240" height="86" preserveAspectRatio="xMidYMid slice">
    <rect width="240" height="86" fill={wall}/>
    <path d="M0 0H240L211 10H29Z" fill="#fff3db" opacity=".7"/>
    <path d="M0 0L29 10V71L0 86ZM240 0L211 10V71L240 86Z" fill={ink} opacity=".13"/>
    <path d="M0 86L29 71H211L240 86Z" fill={wood?"#d7b087":lounge?"#5d392e":"#d3c5b6"}/>
    <path d="M30 12H210" stroke="#fff7cf" strokeWidth="4"/>
    <path d="M30 14H210" stroke={trim} strokeWidth="1.3"/>
    {(wood||lounge?[65,96]:[68,120,172]).map(x=><g key={x} transform={"translate("+x+" 4)"}>
      {wood||lounge ? <>
        <path d="M0 0V21" stroke={ink}/><circle cy="23" r={lounge?8:4.5} fill="#fff7cc"/>
        <path d={lounge?"M-5 16Q0 10 5 16ZM-8 23H8V24H-8Z":"M-12 24Q-8 13 0 14T12 24Z"} fill={trim}/>
      </>:<><ellipse rx="11" ry="2.5" fill={trim}/><ellipse cy="1.8" rx="10" ry="2" fill="white"/></>}
    </g>)}
    {(gallery?[72,120,168]:[lounge?148:wood?163:120]).map((x,i)=><g key={x} transform={"translate("+x+" 38)"}>
      <rect x="-15" y="-18" width="30" height="36" fill="#fffaf1" stroke={ink} strokeWidth="1.5"/>
      <circle cx={i===2?4:-3} cy="-3" r="8" fill={gallery?["#c1754e","#657765","#d8a56b"][i]:wood?"#859061":lounge?"#a9624d":"#565757"}/>
      <path d="M-12 14V6L-4 0L4 4L12 -4V14Z" fill={ink} opacity=".82"/>
    </g>)}
    {lounge && [119,177].map(x=><g key={x} transform={"translate("+x+" 36)"}>
      <ellipse rx="11" ry="17" fill="#ffd18c" opacity=".22"/><rect x="-2" y="-6" width="4" height="12" rx="2" fill="#fff4c9"/>
    </g>)}
    {wood && <g fill="#63734d"><path d="M48 64Q32 60 34 45Q46 47 48 59Q43 45 51 37Q58 48 51 59Q56 48 65 49Q64 61 48 64Z"/>
      <path d="M41 61H57L54 74H44Z" fill="#b37b56"/></g>}
    {(lounge||wood) && <path d="M67 73H166L184 82H50Z" fill={lounge?"#973e40":"#f0ddba"}/>}
    <path d={gallery?"M86 65H154M90 65V75M150 65V75":"M83 61H158M88 61V75M153 61V75"} stroke={ink} strokeWidth="3"/>
    <path d={gallery?"M83 64H157":"M80 60H161"} stroke={trim} strokeWidth="4"/>
  </svg>;
}

function RoomMap({model,id,select}:{model:PlacePreview;id:string;select:(value:string)=>void}){
  const spaces=model.floor.spaces.filter(s=>s.kind!=="outdoor");
  const points=spaces.flatMap(s=>s.boundary);
  const x=points.map(p=>p[0]), y=points.map(p=>p[1]);
  const left=Math.min(...x), top=Math.max(...y);
  const box=[left-.2,-top-.2,Math.max(...x)-left+.4,top-Math.min(...y)+.4];
  return <svg className="sa-style-map" aria-hidden="true" viewBox={box.join(" ")}>
    <g transform="scale(1,-1)">
      {spaces.map(room=><polygon key={room.id} points={room.boundary.join(" ")} fill={room.id===id?"#cca574":"#fff"}
        onClick={()=>select(room.id)} stroke="#775b39" strokeWidth="1.2" vectorEffect="non-scaling-stroke"/>)}
    </g>
  </svg>;
}

export type InteriorPreview=Pick<PlacePreview,"doc"|"report">;

function lighting(choice:InteriorStyle,existing?:RoomDesign,initial?:SpaceAgent["styling"]):RoomDesign {
  const base=existing?.style===choice ? existing : defaultDesigns[choice==="none"?"natural":choice];
  return {...base,brightness_pct:initial?.brightness_pct??base.brightness_pct,
    temperature_k:initial?.temperature_k??base.temperature_k};
}

export default function InteriorPicker({agent:a,model,onPreview}:{
  agent:SpaceAgent;model:PlacePreview;onPreview:(value?:InteriorPreview)=>void;
}){
  const dialog=useRef<HTMLDialogElement>(null);
  const rooms=useMemo(()=>styleRooms(model),[model]);
  const [id,setId]=useState(()=>{
    const selected=model.doc.objects.find(o=>o.id===a.selected);
    return a.styling?.roomId??(selected && ownerOf(model.floor,selected))??rooms[0].room.id;
  });
  const current=rooms.find(entry=>entry.room.id===id)??rooms[0];
  const [choice,setChoice]=useState<InteriorStyle>(a.styling?.theme??current.style??"natural");
  const [design,setDesign]=useState(()=>lighting(choice,current.design,a.styling));
  const [sample,setSample]=useState<InteriorPreview>();
  const [previewError,setPreviewError]=useState("");
  const [error,setError]=useState("");
  const floor=a.active?.links ? floorLabel(a.active.links,a.index) : model.floor.name;
  const close=()=>a.setStyling(undefined);
  const locked=!!a.busy;
  const selectRoom=(value:string)=>{
    const entry=rooms.find(target=>target.room.id===value);
    if(!entry || locked || id===value)return;
    const theme=a.styling?.theme??entry.style??"natural";
    setId(value);setChoice(theme);setDesign(lighting(theme,entry.design,a.styling));setError("");
  };
  const onlyLighting=choice===current.style && (design.brightness_pct!==current.design.brightness_pct ||
    design.temperature_k!==current.design.temperature_k);
  const index=a.index, building=a.assembled?.building;
  const sketch=index ? a.active?.links?.levels[index-1].sketch : a.active?.draft.sketch;
  const needsSample=choice!==current.style && (choice!=="none" || !!current.style);
  // Only a change of palette needs a placement pass. Sliders update the
  // existing materials and lights locally, without creating project revisions.
  useEffect(()=>{
    setSample(undefined);setPreviewError("");
    if(!needsSample || !sketch)return;
    const controller=new AbortController();
    const handle=setTimeout(async()=>{
      const reserved=building?.flights.filter(f=>f.from===index||f.to===index)
        .flatMap(f=>flightKeepout(f,index,building.levels[index].offset));
      try {
        const next=await api.previewInterior(sketch,styleAction(id,choice),reserved,controller.signal);
        if(!controller.signal.aborted)setSample(next);
      } catch {
        if(!controller.signal.aborted)setPreviewError("조명과 소품을 미리 불러오지 못했어요. 적용할 때 다시 시도해요.");
      }
    },160);
    return ()=>{clearTimeout(handle);controller.abort();};
  },[id,choice,needsSample,sketch,index,building]);
  const preview=needsSample ? sample : model;
  const objects=useMemo(()=>{
    const source=preview?.doc.objects??model.doc.objects;
    const yard=building?.levels[index].doc.objects?.slice(model.doc.objects?.length??0);
    return yard?.length ? [...source??[],...yard] : source;
  },[preview,model,building,index]);
  useEffect(()=>{
    // Drop late results, including the last frame of a cancelled drag.
    const frame=requestAnimationFrame(()=>{
      const {doc,report}=preview??model;
      const settings=choice==="none" ? doc.room_interiors : {...doc.room_interiors,[id]:design};
      onPreview({doc:{...doc,objects,room_interiors:settings},report});
    });
    return ()=>cancelAnimationFrame(frame);
  },[id,choice,design,model,preview,objects,onPreview]);
  useEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    return ()=>{el.close();onPreview(undefined);};
  },[onPreview]);
  return <dialog ref={dialog} className="sa-interior" aria-labelledby="sa-style-name"
    onCancel={e=>{e.preventDefault();if(!locked)close();}}>
    <header>
      <div><small>{floor}</small><h2 id="sa-style-name">인테리어 스타일</h2></div>
      <button type="button" aria-label="닫기" onClick={close} disabled={locked}><X size={19}/></button>
    </header>
    <div className="sa-style-room">
      {rooms.length===1?<><span>적용할 공간</span><strong>{current.room.name||current.room.id}</strong></>:<>
        <RoomMap model={model} id={id} select={selectRoom}/>
        <label>적용할 공간
          <select disabled={locked} value={id} id="sa-room-select" onChange={e=>selectRoom(e.target.value)}>
            {rooms.map(({room,style},i)=><option key={room.id} value={room.id}>
              {i+1}. {room.name||room.id}{style?" · "+interiors[style].label:""}
            </option>)}
          </select>
        </label>
      </>}
    </div>
    {current.style && choice===current.style && !onlyLighting && <div className="sa-detail-links">
      <button type="button" disabled={locked} onClick={()=>a.setStyling({roomId:id,tab:"finishes"})}>마감재 편집</button>
      <button type="button" disabled={locked} onClick={()=>a.setStyling({roomId:id,tab:"furniture",itemId:a.selected??undefined})}>가구 편집</button>
    </div>}
    <div className="sa-style-grid" role="group" aria-label="스타일 선택">
      {themes.map(theme=><button key={theme} type="button" aria-pressed={choice===theme}
        disabled={locked} onClick={()=>{
          if(choice!==theme){setChoice(theme);setDesign(lighting(theme,current.design,a.styling));}
          setError("");
        }}>
        <Swatch theme={theme}/>
        <span><b>{interiors[theme].label}</b><small>{interiors[theme].detail}</small></span>
        {choice===theme && <i><Check size={15} strokeWidth={3}/></i>}
      </button>)}
    </div>
    {choice!=="none" && <>
      <dl className="sa-finishes">
        <dt>마감</dt><dd>{design.floor_finish || design.wall_finish || design.ceiling_finish ? "개별 마감 적용 중" : interiors[choice].finish}</dd>
        <dt>가구</dt><dd>{interiors[choice].furniture}</dd>
      </dl>
      <div className="sa-lighting">
        <div><strong>조명</strong><button type="button" disabled={locked}
          onClick={()=>{setDesign(defaultDesigns[choice]);setError("");}}>기본값 복원</button></div>
        <label htmlFor="sa-brightness">밝기 <output htmlFor="sa-brightness">{design.brightness_pct}%</output></label>
        <input id="sa-brightness" type="range" min="0" max="200" step="1" value={design.brightness_pct}
          disabled={locked} aria-valuetext={design.brightness_pct+"%"} aria-label="조명 밝기"
          onChange={e=>{setDesign({...design,brightness_pct:e.target.valueAsNumber});setError("");}}/>
        <label htmlFor="sa-kelvin">색온도 <output htmlFor="sa-kelvin">{design.temperature_k} K</output></label>
        <input id="sa-kelvin" type="range" min="2200" max="6500" step="50" value={design.temperature_k}
          disabled={locked} aria-valuetext={design.temperature_k+" 켈빈"} aria-label="색온도"
          onChange={e=>{setDesign({...design,temperature_k:e.target.valueAsNumber});setError("");}}/>
        <div className="sa-kelvin-scale"><span>따뜻하게</span><span>시원하게</span></div>
      </div>
      <p>{!design.brightness_pct?"실내 조명을 껐어요. 자연광은 유지돼요.":onlyLighting?"가구와 소품은 그대로 두고 조명만 조절해요.":"가구 위치와 크기를 유지하고 조명과 소품은 빈자리에 배치해요."}</p>
    </>}
    {current.style && <p className="sa-style-now">현재 {interiors[current.style].label}{current.summary && " · "+current.summary}</p>}
    {choice==="none" && <p>마감과 가구를 원래대로 돌리고 자동 배치한 조명과 소품을 제거해요.</p>}
    {previewError && <p role="status">{previewError}</p>}
    {error && <p role="alert">{error}</p>}
    <footer>
      {current.style && choice!=="none" && <button type="button" disabled={locked} onClick={()=>a.applyInterior(styleAction(id,"none"),setError)}>스타일 해제</button>}
      <button type="button" className="sa-style-main" disabled={locked || (choice==="none" && !current.style)}
        onClick={()=>a.applyInterior(styleAction(id,choice,choice==="none"?undefined:design,onlyLighting),setError)}>
        {locked?"적용 중…":choice==="none"?"스타일 해제":onlyLighting?"조명 적용":current.style===choice?"다시 배치":"자동 배치"}
      </button>
    </footer>
  </dialog>;
}
