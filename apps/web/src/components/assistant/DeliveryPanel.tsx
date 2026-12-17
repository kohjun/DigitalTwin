import {useEffect,useMemo,useRef,useState} from "react";
import {ClipboardCheck,Download,RefreshCw,X} from "lucide-react";
import {api,type Point} from "@/lib/api";
import type {SyncTarget} from "@/lib/projectSync";
import {bounds} from "../archviz/project-path";
import type {Choice} from "./conversation";
import {designFilename,type Handoff} from "./designFiles";
import {designSurvey,type SurveyEntry,type SurveyFloor} from "./designSurvey";
import {fieldCsv,fillStock,measurement,products,quote,roomName,steps,verifications,
  type Mode,type Product,type Worksheet} from "./delivery";
import {useTeamWorksheet} from "./useTeamWorksheet";
import TeamLink from "./TeamLink";
import "./delivery.css";

type Props={data:Handoff;choice:Choice;editionId:string;sync?:SyncTarget;autoOpen?:boolean};
const modes:Mode[]=["실측","견적","설치"];
const won=(n:number|null)=>n==null?"미확정":n.toLocaleString("ko-KR")+"원";

function download(data:Handoff,label:string,content:string,kind:"csv"|"svg"){
  const url=URL.createObjectURL(new Blob([content],{type:(kind==="csv"?"text/csv":"image/svg+xml")+";charset=utf-8"}));
  const link=document.createElement("a");
  link.href=url;link.download=designFilename(label+"-"+data.title,kind,data.version);
  document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}

function points(ring:Point[]){return ring.map(([x,y])=>x+","+-y).join(" ");}

function Plan({floor,selected,select,installation,caption}:{
  floor:SurveyFloor;selected?:SurveyEntry;select:(code:string)=>void;installation:boolean;caption:string;
}){
  const frame=bounds(floor.entries.flatMap(e=>e.points));
  const {minX,minY,width,depth}=frame;
  const unit=Math.max(width,depth)/45;
  const pad=unit*3;
  const box=[minX-pad,-minY-depth-pad,width+2*pad,depth+2*pad].join(" ");
  const visible=floor.entries.filter(e=>e.points.length);
  const labels=visible.filter(e=>e.kind!=="room" && (installation?e.kind==="furniture":e.kind!=="furniture" || e===selected));
  return <svg role="img" aria-label={caption} xmlns="http://www.w3.org/2000/svg" viewBox={box} style={{letterSpacing:0}}>
    <title>{caption}</title>
    <rect x={minX-pad} y={-minY-depth-pad} width={width+2*pad} height={depth+2*pad} fill="white"/>
    {visible.filter(e=>e.kind==="room").map(e=>
      <polygon key={e.code} points={points(e.points)} fill={selected===e?"#f4e6d2":"#fffdf9"}/>)}
    {floor.unseen.map((shape,i)=><polygon key={i} points={points(shape)} fill="#e7caa1" opacity=".55"/>)}
    {visible.map(e=>{
      if(e.kind==="room")return null;
      const picked=selected===e;
      const color=picked?"#85491e":e.kind==="opening"?"#d39b5c":"#8b7359";
      const choose=()=>{if(!installation || e.kind==="furniture")select(e.code);};
      return e.points.length===2?
        <polyline key={e.code} points={points(e.points)} stroke={color} strokeWidth={unit*(picked?.56:e.kind==="opening"?.42:.18)} onClick={choose}/>:
        <polygon key={e.code} points={points(e.points)} stroke={color} strokeWidth={unit*(picked?.24:.055)}
          fill={picked?"#dab07d":e.kind==="column"?"#a5835c":"#f3eadc"} onClick={choose}/>;
    })}
    {labels.sort((a,b)=>Number(a===selected)-Number(b===selected)).map(e=>{
      const box=bounds(e.points);
      const picked=e===selected;
      return <text key={e.code} x={box.minX+box.width/2} y={-box.minY-box.depth/2}
        textAnchor="middle" dominantBaseline="central" fontSize={unit*(picked?1.28:.93)} fontFamily="sans-serif"
        fontWeight={picked?"bold":"normal"} fill={picked?"#7d390c":"#463420"} stroke="white" strokeWidth={unit*.27}
        paintOrder="stroke" onClick={()=>select(e.code)}>{e.code}</text>;
    })}
    <text x={minX-pad*.7} y={-minY+pad*.75} fontSize={unit} fill="#5e4220">{caption}</text>
  </svg>;
}

