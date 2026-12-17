import {useEffect,useMemo,useRef,useState} from "react";
import dynamic from "next/dynamic";
import {Archive,Check,Copy,Download,RefreshCw,X} from "lucide-react";
import {assemble} from "../archviz/connect-levels";
import {choiceLimit,openChoices,type Choice} from "./conversation";
import {editions,issuedData,dateLabel,decisions,issueError,targetLabel,type Edition,type EditionSummary} from "./editions";
import {editionChanges} from "./editionDiff";
import {designHtml} from "./designSheet";
import {designSurvey} from "./designSurvey";
import {ExportActions} from "./HandoffDialog";
import DeliveryPanel from "./DeliveryPanel";
import type {TeamRequest} from "@/lib/projectScope";
import OriginalView from "./OriginalView";
import {designFilename} from "./designFiles";
import type {FrozenModel} from "../archviz/editionV1";

const Cinema=dynamic(()=>import("../archviz/Tour"),{ssr:false});
type Props={id:string;initial?:Edition;count:number;close:()=>void;fork:(choice:Choice,title:string)=>void;
  teamSession?:boolean;requested?:TeamRequest};

function Compare({id,entry,list}:{id:string;entry:Edition;list:EditionSummary[]}){
  const [number,choose]=useState(list.find(item=>item.number<entry.number)?.number??list.find(item=>item.number!==entry.number)?.number);
  const [other,setOther]=useState<Edition>();
  const [error,setError]=useState("");
  useEffect(()=>{
    if(!number)return;
    let alive=true;
    setOther(undefined);setError("");
    editions.read(id,number).then(value=>{if(alive)setOther(value);}).catch(e=>{if(alive)setError(issueError(e));});
    return ()=>{alive=false;};
  },[id,number]);
  const changes=useMemo(()=>other && editionChanges(other.floors,entry.floors),[other,entry]);
  return <div className="ed-diffs">
    <label>비교 기준 <select value={number} onChange={e=>choose(+e.target.value)}>
      {list.filter(o=>o.number!==entry.number).map(o=><option key={o.number} value={o.number}>v{o.number} · {o.title}</option>)}
    </select></label>
    <p>v{number} → v{entry.number} · 마감, 조명과 품목표의 차이 {changes?.length??"…"}건</p>
    {error && <p role="alert">{error}</p>}
    {changes?.length===0 && <p>두 사양서의 공간별 설정과 집기 목록이 같아요. 벽체와 개구부는 각 버전의 3D에서 확인하세요.</p>}
    {changes?.map((change,i)=><article key={i}><b>{change.location}</b><span>{change.field}</span>
      <div><del>{change.old}</del> → <strong>{change.now}</strong></div></article>)}
  </div>;
}

