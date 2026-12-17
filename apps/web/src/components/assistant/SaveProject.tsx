import { useEffect, useRef, useState } from "react";
import { Check, X } from "lucide-react";
import { messageLimit } from "./conversation";
import { seats, type SpaceAgent } from "./useSpaceAgent";
import "./save-project.css";

export default function SaveProject({agent:a}:{agent:SpaceAgent}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const project=a.project;
  const [name,setName]=useState(project?.name??a.model!.place.name);
  const [keep,setKeep]=useState(project?.keep_messages??true);
  const [included,setIncluded]=useState(a.choices.map(()=>true));
  const [titles,setTitles]=useState(a.choices.map(c=>c.title));
  const [copy,setCopy]=useState(false);
  const [error,setError]=useState("");
  const updating=!!project && !copy;
  const conflict=updating && a.failure?.conflict;
  const count=included.filter(Boolean).length;
  const deleting=updating && project.keep_messages && !keep;
  const required=(i:number)=>a.choices[i].draft.id===a.selectedChoice || !!a.choices[i].designFinal || (updating && !!a.choices[i].layout_id);
  useEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  function submit(){
    const entries=a.choices.flatMap((c,i)=>included[i]?[[c.draft.id,titles[i].trim()]]:[]);
    if(!name.trim() || entries.some(([,title])=>!title)){setError("프로젝트와 배치안 이름을 모두 입력하세요.");return;}
    setError("");
    if(deleting && !window.confirm("팀에 저장된 이 프로젝트의 대화 기록을 삭제할까요? 배치안은 유지됩니다."))return;
    void a.submit({name,titles:Object.fromEntries(entries),keep,copy});
  }
  return <dialog className="sa-store" aria-labelledby="sa-store-title" ref={dialog}
    onCancel={e=>{e.preventDefault();if(!a.saving)a.closeSave();}}>
    <form onSubmit={e=>{e.preventDefault();submit();}}>
      <div className="sa-store-top">
        <div><small>{a.workspace??"로컬 워크스페이스"}</small>
          <h2 id="sa-store-title">{copy?"사본으로 저장":updating?"프로젝트 관리":"프로젝트 저장"}</h2></div>
        <button type="button" aria-label="닫기" disabled={a.saving} onClick={a.closeSave}><X size={20}/></button>
      </div>
      <div className="sa-store-scroll">
      <fieldset disabled={a.saving}>
        <label className="sa-store-name">프로젝트 이름
          <input required maxLength={200} value={name} readOnly={updating} onChange={e=>setName(e.target.value)}/>
        </label>
        <div className="sa-store-plans"><strong>배치안 {count}개</strong>
          {a.choices.some((_,i)=>!required(i)) && <>
            <button type="button" onClick={()=>setIncluded(a.choices.map((_,i)=>required(i)))}>
              {updating?"저장된 안과 현재 안":"현재 안만 저장"}</button>
            <button type="button" onClick={()=>setIncluded(a.choices.map(()=>true))}>비교안 함께 저장</button>
          </>}
        </div>
        {a.choices.map((c,i)=><div key={c.draft.id} className="sa-store-row">
          <input type="checkbox" aria-label={(i+1)+"번 배치안 보관"} disabled={required(i)} checked={included[i]}
            onChange={e=>setIncluded(included.map((v,j)=>i===j?e.target.checked:v))}/>
          <input aria-label={(i+1)+"번 배치안 이름"} required disabled={!included[i]} maxLength={100} value={titles[i]}
            onChange={e=>setTitles(titles.map((v,j)=>i===j?e.target.value:v))}/>
          <small>{c.draft.id===a.selectedChoice?"선택 · ":updating && c.layout_id?"저장 · ":""}{seats(c.model)}석</small>
        </div>)}
        {count<a.choices.length && <p className="sa-loss">선택하지 않은 임시 배치안은 저장 후 닫힙니다.</p>}
        <label className="sa-store-keep"><input type="checkbox" checked={keep} onChange={e=>setKeep(e.target.checked)}/>대화 기록 보관</label>
        <p>{keep?"최근 "+messageLimit+"개 메시지는 팀 소유자와 편집자만 볼 수 있습니다.":deleting?"저장하면 이 프로젝트의 대화가 지워집니다. 배치안은 유지됩니다.":"배치안만 저장하고 현재 대화는 지웁니다."}
          {" "}외부에 배치를 공유해도 대화와 첨부 원본은 포함되지 않습니다.</p>
      </fieldset>
      </div>
      {(error || a.failure) && !(copy && a.failure?.conflict) && <div role="alert">
        {error || a.failure?.error}{conflict && <p>{conflict}</p>}
      </div>}
      <div className="sa-store-bottom">
        {conflict ? <>
          <button type="button" onClick={()=>window.location.reload()}>최신 버전 열기</button>
          <button type="button" className="sa-primary" onClick={()=>{setCopy(true);setName(name.slice(0,196)+" 사본");}}>사본으로 저장</button>
        </>:<>
          <button type="button" disabled={a.saving} onClick={a.closeSave}>취소</button>
          <button type="submit" className="sa-primary" disabled={a.saving}>
            <Check size={17}/>{a.saving?"저장 중…":deleting?"대화 삭제 후 저장":count+"개 배치안 저장"}
          </button>
        </>}
      </div>
    </form>
  </dialog>;
}