type Edit={values:Worksheet;change:(diff:Worksheet)=>void};
function Inputs({entry:e,installation,values,change}:Edit & {entry:SurveyEntry;installation:boolean}){
  const note=e.code+(installation?"-install":"-note");
  return <div className="fd-entry">
    <h3>{e.code} · {e.name}</h3>
    {installation?<label>설치 상태<select value={values[e.code+"-status"]||steps[0]}
      onChange={ev=>change({[e.code+"-status"]:ev.target.value})}>
      {steps.map(step=><option key={step}>{step}</option>)}
    </select></label>:<p>발행 당시 근거 · {e.source}</p>}
    <div className="fd-metrics">
      {Object.entries(e.values).map(([label,planned])=>{
        const key=e.code+"-"+label;
        const {delta}=measurement(e,label,values);
        return <label key={key}>{label} <strong>{planned.toLocaleString("ko-KR")} mm</strong>
          {!installation && <><input type="text" inputMode={label.startsWith("중심 ")?"text":"numeric"} maxLength={9}
            value={values[key]??""} placeholder="현장 실측 (mm)" onChange={ev=>change({[key]:ev.target.value})}/>
          <small>{delta==null?(values[key]?"치수를 mm 정수로 입력하세요.":"미확인"):
            delta===0?"설계와 일치":"차이 "+(delta>0?"+":"")+delta+" mm"}</small></>}
        </label>;
      })}
    </div>
    <label>{installation?"설치·대체 기록":"실측 메모"}<input value={values[note]??""} maxLength={300}
      placeholder={installation?"누락 사유 또는 대체 제품":"실측일, 담당자 또는 수정이 필요한 부분"} onChange={ev=>change({[note]:ev.target.value})}/></label>
  </div>;
}

function Estimate({list,choice,values,change}:Edit & {list:Product[];choice:Choice}){
  const [info,setInfo]=useState("");
  const [pending,setPending]=useState(false);
  const previous=useRef(values);
  previous.current=values;
  async function importStock(){
    if(!choice.layout_id || choice.revision==null)return;
    setPending(true);
    try{
      const {stock}=await api.layoutRevision(choice.layout_id,choice.revision);
      const diff=fillStock(list,previous.current,stock);
      const n=Object.keys(diff).length;
      if(n)change(diff);
      setInfo(n?n+"개 품목에 팀 보유량을 채웠어요. 예약 수량과 현장 사용 가능 여부를 확인해 주세요.":
        "추가할 보유량이 없어요. 모델이 같고 마감이 다른 품목은 직접 나눠 입력해 주세요.");
    }catch{setInfo("팀 보유량을 불러오지 못했어요. 현장 사용 가능 수량을 입력해 주세요.");}
    finally{setPending(false);}
  }
  const amounts=list.map(p=>quote(p,values).amount);
  return <>
    <div className="fd-sub">
      <strong>확인 금액 {won(amounts.reduce<number>((sum,n)=>sum+(n??0),0))} · 미확정 {amounts.filter(x=>x==null).length}건</strong>
      {choice.layout_id && choice.revision!=null &&
        <button type="button" disabled={pending} onClick={importStock}>팀 보유량 불러오기</button>}
    </div>
    <p>모든 층에서 같은 사양을 모았어요. 보유량을 불러오면 기본 층에 연결된 팀 재고로 빈칸만 채워요. 실제 사용 가능한 수량으로 조정하세요.</p>
    <p>부족분은 단가, 출처와 기준일까지 확인해야 합산돼요. 대여 단가는 전체 이용 기간 기준이에요.</p>
    {info && <p role="status">{info}</p>}
    {!list.length && <p>발행된 집기가 없어요.</p>}
    {list.map(product=>{
      const {code,item,required,positions}=product;
      const q=quote(product,values);
      function field(k:string,label:string,kind:"number"|"date"|"text"){
        const key=code+"-"+k;
        return <label>{label}<input type={kind==="number"?"text":kind} inputMode={kind==="number"?"numeric":undefined}
          maxLength={kind==="number"?12:120} value={values[key]??""} placeholder={kind==="number"?"미확인":""}
          onChange={ev=>{if(kind!=="number" || /^\d*$/.test(ev.target.value))change({[key]:ev.target.value});}}/></label>;
      }
      return <details key={code} className="fd-estimate">
        <summary><b>{code} · {item.name}</b> · 필요 {required}개 · 부족 {q.shortage==null?"미확정":q.shortage+"개"} · {won(q.amount)}
          <small>{item.style} · {item.material} · {item.color} · {item.size}</small></summary>
        <p>설치 번호 {positions.join(", ")}</p>
        <div className="fd-prices">
          {field("stock","사용 가능 (개)","number")}
          <label>조달<select value={q.mode} onChange={ev=>change({[code+"-mode"]:ev.target.value})}>
            <option>구매</option><option>대여</option></select></label>
          {field("price","단가 (원)","number")}{field("source","단가 출처","text")}{field("date","기준일","date")}
        </div>
      </details>;
    })}
  </>;
}

