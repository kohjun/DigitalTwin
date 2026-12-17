import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Plus, X } from "lucide-react";
import { api, type PlacePreview, type Refinement } from "@/lib/api";
import Scene from "../event/LayoutScene";
import { draftOf } from "./conversation";
import { Plan } from "./SpacePreview";
import { areaOf, propose, section, type ReviewResult } from "./refinement";
import { dimensions, type Attachment, type SpaceAgent } from "./useSpaceAgent";
import "./review.css";

const kinds=["전체","왼쪽 절반","오른쪽 절반","위쪽 절반","아래쪽 절반"];
const video=(file:File)=>file.type.startsWith("video/")||/\.(mov|mp4|webm)$/i.test(file.name);

function Original({asset}:{asset:Attachment}){
  const [url,setUrl]=useState("");
  const [broken,setBroken]=useState(false);
  useEffect(()=>{
    const src=URL.createObjectURL(asset.file);
    setUrl(src);
    return ()=>URL.revokeObjectURL(src);
  },[asset.file]);
  if(broken)return <p>브라우저에서 이 자료를 표시할 수 없습니다.</p>;
  if(/\.(dxf|pdf)$/i.test(asset.file.name))
    return <p>도면의 공간 구조는 평면에서 확인하세요.<br/>사진을 추가해 실내 모습과 비교할 수 있습니다.</p>;
  return url && (video(asset.file)?<video controls muted playsInline src={url} onError={()=>setBroken(true)}/>:
    <img alt={asset.plan?"첨부 도면":"실내 원본 사진"} src={url} onError={()=>setBroken(true)}/>);
}

function ReviewScene({model}:{model:PlacePreview}){
  const e=model.evidence,c=e?.coverage;
  const [top,setTop]=useState(false);
  const [mask,setMask]=useState(false);
  const unknown=c?.method==="floor" ? "미확인 "+ +(100-c.visible_percent).toFixed(1)+"%" :
    c?.method==="plan" ? "도면 기준 · 사진 범위 미확정" : "사진 위치 미확정";
  const items=model.doc.objects??[];
  const observed=items.filter(o=>o.id.startsWith("observed_")).length;
  const supplemented=items.filter(o=>o.id.startsWith("supplement_")).length;
  return <div className="rv-right">
    <div className="rv-row"><strong>{dimensions(model)}</strong>
      <div className="rv-switch">{["3D","평면"].map((name,i)=><button type="button" key={name}
        aria-pressed={top===!!i} onClick={()=>setTop(!!i)}>{name}</button>)}</div>
    </div>
    <div className="sa-canvas">
      <Scene floor={model.floor} glbUrl={model.glb_url} doc={model.doc} report={model.report}
        selectedId={null} selectedZoneId={null} placing={null} drawingZone={false} view={top?"top":"render"}
        showLabels={false} showNarrow={false} placeStructure={!!c} unseen={mask?c?.unseen:undefined} locked
        onSelect={()=>{}} onMove={()=>{}} onPlace={()=>{}} onDrawZone={()=>{}}/>
    </div>
    <div className="rv-row">
      <span>{unknown}</span>
      {!!c?.unseen.length && <label><input type="checkbox" checked={mask} onChange={ev=>setMask(ev.target.checked)}/>미확인 영역 표시</label>}
    </div>
    <div className="rv-info">자료 기반 {observed}개 · 추가 촬영 추정 {supplemented}개 · 기타 배치 {items.length-observed-supplemented}개</div>
    {!!e?.cameras?.length && <details><summary>시점 {e.views}개 · 공통 특징점 {e.landmarks}개</summary>
      {e.cameras.map(camera=><div key={camera.view}>시점 {camera.view} · 상대 회전 {+camera.yaw_deg.toFixed(1)}°
        {camera.reprojection_px!=null && " · 재투영 오차 "+ +camera.reprojection_px.toFixed(2)+"px"}
        {camera.assumed_lens && " · 렌즈 추정"}</div>)}</details>}
  </div>;
}