function ReviewTools({id,entry,update}:{id:string;entry:Edition;update:(item:Edition)=>void}){
  const [review,allow]=useState(false);
  const [days,expiry]=useState(7);
  const [issued,setIssued]=useState<{href:string;id:string}>();
  const [copied,setCopied]=useState(false);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const data=issuedData(entry);
  async function manage(link?:string){
    if(busy)return;
    setBusy(true);setError("");
    try{
      if(link){
        await editions.revoke(id,entry.number,link);
        if(issued?.id===link)setIssued(undefined);
        update({...entry,links:entry.links.filter(l=>l.id!==link)});
      }else{
        const {token,...details}=await editions.share(id,entry.number,days,review);
        update({...entry,links:[details,...entry.links]});
        setCopied(false);setIssued({href:location.origin+"/share/edition#"+encodeURIComponent(token),id:details.id});
      }
    }catch(e){setError(issueError(e));}finally{setBusy(false);}
  }
  return <div className="ed-review">
    <h3>고객 검토 링크 · v{entry.number}</h3>
    <p>링크를 가진 분은 전체 층의 3D와 사양서를 볼 수 있어요. 제목, 공간 이름, 메모를 확인하고 링크를 직접 전달하세요. 전용 모델은 기본 형태로 표시될 수 있어요.</p>
    <div className="ed-row">
      <select aria-label="고객 권한" value={review?"review":"read"} onChange={e=>allow(e.target.value==="review")}>
        <option value="read">보기 전용</option><option value="review">의견과 승인 허용</option>
      </select>
      <select aria-label="링크 유효 기간" value={days} onChange={e=>expiry(+e.target.value)}>
        {[1,7,14,30].map(d=><option key={d} value={d}>{d}일</option>)}
      </select>
      <button disabled={busy} onClick={()=>manage()}>링크 만들기</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {issued && <><div className="ed-row">
      <input readOnly onFocus={e=>e.currentTarget.select()} aria-label="새 고객 링크" value={issued.href}/>
      <button onClick={async()=>{try{await navigator.clipboard.writeText(issued.href);setCopied(true);}
        catch{setError("주소를 선택해 복사해 주세요.");}}}>{copied?<Check size={15}/>:<Copy size={15}/>}{copied?"복사됨":"주소 복사"}</button>
    </div><p>주소는 지금만 표시돼요. 링크를 철회해도 내려받은 파일은 남아요.</p></>}
    {entry.links.map((link,i)=><div key={link.id} className="ed-link">
      <span>{link.id===issued?.id?"새 링크":"링크 "+(entry.links.length-i)} · {link.allow_review?"검토":"보기"} · {dateLabel(link.expires_at)} 만료</span>
      <button disabled={busy} onClick={()=>manage(link.id)}>철회</button>
    </div>)}
    <h3>검토 기록 · {entry.reviews.length}건</h3>
    {entry.reviews.map((r,i)=><article key={i}>
      <b>{decisions[r.decision]} · {r.author}</b><small>{dateLabel(r.created_at)}</small>
      <p>{targetLabel(data,r)}</p><div>{r.note}</div>
    </article>)}
  </div>;
}