const labels:Record<string,string>={note:"실측 메모",install:"설치 메모",status:"설치 상태",stock:"사용 가능 수량",
  price:"단가",source:"단가 출처",date:"기준일",mode:"조달 방식"};
function cellName(key:string){
  const check=key.match(/^floor-(\d+)(.+)$/);
  if(check)return (Number(check[1])+1)+"층 · "+check[2];
  const part=key.slice(key.lastIndexOf("-")+1);
  return key.slice(0,key.lastIndexOf("-"))+" · "+(labels[part]??part);
}
function cellValue(key:string,value?:string){
  if(key.startsWith("floor-"))return value?"확인":"미확인";
  return value||"비움";
}

type Sheet=ReturnType<typeof useTeamWorksheet>;
function SyncStatus({sheet:s,target}:{sheet:Sheet;target:SyncTarget}){
  const time=s.record?.updated_at;
  const label=s.busy || (s.error?"연결 확인 필요":!s.record?"불러오는 중":!s.record.can_edit?"읽기 전용":
    s.conflicts.length?"변경 확인 필요":s.dirty?"저장 대기":s.record.revision?"팀에 저장됨":"팀과 자동 공유");
  return <div className="fd-sync">
    <div role="status">
      <strong>{label}</strong>
      {time && !s.locked && <small>r{s.record?.revision} · {new Intl.DateTimeFormat("ko-KR",{
        timeZone:"Asia/Seoul",month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit",hour12:false,
      }).format(new Date(time))}</small>}
    </div>
    {!s.busy && !s.conflicts.length && (s.error || s.dirty) &&
      <button type="button" onClick={()=>void s.synchronize(!!s.error)}>
        {s.error?s.dirty?"저장 다시 시도":"다시 불러오기":"지금 저장"}
      </button>}
    <button type="button" disabled={!!s.busy} aria-label="팀 작업표 새로고침" title="팀 작업표 새로고침"
      onClick={()=>void s.synchronize(true)}><RefreshCw size={15}/></button>
    {s.record && !s.locked && <TeamLink target={target} view="sheet"/>}
  </div>;
}