export default function ReviewDialog({agent:a}:{agent:SpaceAgent}){
  const dialog=useRef<HTMLDialogElement>(null),upload=useRef<HTMLInputElement>(null);
  const current=a.editModel!,active=a.active!,upper=active.links?.levels[a.index-1];
  const originals=(upper?upper.media:active.media)??[];
  const [extra,setExtra]=useState<Attachment[]>([]),[image,setImage]=useState(0);
  const media=[...originals,...extra],asset=media[image];
  const [values,setValues]=useState({width:"",depth:"",ceiling:"",wall:""});
  const [part,setPart]=useState(0),[turn,setTurn]=useState<Refinement["turn"]>(0);
  const [result,setResult]=useState<ReviewResult>(),[before,setBefore]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState("");
  const [compareOnly,setCompareOnly]=useState(false);
  const e=current.evidence,indoor=current.floor.spaces.some(s=>s.kind!=="outdoor");
  const canScale=indoor && !a.choices.some(c=>c.links) && e?.status==="applied" && !!e.sources?.length &&
    !e.sources.some(s=>s.kind==="plan") && !e.scaled && !current.place.source_label?.includes("공개 실사용 규격");
  const measured=Object.values(values).some(v=>!!v);
  const adding=!!extra.length && !compareOnly;
  const ceiling=current.floor.spaces.find(s=>s.kind!=="outdoor")?.ceiling_m;
  const displayed=result&&!before?result.model:current;
  const bounds=areaOf(current);
  const sectionOfPhoto=section(bounds,part);
  const aspect=current.place.width_m/current.place.depth_m;
  const scaledWidth=+values.width || (values.depth ? +(+values.depth*aspect).toFixed(4) : current.place.width_m);
  const scaledDepth=+values.depth || (values.width ? +(+values.width/aspect).toFixed(4) : current.place.depth_m);
  const cache=useRef<{files:Attachment[];model:PlacePreview}|null>(null);
  useEffect(()=>{
    const el=dialog.current!;el.showModal();
    return ()=>el.close();
  },[]);
  function reset(){setResult(undefined);setError("");setBefore(false);}
  function input(key:keyof typeof values,label:string,placeholder?:number,min=4,max=80){
    return <label>{label}<input type="number" min={min} max={max} step="any" inputMode="decimal"
      placeholder={placeholder!=null?String(+placeholder.toFixed(3)):"미지정"}
      value={values[key]} onChange={ev=>{reset();setValues({...values,[key]:ev.target.value});}}/></label>;
  }
  async function analyze(){
    if(busy)return;
    setBusy(true);reset();
    try{
      let observation;
      if(adding){
        if(cache.current?.files!==extra){
          const data=new FormData();
          extra.forEach(f=>data.append("files",f.file));
          data.set("category",current.place.category);
          cache.current={files:extra,model:await api.importPlace(data)};
        }
        observation=draftOf(cache.current.model).sketch;
      }
      const measures={width:+values.width||undefined,depth:+values.depth||undefined,
        ceiling:+values.ceiling||undefined,wall:+values.wall/100||undefined};
      // The server first applies the measured dimensions. Use the same
      // coordinates for a subregion even when just one side was supplied.
      const region=part && adding ? section(measures.width||measures.depth?
        [[0,0],[scaledWidth,scaledDepth]]:bounds,part):undefined;
      const next=await propose(a.choices,active,a.index,{measures,observation,turn,region,media:media.slice(-24)},api.refinePlace);
      setResult(next);
      dialog.current?.querySelector(".rv-right")?.scrollIntoView({block:"nearest"});
    }catch(e){setError(e instanceof Error && !(e instanceof TypeError)?e.message:"자료를 확인하지 못했습니다. 연결 상태를 확인하세요.");}
    finally{setBusy(false);}
  }
  const close=()=>a.setReviewing(false);
  return <dialog ref={dialog} className="rv" aria-labelledby="rv-title" onCancel={ev=>{ev.preventDefault();close();}}>
    <form onSubmit={ev=>{ev.preventDefault();void analyze();}}>
      <header><div><h2 id="rv-title">사진·실측 보정</h2><span>{upper?.name??(active.links?"1층":current.place.name)} · {active.title}</span></div>
        <button type="button" aria-label="보정 닫기" onClick={close}><X size={19}/></button></header>
      <div className="rv-content">
        <section className="rv-pair">
          <div className="rv-left">
            <div className="rv-row"><strong>{image>=originals.length && asset?"추가 자료":"원본 자료"}</strong>
              {media.length>1 && <div className="rv-pages">
                <button type="button" aria-label="이전 자료" onClick={()=>setImage((image+media.length-1)%media.length)}><ChevronLeft size={15}/></button>
                {image+1} / {media.length}
                <button type="button" aria-label="다음 자료" onClick={()=>setImage((image+1)%media.length)}><ChevronRight size={15}/></button>
              </div>}
            </div>
            <div className="rv-photo">{asset ? <Original asset={asset} key={image+asset.file.name}/> :
              <p>실내 사진이나 영상을 추가해<br/>현재 배치와 비교해 보세요.</p>}</div>
            <div className="rv-row"><button type="button" disabled={busy} onClick={()=>upload.current?.click()}><Plus size={15}/>사진·영상 추가</button>
              <input hidden type="file" multiple ref={upload} accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime,.mov"
                onChange={ev=>{
                  const files=Array.from(ev.target.files??[],file=>({plan:false,file}));ev.target.value="";
                  if(!files.length)return;
                  reset();setImage(media.length);setExtra([...extra,...files]);
                }}/>
              {extra.length>0 && <button type="button" disabled={busy} onClick={()=>{reset();setImage(0);setExtra([]);cache.current=null;}}>추가 취소</button>}
            </div>
            <div className="rv-info">원본은 프로젝트에 저장되지 않습니다. 새로고침하면 다시 선택해 주세요.</div>
          </div>
          <ReviewScene model={displayed}/>
        </section>
        <fieldset disabled={busy}>
          {extra.length>0 && <section className="rv-extra">
            <label><input type="checkbox" checked={!compareOnly} onChange={()=>{reset();setCompareOnly(!compareOnly);}}/>추가한 자료 {extra.length}개에서 가구 찾기</label>
            {adding && <div className="rv-area">
              <Plan model={current} region={sectionOfPhoto}/>
              <label>촬영 구역<select value={part} onChange={ev=>{reset();setPart(+ev.target.value);}}>
                {kinds.map((label,i)=><option key={label} value={i}>{label}</option>)}</select></label>
              <label>배치 회전<select value={turn} onChange={ev=>{reset();setTurn(+ev.target.value as Refinement["turn"]);}}>
                {[0,90,180,270].map(deg=><option key={deg} value={deg}>{deg}°</option>)}</select></label>
              <p>같은 구역을 촬영한 자료를 함께 분석합니다. 위치는 선택한 범위에 맞춰 추정하며 기존 가구와 통로는 유지합니다.</p>
            </div>}
          </section>}
          {indoor && <section className="rv-measures">
            <strong>실측값</strong>
            {canScale && <>{input("width","가로 (m)",scaledWidth)}{input("depth","세로 (m)",scaledDepth)}</>}
            {input("ceiling","천장 높이 (m)",ceiling,2.1,12)}
            {input("wall","벽 두께 (cm)",current.floor.wall_thickness_m?current.floor.wall_thickness_m*100:undefined,5,60)}
            <p>{!!values.width!==!!values.depth && "빈 변은 기존 비율로 계산합니다. "}
              {measured ? (a.index?"선택한 층의 치수와 편집 이력을 갱신합니다.":
                "모든 배치안의 기준 치수를 갱신합니다. "+(a.project?"저장한 원본을 유지하고 새 초안으로 엽니다.":"이전 배치 편집 이력은 초기화됩니다.")) :
                "확인한 값만 입력하세요. 빈칸은 현재 값을 표시합니다."}</p>
          </section>}
        </fieldset>
        {error && <p className="rv-error" role="alert">{error}</p>}
      </div>
      <footer>
        <div role="status">{busy?"공간과 가구를 확인하고 있습니다…":result?
          [before?"보정 전":"보정 후",values.ceiling?"천장 "+displayed.floor.spaces.find(s=>s.kind!=="outdoor")?.ceiling_m+"m":"",
            values.wall && displayed.floor.wall_thickness_m?"벽 "+ +(displayed.floor.wall_thickness_m*100).toFixed(2)+"cm":"",
            !before && adding?"가구 "+result.added+"개 추가 · "+result.skipped+"개 제외":""].filter(Boolean).join(" · "):
          "먼저 결과를 확인한 뒤 적용하세요."}</div>
        {result?<><button type="button" onClick={()=>setBefore(!before)}>{before?"보정 후 보기":"보정 전 보기"}</button>
          <button className="rv-primary" type="button" disabled={before} onClick={()=>a.applyReview(result)}>보정 적용</button></>:
          <button className="rv-primary" type="submit" disabled={busy||(!measured&&!adding)}>보정 미리보기</button>}
      </footer>
    </form>
  </dialog>;
}
