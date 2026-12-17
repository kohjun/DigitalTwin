import {useEffect,useMemo,useRef,useState} from "react";
import {Download, FileText, Printer, X} from "lucide-react";
import type {Choice,Project} from "./conversation";
import {editions,issueError,type Edition} from "./editions";
import {designReport} from "./designReport";
import {designCsv,designFilename,designJson,type Handoff} from "./designFiles";
import {designHtml} from "./designSheet";
import DesignScene from "./DesignScene";
import {assemble,firstLevel} from "../archviz/connect-levels";
import type {IssuedFurniture} from "./issuedFurniture";

const types={html:"text/html",csv:"text/csv",json:"application/json"};
function download(data:Handoff,kind:keyof typeof types){
  const content=kind==="html"?designHtml(data):kind==="csv"?designCsv(data):designJson(data);
  const url=URL.createObjectURL(new Blob([content],{type:types[kind]+";charset=utf-8"}));
  const link=document.createElement("a");
  link.href=url;link.download=designFilename(data.title,kind,data.version);
  document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}

export function ExportActions({ready,loaded,print,data}:{ready:boolean;loaded:boolean;print:()=>void;data:Handoff}){
  return <div className="dh-exports">
    <button type="button" disabled={!ready || !loaded} className="dh-print" onClick={print}>
      <Printer size={16}/>인쇄 · PDF 저장</button>
    <button type="button" disabled={!ready} onClick={()=>download(data,"html")}><Download size={16}/>사양서 HTML</button>
    <button type="button" onClick={()=>download(data,"csv")}><Download size={15}/>목록 CSV</button>
    <button type="button" onClick={()=>download(data,"json")}><Download size={15}/>데이터 JSON</button>
  </div>;
}