function RecoveryTools({sheet:s}:{sheet:Sheet}){
  const {record,conflicts}=s;
  if(!record?.can_edit || s.locked)return null;
  if(conflicts.length)return <div className="fd-recover">
    <p role="alert">같은 항목을 다른 곳에서도 수정했어요. {conflicts.length}개 항목을 선택하면 저장돼요.</p>
    {conflicts.map(key=><section key={key}>
      <strong>{cellName(key)}</strong>
      <div className="fd-choice">
        <span>{cellValue(key,s.values[key])}</span>
        <button type="button" disabled={!!s.busy} onClick={()=>s.choose(key,true)}>내 값 적용</button>
        <span>{cellValue(key,record.values[key])}</span>
        <button type="button" disabled={!!s.busy} onClick={()=>s.choose(key,false)}>팀 값 적용</button>
      </div>
    </section>)}
  </div>;
  return s.copies.map(copy=><details className="fd-recover" key={copy.key}>
    <summary>{copy.legacy?"이 기기에 이전 작업표가 있어요":"이 기기에 미저장 기록이 있어요"} · {Object.keys(copy.draft.edits).length}개 항목</summary>
    <p>이 발행본에 해당하는 내 기록인지 확인하세요. 가져오면 팀과 공유되며, 서로 다른 값은 직접 선택할 수 있어요.</p>
    <div className="fd-old">{Object.entries(copy.draft.edits).map(([k,v])=>
      <p key={k}><b>{cellName(k)}</b> · {cellValue(k,v)}</p>)}</div>
    <button type="button" disabled={s.dirty || !!s.busy} onClick={()=>s.recover(copy)}>
      {copy.legacy?"이 기기 기록 가져오기":"미저장 기록 불러오기"}
    </button>
  </details>);
}

function fieldKeys(survey:SurveyFloor[],list:Product[]){
  const keys=new Set<string>();
  survey.forEach(({entries},index)=>{
    for(const check of verifications)keys.add("floor-"+index+check);
    for(const {code,values,kind} of entries){
      for(const field of Object.keys(values))keys.add(code+"-"+field);
      if(Object.keys(values).length)keys.add(code+"-note");
      if(kind==="furniture")keys.add(code+"-install").add(code+"-status");
    }
  });
  for(const {code} of list)
    for(const field of ["stock","mode","price","source","date"])keys.add(code+"-"+field);
  return keys;
}

