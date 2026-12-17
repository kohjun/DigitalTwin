"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BadgeCheck, Check, ChevronRight, CopyPlus, Flag, Link2, MapPin, MessageSquarePlus, RotateCw } from "lucide-react";
import { ApiError } from "@/lib/api";
import { collections, type CollectionDetail, type CollectionItem, type SuggestionInput } from "@/lib/collections";
import { Cards, categories, Feedback, Frame, locationText, Reactions, signInPath, toEntry, useConnection,
  usePublicationUpdates, type Actions } from "./Shared";
import { Miniature } from "./Miniature";

type Mode = "report"|"suggest";

function HostDetails({item,viewer}:{item:CollectionItem;viewer:boolean}) {
  const host=item.official;
  if(!host && !item.mine) return null;
  return <section className="gc-host" aria-label="호스트와 대관 안내">
    {host && <>
      <h2><BadgeCheck size={18} aria-hidden/>인증 호스트 · {host.business}</h2>
      <p>호스트 인증은 공간 관리 권한에 대한 확인입니다. 도면 검수 상태는 근거 등급에서 확인하세요.</p>
      {!!host.inventory.length && <details open={host.inventory.length<=5}>
        <summary>보유 집기 {host.inventory.length}종</summary>
        <ul>{host.inventory.map(row=><li key={row.name}><span>{row.name}</span><strong>{row.quantity.toLocaleString("ko-KR")}개</strong></li>)}</ul>
      </details>}
      {host.notes && <p className="gc-rental-notes">{host.notes}</p>}
    </>}
    {item.mine ? <Link className="gc-host-action" href="/hosts">
      {host?"공식 공간 관리":"호스트 인증 신청"}<ChevronRight size={16} aria-hidden/></Link> :
      host && !viewer && <Link className="gc-host-action gc-btn gc-primary" href={`/rentals?entry=${encodeURIComponent(item.id)}`}>
        대관 문의<ChevronRight size={16} aria-hidden/></Link>}
  </section>;
}

function Note({item,mode,select,selected,close,missing}: {
  item:CollectionItem;mode:Mode;select:(id:string)=>void; selected:string;
  close:(notice?:string)=>void; missing:()=>void;
}) {
  const [error,setError]=useState("");
  const [sending,setSending]=useState(false);
  const furniture=item.layout.objects?.filter(o=>o.footprint.shape!=="polygon")??[];
  const report=mode==="report";
  async function send(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form=new FormData(e.currentTarget);
    const message=String(form.get("message")??"").trim();
    if (!message) {setError("내용을 입력해 주세요.");return;}
    const input:SuggestionInput={message};
    if(selected && !report){
      const [dx_m,dy_m,rotation_deg]=["dx","dy","angle"].map(key=>Number(form.get(key)));
      if(!dx_m && !dy_m && !(rotation_deg%360)){
        setError("가구의 이동 거리나 회전 각도를 입력하세요."); return;
      }
      input.change={object_id:selected,dx_m,dy_m,rotation_deg};
    }
    setSending(true); setError("");
    try {
      if(report) await collections.report(item.id,message);
      else await collections.suggest(item.id,input);
      close(report?"중복 장소 신고를 보냈습니다.":"원작자에게 수정 제안을 보냈습니다.");
    } catch(e) {
      if(e instanceof ApiError && e.status===404) missing();
      else if(e instanceof ApiError && e.status===401) location.assign(signInPath());
      else setError(e instanceof Error?e.message:"보내지 못했습니다.");
      setSending(false);
    }
  }
  return <form className="gc-note" onSubmit={send}>
    <label>{report?"중복 장소 신고":"수정 제안"}
      <textarea name="message" required maxLength={500} rows={3}
        placeholder={report?"중복된 장소의 이름, 지점과 층을 알려 주세요.":"원작자에게 전달할 변경 내용과 이유를 적어 주세요."}/>
    </label>
    {!report && !!furniture.length && <>
      <label>변경할 가구
        <select value={selected} onChange={e=>select(e.target.value)}>
          <option value="">글만 보내기</option>
          {furniture.map(o=><option key={o.id} value={o.id}>{o.label} · {o.id}</option>)}
        </select>
      </label>
      {selected && <div className="gc-changes" key={selected}>
        <label>X 이동 (m)<input type="number" name="dx" min="-80" max="80" step=".01" defaultValue="0"/></label>
        <label>Y 이동 (m)<input type="number" name="dy" min="-80" max="80" step=".01" defaultValue="0"/></label>
        {furniture.find(o=>o.id===selected)?.footprint.shape==="rect" &&
          <label>회전 (°)<input type="number" name="angle" min="-360" max="360" step=".1" defaultValue="0"/></label>}
      </div>}
    </>}
    {error && <p role="alert">{error}</p>}
    <div className="gc-buttons">
      <button type="button" disabled={sending} className="gc-btn" onClick={()=>close()}>취소</button>
      <button type="submit" disabled={sending} className="gc-btn gc-primary">{sending?"전송 중…":report?"신고 보내기":"제안 보내기"}</button>
    </div>
  </form>;
}

