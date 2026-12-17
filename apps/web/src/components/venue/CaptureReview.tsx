import {useRef,useState} from "react";
import {useRouter} from "next/navigation";
import {api,type Point,type SizedProjectInput} from "@/lib/api";
import type {Shot} from "@/lib/floorCapture";
import {dist,edgeOf} from "@/lib/plan-geometry";
import {photoOpening} from "@/lib/photoOpening";
import type {Frame} from "./PhotoRoom";
import {CaptureImage} from "./CaptureImage";
import {CaptureModel} from "./CaptureModel";

type Opening=NonNullable<SizedProjectInput["openings"]>[number];
type Plan={width:number;depth:number;area:number;points:Point[];origin:Point;scale:number};
type Props={plan:Plan;frames:Frame[];shots:Shot[];name:string;setName:(n:string)=>void;ceiling:string;setCeiling:(v:string)=>void;
  saving:boolean;setSaving:(v:boolean)=>void;back:()=>void};
const empty:Opening={kind:"door",edge_index:0,offset_m:.15,width_m:.9,height_m:2.1,sill_m:0};
export function CaptureReview({plan,frames,shots,name,setName,ceiling,setCeiling,saving,setSaving,back}:Props){
  const [items,setItems]=useState<Opening[]>([]);
  const [draft,setDraft]=useState<Opening>(empty);
  const [uv,setUv]=useState<Point[]>([]);
  const [adding,setAdding]=useState(false);
  const [error,setError]=useState("");
  const [checked,setChecked]=useState(false);
  const request=useRef({key:"",id:""});
  const router=useRouter();
  const length=(i:number)=>dist(...edgeOf(plan.points,i));
  const change=(patch:Partial<Opening>)=>{setDraft({...draft,...patch});setUv([]);};
  const pick=(p:Point[],kind=draft.kind)=>{
    setUv(p);
    const found=p.length===2?photoOpening(shots[0],plan.points,plan.origin,plan.scale,[p[0],p[1]],kind):undefined;
    if(found)setDraft(found);
  };
  const end=draft.offset_m+draft.width_m;
  const issue=uv.length===1?"반대쪽 모서리를 찍어 주세요.":uv.length===2&&!photoOpening(shots[0],plan.points,plan.origin,plan.scale,[uv[0],uv[1]],draft.kind)?
    "같은 벽 위의 두 점을 고르세요. 문 아래쪽은 바닥에 맞춰 주세요.":
    ![draft.width_m,draft.height_m,draft.offset_m,draft.sill_m].every(Number.isFinite)||draft.width_m<.05||draft.height_m<.05||draft.offset_m<0||draft.sill_m<0?
    "폭과 높이는 5cm 이상, 시작 거리와 창턱은 0 이상이어야 합니다.":
    end>length(draft.edge_index)+1e-9?"벽보다 깁니다. 시작 거리와 폭을 줄이세요.":
    draft.height_m+draft.sill_m>+ceiling+1e-9?"천장 높이를 넘습니다. 높이를 확인하세요.":
    items.some(o=>o.edge_index===draft.edge_index&&o.offset_m<end-1e-9&&draft.offset_m<o.offset_m+o.width_m-1e-9)?"이미 놓은 문이나 창문과 겹칩니다.":"";
  async function save(){
    if(saving||adding||!checked)return;
    setSaving(true);setError("");
    try{
      const body={name:name.trim(),venue_type:"other",environment:"indoor" as const,width_m:plan.width,depth_m:plan.depth,
        ceiling_m:+ceiling,boundary_m:plan.points,openings:items};
      const key=JSON.stringify(body);
      if(key!==request.current.key)request.current={key,id:crypto.randomUUID()};
      const result=await api.createSizedProject({...body,request_id:request.current.id});
      router.replace("/layouts/"+result.layout_id+"?view=render");
    }catch(e){setSaving(false);setError(e instanceof Error?e.message:"공간을 저장하지 못했습니다.");}
  }
  return <div className="fc">
    <div className="fc-row"><button disabled={saving} onClick={()=>{
      if(!items.length||window.confirm("경계를 다시 편집하면 추가한 문과 창문이 초기화됩니다. 계속할까요?"))back();
    }}>← 경계 편집</button><strong>{plan.points.length}면 · {plan.area.toFixed(2)} m²</strong></div>
    <div className="fc-work">
      <div>
        {adding&&<>
          <p>첫 장면에서 {draft.kind==="door"?"문의 왼쪽 바닥과 오른쪽 위":"창문 왼쪽 아래와 오른쪽 위"}를 찍거나 평면에서 벽을 선택하세요.</p>
          <CaptureImage url={frames[0].url} shot={shots[0]} pins={uv.map((p,i)=>({uv:p,label:String(i+1)}))}
            add={p=>pick(uv.length===2?[p]:[...uv,p])} move={(i,p)=>pick(uv.map((q,j)=>i===j?p:q))}/>
        </>}
        <CaptureModel points={plan.points} height={+ceiling} openings={adding&&!issue?[...items,draft]:items}
          activeWall={adding?draft.edge_index:undefined} onWall={adding?i=>change({edge_index:i}):undefined}/>
      </div>
      <div className="fc-summary">
        <label>공간 이름<input maxLength={200} disabled={saving} value={name} onChange={e=>setName(e.target.value)}/></label>
        <label>천장 높이 (m)<input type="number" disabled={saving} min={1} max={100} step="any" value={ceiling} onChange={e=>setCeiling(e.target.value)}/></label>
        {items.map((o,i)=><div className="fc-row" key={i}><span>{o.edge_index+1}번 벽 · {o.kind==="door"?"문":"창문"} {o.width_m} × {o.height_m} m</span>
          <button disabled={saving} onClick={()=>setItems(items.filter((_,j)=>i!==j))}>삭제</button></div>)}
        {!adding?<div className="fc-row">{(["door","window"] as const).map(kind=><button key={kind} disabled={saving||items.length>=64} onClick={()=>{
          const edge=plan.points.reduce((best,_,i)=>length(i)>length(best)?i:best,0);
          setDraft({...empty,edge_index:edge,kind,...(kind==="window"?{height_m:1.2,sill_m:.9,width_m:1.2}:{})});setUv([]);setAdding(true);setChecked(false);
        }}>{kind==="door"?"+ 문 추가":"+ 창문 추가"}</button>)}</div>:<>
          <label>설치할 벽<select value={draft.edge_index} onChange={e=>change({edge_index:+e.target.value})}>
            {plan.points.map((_,i)=><option key={i} value={i}>{i+1}번 · {length(i).toFixed(2)} m</option>)}</select></label>
          <div className="fc-fields">{([["offset_m","시작 거리"],["width_m","폭"],["height_m","높이"],["sill_m","창턱"]] as const)
            .filter(([key])=>key!=="sill_m"||draft.kind==="window").map(([key,label])=><label key={key}>{label} (m)
              <input type="number" step="any" min={0} value={Number.isFinite(draft[key])?draft[key]:""} onChange={e=>change({[key]:e.target.valueAsNumber})}/></label>)}</div>
          {issue&&<p role="status">{issue}</p>}
          <div className="fc-row"><button onClick={()=>setAdding(false)}>취소</button><button className="fc-primary" disabled={!!issue}
            onClick={()=>{setItems([...items,draft]);setAdding(false);}}>배치 확정</button></div>
        </>}
        {!adding&&<>
          <small>사진에서 가려진 부분은 비어 있습니다. 저장한 경계 전체에 벽이 생깁니다. 문은 외부로 연결됩니다.</small>
          <label className="fc-confirm"><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> 경계와 추정 치수를 확인했습니다</label>
          {items.some(o=>o.height_m+o.sill_m>+ceiling+1e-9)&&<p role="alert">문이나 창문이 천장보다 높습니다.</p>}
          <button className="fc-primary" disabled={!checked||saving||!name.trim()||!(+ceiling>=1&&+ceiling<=100)||items.some(o=>o.height_m+o.sill_m>+ceiling+1e-9)}
            onClick={save}>{saving?"저장 중…":"저장하고 가구 배치"}</button>
        </>}
        {error&&<p role="alert">{error}</p>}
      </div>
    </div>
  </div>;
}