function WorksheetView({data,choice,editionId,sync,dismiss}:Props & {dismiss:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null);
  const body=useRef<HTMLDivElement>(null);
  const survey=useMemo(()=>data.survey??designSurvey(choice,data.floors),[data,choice]);
  const list=useMemo(()=>products(choice,data,survey),[choice,data,survey]);
  const fields=useMemo(()=>fieldKeys(survey,list),[survey,list]);
  const sheet=useTeamWorksheet(editionId,sync,fields);
  const {values,change,editable}=sheet;
  const ready=!sync || (!!sheet.record && !sheet.locked);
  useEffect(()=>{
    const modal=dialog.current!;
    modal.showModal();
    return ()=>modal.close();
  },[]);
  useEffect(()=>{
    if(body.current && (sheet.conflicts.length || sheet.error))body.current.scrollTop=0;
  },[sheet.conflicts.length,sheet.error]);
  async function close(){
    if(await sheet.close())dismiss();
  }
  const [mode,setMode]=useState<Mode>("실측");
  const [index,setIndex]=useState(0);
  const [code,setCode]=useState("");
  const [unresolved,setUnresolved]=useState(false);
  const map=useRef<HTMLDivElement>(null);
  const installation=mode==="설치";
  const f=survey[index];
  const entries=f.entries.filter(e=>installation?e.kind==="furniture":Object.keys(e.values).length>0);
  function pending(e:SurveyEntry){
    return installation?values[e.code+"-status"]!=="설치 완료":
      Object.keys(e.values).some(key=>measurement(e,key,values).delta!==0);
  }
  const remaining=entries.filter(pending);
  const filtered=unresolved?remaining:entries;
  const selected=filtered.find(e=>e.code===code)??filtered[0];
  function select(value:string){setUnresolved(false);setCode(value);}
  const name=data.floors[index].name;
  const caption="DreyfussLab · v"+data.version+" · "+name+" · "+mode;
  return <dialog ref={dialog} aria-label="현장 작업표" className="fd-dialog"
    onCancel={ev=>{ev.preventDefault();ev.stopPropagation();void close();}}>
    <div className="fd-title"><h2>현장 작업표 · v{data.version}</h2>
      <button type="button" aria-label="현장 작업표 닫기" onClick={()=>void close()}><X size={18}/></button></div>
    <div className="fd-tools">
      <nav aria-label="현장 작업">{modes.map(m=><button type="button" key={m} aria-pressed={m===mode}
        onClick={()=>{setMode(m);setUnresolved(false);}}>{m}</button>)}</nav>
      <button type="button" disabled={!ready} onClick={()=>download(data,mode+"표",fieldCsv(mode,data,survey,list,values),"csv")}>
        <Download size={15}/>{mode}표 CSV</button>
    </div>
    {sync && <SyncStatus sheet={sheet} target={sync}/>}
    <div ref={body} className="fd-body">
      {sheet.error && <p role="alert">{sheet.error} {sheet.dirty && sheet.cached && "이 기기에 임시로 보관했어요."}</p>}
      {sheet.warning && <p role="alert">{sheet.warning}</p>}
      {ready && <>
      <p>{sync?sheet.record?.can_edit?"변경 사항은 이 발행본의 팀 작업표에 자동 저장돼요. 발행 원본은 그대로 유지돼요.":
        "팀원들이 공유한 현장 작업표예요. 편집 권한이 있으면 수정할 수 있어요.":"발행본은 그대로 유지돼요. 현장 기록은 이 브라우저에 버전별로 저장돼요."}</p>
      {sync && <RecoveryTools sheet={sheet}/>}
      {mode==="견적"?<fieldset disabled={!editable}><Estimate values={values} change={change} choice={choice} list={list}/></fieldset>:<>
        <div className="fd-sub">
          <select aria-label="현장 도면 층" value={index} onChange={e=>{setIndex(Number(e.target.value));select("");}}>
            {data.floors.map((floor,i)=><option key={i} value={i}>{floor.name}</option>)}
          </select>
          <button type="button" onClick={()=>{
            const svg=map.current?.querySelector("svg");
            if(svg)download(data,mode+"도-"+name,svg.outerHTML,"svg");
          }}><Download size={15}/>번호 도면 SVG</button>
        </div>
        <div className="fd-columns">
          <div>
            <div ref={map} className="fd-plan">
              <Plan floor={f} selected={selected} select={select} installation={installation} caption={caption}/>
            </div>
            <p>{f.coverage}{!!f.unseen.length && " · 진한 베이지 영역"} · 도면의 번호를 누르면 해당 항목을 열 수 있어요.</p>
            {f.alerts.map((text,i)=><p key={i}>{text}</p>)}
            {installation && <div className="fd-checks">{verifications.map(label=>{
              const key="floor-"+index+label;
              return <label key={label}><input type="checkbox" disabled={!editable} checked={!!values[key]} onChange={ev=>change({[key]:ev.target.checked?"1":""})}/>{label} 확인</label>;
            })}</div>}
          </div>
          <div>
            <label className="fd-filter"><input type="checkbox" checked={unresolved} onChange={ev=>setUnresolved(ev.target.checked)}/>
              {installation?"미설치·누락·대체":"미확인·차이"}만 보기 ({remaining.length} / {entries.length})</label>
            {selected?<><select aria-label="현장 항목" value={selected.code} onChange={ev=>setCode(ev.target.value)}>
              {filtered.map(e=><option value={e.code} key={e.code}>{e.code} · {roomName(data,index,e)} · {e.name}</option>)}</select>
              <fieldset disabled={!editable}><Inputs key={selected.code} entry={selected} installation={installation} values={values} change={change}/></fieldset></>:
              <p>표시할 항목이 없어요.</p>}
          </div>
        </div>
      </>}
      </>}
    </div>
  </dialog>;
}

export default function DeliveryPanel(props:Props){
  const [open,setOpen]=useState(false);
  const linked=useRef(false);
  useEffect(()=>{
    if(props.autoOpen && !linked.current){linked.current=true;setOpen(true);}
  },[props.autoOpen]);
  return <>
    <button type="button" onClick={()=>setOpen(true)}><ClipboardCheck size={15}/>실측 · 견적 · 설치</button>
    {open && <WorksheetView key={props.editionId} {...props} dismiss={()=>setOpen(false)}/>}
  </>;
}
