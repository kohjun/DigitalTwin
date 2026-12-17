import { useRef, useState } from "react";
import { ArrowUp, FileImage, Images, LoaderCircle, Ruler, SlidersHorizontal, Video, X } from "lucide-react";
import type { Attachment, SpaceAgent } from "./useSpaceAgent";

const isClip=(file:File)=>/\.(mp4|mov|webm)$/i.test(file.name);
function validate(items:Attachment[]) {
  const mb=1024**2;
  if(items.length>12 || items.filter(a=>a.plan).length>2)return "도면 2개를 포함해 모두 12개까지 첨부할 수 있어요.";
  if(items.filter(a=>isClip(a.file)).length>2)return "영상은 2개까지 첨부할 수 있어요.";
  if(items.some(a=>!(isClip(a.file) || /\.(jpe?g|png|webp|dxf|pdf)$/i.test(a.file.name)) || !a.file.size))return "비어 있지 않은 JPG, PNG, WebP, PDF, DXF, MP4, MOV 또는 WebM을 선택하세요.";
  if(items.some(a=>a.file.size>(a.plan?12:isClip(a.file)?32:16)*mb) || items.reduce((s,a)=>s+a.file.size,0)>80*mb)
    return "사진은 각 16MB, 영상은 각 32MB, 도면은 각 12MB, 전체는 80MB까지 첨부해 주세요.";
  return "";
}

export default function Composer({agent}:{agent:SpaceAgent}){
  const [text,setText]=useState("");
  const [items,setItems]=useState<Attachment[]>([]);
  const [error,setError]=useState("");
  const input=useRef<HTMLTextAreaElement>(null);
  const photos=useRef<HTMLInputElement>(null);
  const videos=useRef<HTMLInputElement>(null);
  const plans=useRef<HTMLInputElement>(null);
  const locked=agent.restoring || !!agent.busy;
  function add(files:FileList|null,plan=false){
    if(!files || locked)return;
    const next=[...items,...Array.from(files,file=>({file,plan:!isClip(file) && (plan || /\.(dxf|pdf)$/i.test(file.name))}))];
    const problem=validate(next);
    setError(problem);
    if(!problem)setItems(next);
    input.current?.focus();
  }
  async function submit(){
    if(locked)return;
    if(!text.trim() && !items.length){ setError("장소나 원하는 공간을 입력하거나 자료를 첨부해 주세요."); input.current?.focus(); return; }
    setError("");
    if(await agent.send(text.trim(),items)){setText("");setItems([]);}
    else input.current?.focus();
  }
  const images="image/jpeg,image/png,image/webp";
  return <form className="sa-composer" aria-label="공간 에이전트 대화" method="post" onSubmit={e=>{e.preventDefault();void submit();}}
    onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();add(e.dataTransfer.files);}}>
    {!!items.length && <div className="sa-files">{items.map(({file,plan},i)=>
      <button key={i} type="button" disabled={locked} onClick={()=>{setItems(items.filter((_,n)=>i!==n));setError("");}}
        aria-label={file.name+" 첨부 취소"}><FileImage size={16}/><span>{plan?"도면":isClip(file)?"영상":"사진"} · {file.name}</span><X size={15}/></button>)}</div>}
    <label className="sa-hidden" htmlFor="sa-prompt">공간 만들기 또는 수정 요청</label>
    <textarea ref={input} id="sa-prompt" name="text" maxLength={4096} rows={2} readOnly={locked} enterKeyHint="send"
      aria-invalid={!!error} aria-describedby={error?"sa-invalid":undefined}
      placeholder={agent.model?"예) 북토크 20명, 16석, 통로 1.2m로 비교해 줘":"장소명이나 지도 링크, 원하는 공간과 행사 조건을 입력해 주세요"}
      value={text} onChange={e=>{setText(e.target.value);setError("");}}
      onPaste={e=>{if(e.clipboardData.files.length){e.preventDefault();add(e.clipboardData.files);}}}
      onKeyDown={e=>{
        if(e.key==="Enter" && !e.shiftKey){
          e.preventDefault();
          if(e.nativeEvent.isComposing || e.nativeEvent.keyCode===229 || e.repeat)return;
          e.currentTarget.form?.requestSubmit();
        }
      }}/>
    {error && <p id="sa-invalid" role="alert">{error}</p>}
    {items.length>0 && <small>첨부한 자료로 새 공간을 만듭니다. 원본 파일은 프로젝트에 저장하지 않습니다.</small>}
    <div className="sa-tools">
      <label htmlFor="sa-photos" className="sa-hidden">실내 사진 첨부</label>
      <input type="file" ref={photos} id="sa-photos" name="files" className="sa-hidden" tabIndex={-1} multiple accept={images}
        disabled={locked} onChange={e=>{add(e.target.files);e.target.value="";}}/>
      <button type="button" disabled={locked} onClick={()=>photos.current?.click()} title="실내 사진 · JPG, PNG, WebP"><Images size={18}/>사진</button>
      <label htmlFor="sa-plans" className="sa-hidden">도면 첨부</label>
      <input type="file" ref={plans} id="sa-plans" name="plans" className="sa-hidden" tabIndex={-1} multiple accept={images+",.pdf,.dxf"}
        disabled={locked} onChange={e=>{add(e.target.files,true);e.target.value="";}}/>
      <button type="button" disabled={locked} onClick={()=>plans.current?.click()} title="도면 · PDF, DXF, JPG, PNG, WebP"><Ruler size={18}/>도면</button>
      <input type="file" ref={videos} aria-label="실내 영상 첨부" className="sa-hidden" tabIndex={-1} multiple
        accept="video/mp4,video/quicktime,video/webm,.mov" disabled={locked} onChange={e=>{add(e.target.files);e.target.value="";}}/>
      <button type="button" disabled={locked} onClick={()=>videos.current?.click()} title="실내 영상 · MP4, MOV, WebM · 최대 32MB"><Video size={18}/>영상</button>
      {agent.model && <button type="button" className="sa-event-trigger" disabled={locked}
        onClick={()=>agent.setEventDialog(agent.compared.length?"results":"brief")} aria-haspopup="dialog">
        <SlidersHorizontal size={16}/>{agent.compared.length?"조건 비교":"행사 조건"}</button>}
      <button type="submit" disabled={locked} className="sa-send" aria-label="보내기">{locked?<LoaderCircle className="sa-spin"/>:<ArrowUp/>}</button>
    </div>
  </form>;
}