function EditionView({id,entry,list,count,fork,update,teamSession,requested}:{entry:Edition;list:EditionSummary[];update:(e:Edition)=>void}&Pick<Props,"id"|"count"|"fork"|"teamSession"|"requested">){
  const link=requested?.edition===entry.number?requested:undefined;
  const [tab,select]=useState<"사양서"|"3D 공간"|"360° 원본"|"버전 비교"|"고객 검토">(link?.view==="walk"?"3D 공간":"사양서");
  const [loaded,setLoaded]=useState(false);
  const [exporting,setExporting]=useState(false);
  const [error,setError]=useState("");
  const frame=useRef<HTMLIFrameElement>(null);
  const choice=useMemo(()=>openChoices({choices:[entry.choice]})[0],[entry.choice]);
  const key=id+"/v"+entry.number;
  const data=useMemo(()=>({...issuedData(entry),survey:designSurvey(choice,entry.floors)}),[entry,choice]);
  const html=useMemo(()=>designHtml(data),[data]);
  const connected=useMemo(()=>choice.links && assemble(choice.model,choice.links),[choice]);
  const invalid=!entry.archive && connected?.errors[0];
  const [level,setLevel]=useState(invalid && link?.floor!==undefined && link.floor<data.floors.length?link.floor:0);
  const sync=useMemo(()=>teamSession?{venue:id,edition:entry.number}:undefined,[teamSession,id,entry.number]);
  const cached=useRef<Promise<ArrayBuffer>|null>(null);
  const [file,setFile]=useState<ArrayBuffer>();
  const [frozen,setFrozen]=useState<FrozenModel>();
  const [loadError,setLoadError]=useState("");
  const [attempt,retry]=useState(0);
  function bytes(){
    return cached.current??=editions.model(id,entry).catch(e=>{cached.current=null;throw e;});
  }
  const wantsOriginal=!!entry.archive && (tab==="3D 공간" || tab==="360° 원본");
  useEffect(()=>{
    if(!wantsOriginal)return;
    let live=true;
    let loaded:FrozenModel|undefined;
    setLoadError("");
    void bytes().then(async buffer=>{
      if(!live)return;
      if(tab==="360° 원본"){setFile(buffer);return;}
      const {restoreEditionV1}=await import("../archviz/editionV1");
      if(!live)return;
      loaded=await restoreEditionV1(buffer,entry.floors.length);
      if(live)setFrozen(loaded);else loaded.dispose();
    }).catch(e=>{if(live)setLoadError(issueError(e));});
    return ()=>{live=false;loaded?.dispose();setFrozen(undefined);};
  },[tab,wantsOriginal,attempt]);
  const source=useMemo(()=>{
    // Preserve the coordinates on a legacy issue whose stair access is
    // blocked. Do not auto-relocate the stairs or drop the upper storeys.
    const upper=level?choice.links?.levels[level-1]:undefined;
    const base=upper??choice.model;
    const yard=upper?upper.yard:choice.links?.yard;
    const single=invalid?assemble(base,{levels:[],yard}):undefined;
    const singleError=single?.errors[0];
    const building=singleError?assemble(base,{levels:[]}).building:single?.building;
    if(building)building.levels[0].name=data.floors[level].name;
    return {title:entry.title+" · v"+entry.number+(invalid?" · "+data.floors[level].name:""),frozen,
      basis:frozen?"발행 당시 3D 원본":"저장된 설계로 재구성",
      editionId:invalid?key+"/floor/"+level:key,floor:base.floor,doc:base.doc,
      connection:building??connected?.building,sync:invalid && sync?{...sync,floor:level}:sync,openPaths:link?.view==="walk",
      yardError:singleError};
  },[choice,connected,invalid,key,entry.title,entry.number,data.floors,level,frozen,sync,link]);
  async function glb(){
    setExporting(true);setError("");
    try{
      if(entry.archive){
        const url=URL.createObjectURL(new Blob([await bytes()],{type:"model/gltf-binary"}));
        const link=document.createElement("a");
        link.href=url;link.download=designFilename(entry.title,"json",entry.number).replace(/\.json$/,".glb");
        document.body.append(link);link.click();link.remove();
        setTimeout(()=>URL.revokeObjectURL(url),30000);
      }else await (await import("./editionGlb")).downloadGlb(source,entry.title+(invalid?"-"+(level+1)+"층":""),entry.number);
    }catch(e){setError("GLB를 받지 못했어요. "+issueError(e));}finally{setExporting(false);}
  }
  return <div className="ed-layout">
    <aside>
      <strong>v{entry.number} · {decisions[entry.status]}</strong>
      <h3>{entry.title}</h3>
      <p>{dateLabel(entry.issued_at)} 발행<br/>{entry.floors.length}개 층 · 배치 r{entry.revision}</p>
      {invalid && <><p role="status">{invalid} 이 발행본은 층별로 열고 내려받을 수 있어요. 연결을 수정하려면 사본을 만드세요.</p>
        <label>열어 볼 층<select value={level} onChange={e=>{setLevel(+e.target.value);setError("");}}>
          {data.floors.map((f,i)=><option value={i} key={i}>{f.name}</option>)}
        </select></label>
        {source.yardError && <p>야외 연결이 유효하지 않아 실내만 표시돼요.</p>}</>}
      <button className="ed-primary" onClick={()=>select("3D 공간")}>3D 공간 둘러보기</button>
      <button disabled={exporting} onClick={glb}><Download size={15}/>{exporting?"준비 중…":entry.archive?"발행 원본 GLB":invalid?"선택한 층 GLB":"3D 모델 GLB"}</button>
      {entry.archive?<p className="ed-origin">3D 원본 보관됨 · {(entry.archive.size/1048576).toFixed(1)} MB<br/>
        <code title={entry.archive.sha256}>SHA-256 {entry.archive.sha256.slice(0,12)}…</code><br/>
        모델과 재질, 텍스처는 발행 시점 그대로예요. 당시 조명과 색감은 360° 원본에서 확인하세요.</p>:
        <p className="ed-origin">3D 원본 보관 전 발행본이에요. 저장한 설계와 현재 모델로 3D를 재구성해요. 발행 당시 모습은 사양서에서 확인하세요.</p>}
      {error && <p role="alert">{error}</p>}
      <ExportActions ready={true} data={data} loaded={loaded} print={()=>frame.current?.contentWindow?.print()}/>
      <DeliveryPanel key={key} editionId={key} data={data} choice={choice} sync={sync} autoOpen={link?.view==="sheet"}/>
      <button disabled={count>=choiceLimit} onClick={()=>fork(choice,"v"+entry.number+" 수정안")}>수정할 시안으로 복제</button>
      <p>{count>=choiceLimit?"배치안 수가 한도에 도달했어요.":"복제한 시안을 편집해도 발행본은 그대로 유지돼요."}</p>
    </aside>
    <div className="ed-main">
      <nav>{(["사양서","3D 공간","360° 원본","버전 비교","고객 검토"] as const).filter(t=>t!=="360° 원본" || entry.archive).map(t=>
        <button key={t} disabled={t==="버전 비교" && list.length<2} aria-pressed={tab===t} onClick={()=>select(t)}>{t}</button>)}</nav>
      <iframe hidden={tab!=="사양서"} title="발행 사양서" ref={frame} srcDoc={html} sandbox="allow-same-origin allow-modals" onLoad={()=>setLoaded(true)}/>
      {wantsOriginal && loadError?<div role="alert" className="ed-loading">{loadError} <button onClick={()=>{cached.current=null;retry(n=>n+1);}}>다시 받기</button></div>:
        wantsOriginal && (tab==="3D 공간"?!frozen:!file)?<p role="status" className="ed-loading">발행 원본을 불러와 확인 중…</p>:
        tab==="360° 원본" && file?<OriginalView bytes={file} names={data.floors.map(f=>f.name)}/>:
        tab==="3D 공간" && <div className="ed-cinema"><Cinema source={source} startInside onClose={()=>select("사양서")}/></div>}
      {tab==="버전 비교" && <Compare id={id} entry={entry} list={list}/>}
      {tab==="고객 검토" && <ReviewTools id={id} entry={entry} update={update}/>}
    </div>
  </div>;
}

