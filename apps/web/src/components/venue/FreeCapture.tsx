import {useState} from "react";
import dynamic from "next/dynamic";
import type {Point} from "@/lib/api";
import {align,capturePlan,type Mark,type Pair,type Shot} from "@/lib/floorCapture";
import type {Frame} from "./PhotoRoom";
import {CaptureImage} from "./CaptureImage";
import {CaptureModel} from "./CaptureModel";
import {CaptureReview} from "./CaptureReview";
import "./free-capture.css";

const Panorama=dynamic(()=>import("../event/Panorama"),{ssr:false});

type Props={frames:Frame[];panorama:boolean;back:()=>void;saving:boolean;setSaving:(v:boolean)=>void};
function startShot(f:Frame,panorama:boolean):Shot {
  return {aspect:f.aspect,panorama,height:1.5,fov:f.angle??Math.round(360/Math.PI*Math.atan(.68*Math.min(1,f.aspect))),pitch:0,roll:0};
}

export function FreeCapture({frames,panorama,back,saving,setSaving}:Props){
  const [shots,setShots]=useState(()=>frames.map(f=>startShot(f,panorama)));
  const [pairs,setPairs]=useState<Pair[]>(()=>frames.slice(1).map(()=>({from:[],to:[]})));
  const [index,setIndex]=useState(0);
  const [link,setLink]=useState(false);
  const [review,setReview]=useState(false);
  const [photo,setPhoto]=useState(panorama);
  const [marks,setMarks]=useState<Mark[]>(()=>frames[0].outline.map(uv=>({shot:0,uv})));
  const [selected,setSelected]=useState(0);
  const [ref,setRef]=useState("");
  const [ceiling,setCeiling]=useState("2.7");
  const [name,setName]=useState("사진으로 복원한 공간");
  const current=frames[index],shot=shots[index];
  const angles=current.outline.map(([u],i,pts)=>(u+(pts[i+1]?.[0]??pts[0][0]+100))/2);
  const centre=angles.sort((a,b)=>Math.abs(50-a)-Math.abs(50-b))[0]??50;
  const joined=align(shots,pairs);
  const connected=index<joined.maps.length;
  const plan=capturePlan(shots,pairs,marks,ref===""?undefined:Number(ref));
  const pins=marks.map((m,i)=>({...m,i,label:String(i+1)})).filter(m=>m.shot===index);
  const update=(patch:Partial<Shot>)=>setShots(shots.map((s,i)=>i===index?{...s,...patch}:s));
  const replace=(i:number,uv:Point)=>setMarks(marks.map((m,k)=>i===k?{...m,uv}:m));
  function edit(next:Mark[],focus:number){
    if(next[0]!==marks[0]||next[1]!==marks[1])setRef("");
    setMarks(next);setSelected(next.length?Math.max(0,focus):-1);
  }
  function pairChange(side:keyof Pair,points:Point[]){
    setPairs(pairs.map((pair,k)=>k===index-1?{...pair,[side]:points}:pair));
  }
  if(review&&plan.points)return <CaptureReview {...{plan,frames,shots,name,setName,ceiling,setCeiling,saving,setSaving}} back={()=>setReview(false)}/>;
  return <div className="fc">
    <div className="fc-row">
      <button onClick={back}>← 다시 선택</button>
      {frames.length>1&&<label>장면 <select value={index} onChange={e=>{
        const i=+e.target.value;setIndex(i);setLink(i>=joined.maps.length);
        setSelected(marks.findIndex(m=>m.shot===i));
      }}>{frames.map((f,i)=><option key={i} value={i}>{f.label} · {i<joined.maps.length?"연결됨":"연결 전"}</option>)}</select></label>}
      {index>0&&<button onClick={()=>setLink(!link)}>{link?"경계로 돌아가기":"기준점 맞추기"}</button>}
    </div>
    {link ? <>
      <p>두 사진에 모두 보이는 바닥 지점 두 곳을 같은 순서로 누르세요. 가구 다리와 바닥이 만나는 곳처럼 멀리 떨어진 점이 좋습니다.</p>
      <div className="fc-pair">{(["from","to"] as const).map((side,k)=>{
        const i=index-1+k, points=pairs[index-1][side];
        return <div key={side}>
          <div className="fc-row"><strong>{frames[i].label}</strong><button onClick={()=>pairChange(side,[])}>다시 찍기</button></div>
          <CaptureImage url={frames[i].url} shot={shots[i]} pins={points.map((uv,j)=>({uv,label:j?"B":"A"}))}
            add={p=>{if(points.length<2)pairChange(side,[...points,p]);}}
            move={(j,p)=>pairChange(side,points.map((q,n)=>j===n?p:q))}/>
        </div>;
      })}</div>
      <div className="fc-row"><p role="status">{connected?"연결 완료 · 기준 길이 차이 "+Math.round(100*Math.abs(1-joined.ratios[index-1]))+"%":
        index>joined.maps.length?"앞 장면부터 차례로 연결해 주세요.":joined.issue}</p>
        <button className="fc-primary" disabled={!connected} onClick={()=>setLink(false)}>경계 이어 그리기</button></div>
    </> : <div className="fc-work">
      <div>
        {panorama&&<div className="fc-row"><button aria-pressed={photo} onClick={()=>setPhoto(true)}>사진 시점</button>
          <button aria-pressed={!photo} onClick={()=>setPhoto(false)}>경계 편집</button></div>}
        {photo&&current.panoramaSrc?<div className="fc-lens">
          <Panorama src={current.panoramaSrc} heading={(centre-50)*Math.PI/50} photoName="room-view.jpg"/>
          <p>원본 사진을 수평으로 봅니다. 경계 편집에서 자동으로 찾은 모서리를 확인하세요.</p>
        </div>:<>
        <p>{panorama?"편집을 위해 사방을 펼친 화면입니다. 벽과 바닥이 만나는 점을 맞추세요.":"보이는 바닥만 추정합니다. 화면 끝이나 가구 앞의 선은 실제 벽인지 확인하세요."}</p>
        <CaptureImage shot={shot} url={current.url} pins={pins} outline closed={pins.length===marks.length}
          active={pins.findIndex(p=>p.i===selected)} select={k=>setSelected(pins[k].i)}
          add={uv=>{if(connected&&marks.length<128)edit([...marks,{shot:index,uv}],marks.length);}}
          move={(i,p)=>replace(pins[i].i,p)}/>
        <div className="fc-row fc-tools">
          <button disabled={!pins.some(p=>p.i===selected)} onClick={()=>edit(marks.filter((_,i)=>i!==selected),selected-1)}>선택점 삭제</button>
          <button onClick={()=>edit([],0)}>직접 그리기</button>
          <button disabled={!current.outline.length||!connected} onClick={()=>edit(current.outline.map(uv=>({shot:index,uv})),0)}>이 장면 자동 경계</button>
        </div>
        <small>{!connected?"먼저 기준점 맞추기로 장면을 연결하세요.":"사진을 눌러 마지막 점 뒤에 추가하고, 점을 끌거나 방향키로 옮기세요. 직접 그리기와 자동 경계는 전체 윤곽을 교체합니다."}</small>
        {marks.length>0&&<div className="fc-row">
          <label>모서리 <select value={selected} onChange={e=>{const i=+e.target.value;setIndex(marks[i].shot);setSelected(i);}}>
            {selected<0&&<option value={-1} disabled>선택</option>}{marks.map((m,i)=><option key={i} value={i}>{i+1} · {frames[m.shot].label}</option>)}</select></label>
          <button disabled={marks.length>=128||!marks[selected]||marks[selected].shot!==index} onClick={()=>{
            const a=marks[selected],b=marks[(selected+1)%marks.length];
            let dx=b.uv[0]-a.uv[0];if(panorama&&Math.abs(dx)>50)dx-=100*Math.sign(dx);
            const uv:Point=b.shot===index?[(a.uv[0]+dx/2+100)%100,(a.uv[1]+b.uv[1])/2]:[50,75];
            const copy=marks.slice();copy.splice(selected+1,0,{shot:index,uv});edit(copy,selected+1);
          }}>중간점 추가</button>
        </div>}</>}
      </div>
      <div className="fc-summary">
        <strong>복원 예상도 · {marks.length}개 모서리</strong>
        {plan.points&&<CaptureModel points={plan.points} height={+ceiling} openings={[]}/>}
        <p role="status">{plan.points?`추정 면적 ${plan.area.toFixed(2)} m²`:plan.error}</p>
        {plan.points&&<small>전체 범위 {plan.width.toFixed(2)} × {plan.depth.toFixed(2)} m · 첫 변 {(plan.baseline*plan.scale).toFixed(2)} m</small>}
        <div className="fc-fields">
          <label>첫 변 실측 (m)<input type="number" min=".05" step="any" placeholder="선택 · 1 → 2" value={ref} onChange={e=>setRef(e.target.value)}/></label>
          <label>천장 높이 (m)<input type="number" min={1} max={100} step="any" value={ceiling} onChange={e=>setCeiling(e.target.value)}/></label>
        </div>
        <small>{ref?"첫 변을 기준으로 전체 크기를 보정합니다.":"촬영 높이 기준 추정값입니다. 첫 두 점 사이의 실제 길이를 입력하면 크기를 보정합니다."}</small>
        {frames.length>1&&<p>경계에 사용한 장면 {new Set(marks.map(m=>m.shot)).size} / {frames.length}개 · 장면을 바꿔 모서리를 추가할 수 있습니다.</p>}
        {joined.ratios.length>0&&<small>연결 지점 사이의 길이 차이 최대 {Math.round(100*Math.max(...joined.ratios.map(r=>Math.abs(1-r))))}% · 촬영 각도와 실측 길이를 확인하세요.</small>}
        <button className="fc-primary" disabled={!plan.points||!(+ceiling>=1&&+ceiling<=100)} onClick={()=>setReview(true)}>문·창문과 치수 검토 →</button>
      </div>
    </div>}
    <fieldset><legend>{current.label} 촬영 정보</legend>
      <div className="fc-fields">
        <label>촬영 높이 (m)<input type="number" min=".2" max="10" step="any" value={shot.height||""} onChange={e=>update({height:+e.target.value})}/></label>
        {!panorama&&<>
          <label>가로 화각 (°)<input type="number" min={15} max={125} step="any" value={shot.fov||""} onChange={e=>update({fov:+e.target.value})}/></label>
          <label>아래로 기울기 (°)<input type="number" min={-70} max={85} step="any" value={shot.pitch} onChange={e=>update({pitch:+e.target.value})}/></label>
          <label>좌우 기울기 (°)<input type="number" min={-45} max={45} step="any" value={shot.roll} onChange={e=>update({roll:+e.target.value})}/></label>
        </>}
      </div>
      <small>바닥에서 렌즈까지의 높이를 입력하세요. 기본 1.5m{!panorama&&(current.angle?" · 사진 렌즈 정보 사용":" · 화각은 추정값")} · 수평 촬영 기준입니다.</small>
    </fieldset>
  </div>;
}