type Props={choice:Choice;project?:Project;dirty:boolean;save:()=>void;close:()=>void;published:(edition:Edition)=>void};
export default function HandoffDialog({choice,project,dirty,save,close,published}:Props){
  const dialog=useRef<HTMLDialogElement>(null);
  const frame=useRef<HTMLIFrameElement>(null);
  const floors=useMemo(()=>designReport(choice),[choice]);
  const connection=useMemo(()=>choice.links && assemble(choice.model,choice.links),[choice]);
  const linkError=connection?.errors[0];
  const [images,setImages]=useState<string[]>([]);
  const [attempt,retry]=useState(0);
  const [date]=useState(()=>new Intl.DateTimeFormat("ko-KR",{timeZone:"Asia/Seoul",dateStyle:"long"}).format(new Date()));
  const [title,setTitle]=useState(choice.title);
  const [note,setNote]=useState("");
  const [loaded,setLoaded]=useState(false);
  const [issuing,setIssuing]=useState(false);
  const [progress,setProgress]=useState("");
  const captures=useRef(new Map<number,IssuedFurniture|Error>());
  const archived=useRef<Blob|null>(null);
  const [error,setError]=useState("");
  const retryToken=useRef<{signature:string;id:string}|null>(null);
  const index=images.length;
  const ready=index===floors.length;
  const titleText=title.trim()||choice.title;
  const data=useMemo<Handoff>(()=>({title:titleText,note:note.trim(),date,floors,images,
    estimated:[choice.model,...choice.links?.levels.map(l=>l.preview)??[]].some(m=>
      m?.evidence?.status!=="applied" || !m.evidence.sources?.some(s=>s.kind==="plan"))
  }),[titleText,note,date,floors,images,choice]);
  const html=useMemo(()=>designHtml(data),[data]);
  const saved=project && choice.layout_id && choice.revision!=null && !dirty && !choice.pendingLinks;
  const failed=ready && !archived.current ? floors.findIndex((_,i)=>{
    const entry=captures.current.get(i);
    return !entry || entry instanceof Error;
  }) : -1;
  const fault=captures.current.get(failed);
  function release(){
    for(const value of captures.current.values())if(!(value instanceof Error))value.dispose();
    captures.current.clear();
  }
  useEffect(()=>()=>{release();archived.current=null;},[]);
  async function publish(){
    if(!project || !saved || !ready || issuing || linkError || failed>=0)return;
    if(images.includes("") && !window.confirm("이미지가 없는 층은 사양만 남습니다. 이대로 발행할까요?"))return;
    setIssuing(true);setError("");
    const signature=JSON.stringify([project.venue_id,project.version,choice.draft.id,titleText,data.note,attempt]);
    if(retryToken.current?.signature!==signature)retryToken.current={signature,id:crypto.randomUUID()};
    try{
      if(!archived.current){
        setProgress("발행할 3D 원본 준비 중…");
        const {freezeEdition}=await import("./editionCapture");
        const building=connection?.building??{levels:[firstLevel(choice.model)],flights:[]};
        const parts=floors.map((_,i)=>captures.current.get(i) as IssuedFurniture);
        archived.current=await freezeEdition(building,parts,setProgress);
        release();
      }
      // An ambiguous network failure must retry with the same bytes and request ID.
      setProgress("3D 원본과 사양서 저장 중…");
      published(await editions.publish(project,choice,data,retryToken.current.id,archived.current));
    }
    catch(e){setError(issueError(e));setIssuing(false);}
  }
  useEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  useEffect(()=>{
    if(ready)return;
    const timeout=setTimeout(()=>setImages(list=>list.length===index?[...list,""]:list),18000);
    return ()=>clearTimeout(timeout);
  },[index,ready,attempt]);
  useEffect(()=>{setLoaded(false);},[html]);

  return <dialog ref={dialog} className="dh-dialog" aria-label="최종 디자인 사양서" onCancel={e=>{e.preventDefault();if(!issuing)close();}}>
    <header><div><FileText size={21}/><h2>최종 디자인 사양서</h2></div>
      <button type="button" disabled={issuing} aria-label="사양서 닫기" onClick={close}><X size={19}/></button>
    </header>
    <div className="dh-main">
      <section>
        <small>최종안 · {choice.title}</small>
        <label>문서 제목<input disabled={issuing} value={title} maxLength={100} placeholder={choice.title} onChange={e=>setTitle(e.target.value)}/></label>
        <label>전달 메모<textarea disabled={issuing} value={note} maxLength={1200} rows={4} placeholder="설치 순서나 현장에서 확인할 사항" onChange={e=>setNote(e.target.value)}/></label>
        <p>3D 모델과 재질, 텍스처, 층별 360° 화면을 사양서와 함께 보관해요. 원본 파일은 팀에서만 열 수 있어요.</p>
        {linkError && <p role="alert">{linkError} 발행 전에 ‘층·야외 연결’에서 확인하세요.</p>}
        <button type="button" className="dh-issue" disabled={!!linkError || (!!saved && (!ready || issuing || failed>=0))}
          onClick={saved?publish:save}>{issuing?"발행 중…":saved?"최종 디자인 발행":"발행 전 프로젝트 저장"}</button>
        {issuing && <p role="status">{progress}</p>}
        {failed>=0 && <p role="alert">{floors[failed].name} · {fault instanceof Error?fault.message:"3D 모델 준비 시간이 초과됐어요."} 원본 준비 후 발행할 수 있어요.</p>}
        {error && <p role="alert">{error}</p>}
        <ExportActions ready={ready} loaded={loaded} print={()=>frame.current?.contentWindow?.print()} data={data}/>
        <p role="status">{!ready?"층별 3D 이미지 준비 중 · "+(index+1)+" / "+floors.length:
          images.includes("")?"일부 층의 3D 이미지를 불러오지 못했어요. 해당 층은 사양만 출력돼요.":
          "HTML은 오프라인에서 열 수 있어요. CSV와 JSON에는 이미지가 포함되지 않아요."}</p>
        {ready && (failed>=0 || error || images.includes("")) && <button type="button" disabled={issuing} onClick={()=>{
          release();archived.current=null;setError("");setImages([]);retry(n=>n+1);
        }}>{failed>=0 || error?"3D 원본 다시 준비":"이미지 다시 불러오기"}</button>}
      </section>
      <iframe title="디자인 사양서 미리보기" ref={frame} srcDoc={html} sandbox="allow-same-origin allow-modals"
        onLoad={()=>setLoaded(true)}/>
    </div>
    {!ready && <div className="dh-capture" aria-hidden="true">
      <DesignScene key={attempt+"/"+index} choice={choice} index={index} ceiling={false}
        onFurniture={value=>captures.current.set(index,value)}
        onImage={url=>setImages(list=>list.length===index?[...list,url]:list)}/>
    </div>}
  </dialog>;
}