function Overview({item,actions}: {item:CollectionItem; actions:Actions}) {
  const {access,missing}=actions;
  const router=useRouter();
  const [turn,setTurn]=useState(0);
  const [plan,setPlan]=useState(false);
  const [selected,setSelected]=useState("");
  const [copied,setCopied]=useState(false);
  const [url,setUrl]=useState("");
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState("");
  const [mode,setMode]=useState<Mode>();
  const requestId=useRef("");
  async function share(){
    const href=location.origin+toEntry(item);
    try {
      await navigator.clipboard.writeText(href);
      setCopied(true);
      window.setTimeout(()=>setCopied(false),2500);
    } catch { setUrl(href); }
  }
  function openNote(action:Mode){
    if(!access.workspace){router.push(signInPath());return;}
    setNotice(""); setMode(action);
  }
  async function copy(){
    if(!access.workspace){router.push(signInPath());return;}
    if(busy||access.viewer)return;
    setNotice(""); setBusy(true);
    try{
      requestId.current ||= crypto.randomUUID();
      const result=await collections.copy(item.id,requestId.current);
      router.push("/layouts/"+result.layout_id+"?view=top");
    }catch(e){
      if(e instanceof ApiError && e.status===401)router.push(signInPath());
      else if(e instanceof ApiError && e.status===404)missing();
      else setNotice(e instanceof Error?e.message:"복제하지 못했습니다.");
      setBusy(false);
    }
  }
  return <div className="gc-detail">
    <div className="gc-sheet">
      <div className="gc-sheet-tools">
        <div className="gc-buttons" role="group" aria-label="배치 보기">
          <button aria-pressed={!plan} onClick={()=>setPlan(false)}>입체</button>
          <button aria-pressed={plan} onClick={()=>setPlan(true)}>평면</button>
        </div>
        <button className="gc-btn" onClick={()=>setTurn(t=>(t+1)%4)} aria-label="시점 90도 회전"><RotateCw size={17}/>회전</button>
      </div>
      <Miniature item={item} plan={plan} turn={turn} selected={selected}/>
    </div>
    <div className="gc-info">
      <div className="gc-caption">{categories[item.category]} · {item.purpose}</div>
      <h1>{item.title}</h1>
      <Link className="gc-place" href={"/collections?place_key="+encodeURIComponent(item.place_key)}
        title="이 장소의 배치 모아 보기"><MapPin size={16}/>{locationText(item)}<ChevronRight size={15}/></Link>
      <dl>
        <div><dt>면적</dt><dd>{item.area_m2} m²</dd></div>
        <div><dt>좌석</dt><dd>{item.seats}석</dd></div>
        <div><dt>원작자</dt><dd>{item.author}</dd></div>
        <div><dt>원본 버전</dt><dd>r{item.revision}</dd></div>
        <div><dt>근거 등급</dt><dd>{item.tier}</dd></div>
      </dl>
      <HostDetails item={item} viewer={access.viewer}/>
      <button className={item.official && !item.mine?"gc-btn gc-copy":"gc-btn gc-primary gc-copy"} disabled={busy || access.viewer} onClick={()=>void copy()}>
        <CopyPlus size={18}/>{busy?"사본 만드는 중…":access.workspace?"내 프로젝트로 복제":"로그인 후 복제"}
      </button>
      <p>{access.viewer?"팀에 편집 권한이 있어야 복제할 수 있습니다.":access.workspace?
        `${access.name}에 원본과 별도로 편집할 수 있는 사본을 만듭니다.`:"복제한 배치는 원본과 별도로 편집할 수 있어요."}</p>
      <div className="gc-share">
        <Reactions item={item} actions={actions} full/>
        <button onClick={()=>void share()}>{copied?<Check size={17}/>:<Link2 size={17}/>}{copied?"복사됨":"링크 복사"}</button>
      </div>
      {url && <input aria-label="공유 링크" readOnly onFocus={e=>e.target.select()} value={url}/>}
      {!item.example && !item.mine && (!mode?<div className="gc-community">
        <button onClick={()=>openNote("suggest")}><MessageSquarePlus size={16}/>수정 제안</button>
        <button onClick={()=>openNote("report")}><Flag size={15}/>중복 장소 신고</button>
      </div>:<Note item={item} selected={selected} select={setSelected} mode={mode}
        close={n=>{setMode(undefined);setSelected("");setNotice(n??"");}} missing={missing}/>)}
      {notice && <p role="status">{notice}</p>}
    </div>
  </div>;
}

export function CollectionEntry({id}:{id:string}) {
  const router=useRouter();
  const {access,error:accountError,retry}=useConnection();
  const [data,setData]=useState<CollectionDetail>();
  const [error,setError]=useState("");
  const [gone,setGone]=useState(false);
  usePublicationUpdates(data && [data.item,...data.related],retry);
  function missing(){setData(undefined);setGone(true);}
  useEffect(()=>{
    if(!access)return;
    let current=true;
    collections.get(id).then(result=>{
      if(!current)return;
      setData(result);setError("");setGone(false);
    }).catch(e=>{
      if(!current)return;
      if(e instanceof ApiError && e.status===404)missing();
      else setError(e.message);
    });
    return ()=>{current=false;};
  },[access,id]);
  function update(item:CollectionItem){
    setData(previous=>previous && (item.id===previous.item.id?{...previous,item}:
      {...previous,related:previous.related.map(row=>row.id===item.id?item:row)}));
  }
  return <Frame access={access} detail>
    {gone?<Feedback message="공개가 종료되었거나 찾을 수 없는 배치입니다."
      action={()=>router.push("/collections")} button="다른 배치 둘러보기"/>:
      error || accountError ? <Feedback message={error||accountError} action={retry} error/>:
      !data || !access ? <Feedback message="배치를 불러오는 중…"/>:<>
        <Overview key={access.workspace ?? "guest"} item={data.item} actions={{access,update,missing}}/>
        {!!data.related.length && <section className="gc-related" aria-labelledby="related-title">
          <h2 id="related-title">함께 참고할 배치</h2>
          <Cards items={data.related} actions={{access,update,missing:retry}}/>
        </section>}
      </>}
  </Frame>;
}