export default function EditionDialog({id,initial,close,...props}:Props){
  const dialog=useRef<HTMLDialogElement>(null);
  const [list,setList]=useState<EditionSummary[]>(initial?[initial]:[]);
  const [entry,setEntry]=useState(initial);
  const [number,choose]=useState(initial?.number??props.requested?.edition);
  const [tick,refresh]=useState(0);
  const [busy,setBusy]=useState(true);
  const [error,setError]=useState("");
  useEffect(()=>{const el=dialog.current!;el.showModal();return ()=>el.close();},[]);
  useEffect(()=>{
    let live=true;
    setBusy(true);setError("");
    async function load(){
      const items=(await editions.list(id)).sort((a,b)=>b.number-a.number);
      if(!live)return;
      setList(items);
      const target=number??items[0]?.number;
      if(!target)return;
      const next=initial && initial.number===target && !tick ? initial : await editions.read(id,target);
      if(live)setEntry(next);
    }
    load().catch(e=>{if(live)setError(issueError(e));}).finally(()=>{if(live)setBusy(false);});
    return ()=>{live=false;};
  },[id,number,tick,initial]);
  return <dialog className="ed-dialog" ref={dialog} aria-label="디자인 발행 기록" onCancel={e=>{e.preventDefault();close();}}>
    <header><Archive size={19}/><h2>발행 기록</h2>
      {!!list.length && <select aria-label="열어 볼 발행본" value={entry?.number??number} disabled={busy}
        onChange={e=>{choose(+e.target.value);setEntry(undefined);refresh(t=>t+1);}}>
        {list.map(e=><option key={e.number} value={e.number}>v{e.number} · {e.title}</option>)}
      </select>}
      <button disabled={busy} aria-label="발행 기록 새로고침" onClick={()=>{choose(entry?.number);refresh(t=>t+1);}}><RefreshCw size={16}/></button>
      <button aria-label="발행 기록 닫기" onClick={close}><X size={19}/></button>
    </header>
    {error && <p role="alert">{error}</p>}
    {!entry && !error && <p role="status">{busy?"발행본을 불러오는 중…":"아직 발행한 디자인이 없어요. 시안 비교에서 최종안을 선택한 뒤 최종 사양서에서 발행하세요."}</p>}
    {entry && <EditionView key={entry.number} id={id} list={list} entry={entry} update={setEntry} {...props}/>}
  </dialog>;
}
