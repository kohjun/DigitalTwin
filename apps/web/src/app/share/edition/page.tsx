"use client";

import {useEffect,useMemo,useState} from "react";
import dynamic from "next/dynamic";
import {assemble} from "@/components/archviz/connect-levels";
import {editions,issuedData,issueError,type PublicEdition} from "@/components/assistant/editions";
import {designHtml} from "@/components/assistant/designSheet";
import "@/components/assistant/editions.css";

const Cinema=dynamic(()=>import("@/components/archviz/Tour"),{ssr:false});

function CustomerReview({entry,token}:{entry:PublicEdition;token:string}){
  const [floor,select]=useState(0);
  const [room,focus]=useState<number|null>(null);
  const [item,point]=useState<number|null>(null);
  const [author,identify]=useState("");
  const [note,write]=useState("");
  const [decision,decide]=useState<"approved"|"changes"|"comment">("comment");
  const [busy,setBusy]=useState(false);
  const [message,notify]=useState("");
  const [walk,tour]=useState(false);
  const data=useMemo(()=>issuedData(entry),[entry]);
  const html=useMemo(()=>designHtml(data),[data]);
  const rooms=entry.floors[floor].rooms;
  const items=room==null?[]:rooms[room].items;
  const source=useMemo(()=>{
    const level=entry.scene[floor];
    if(!level)return;
    return {title:entry.title+" · "+data.floors[floor].name,floor:level.floor,doc:level.doc,
      connection:level.yard?assemble(level,{levels:[],yard:{...level.yard,kind:level.yard.kind??undefined}}).building:undefined};
  },[entry,floor,data]);
  const approval=decision==="approved";
  async function send(){
    if(busy)return;
    setBusy(true);notify("");
    try{
      await editions.review(token,{decision,note:note.trim(),author:author.trim(),
        floor:approval?null:floor,room:approval?null:room,item:approval?null:item});
      notify("v"+entry.number+"에 "+(approval?"승인이":"검토 의견이")+" 기록됐어요.");
      write("");decide("comment");
    }catch(error){notify(issueError(error));}finally{setBusy(false);}
  }
  return <main className="ed-public">
    <header><h2>DreyfussLab</h2>디자인 검토 · v{entry.number}</header>
    <div className="ed-layout">
      <aside>
        <h3>{entry.title}</h3><p>{data.date} 발행</p>
        <label>층 선택<select value={floor} onChange={e=>{select(+e.target.value);focus(null);point(null);}}>
          {entry.floors.map((f,i)=><option key={i} value={i}>{f.name}</option>)}
        </select></label>
        {source && <button className="ed-primary" onClick={()=>tour(true)}>선택한 층 3D 둘러보기</button>}
        <p>{entry.archived?"검토용 3D는 현재 모델로 표시되며 팀의 3D 원본은 공유되지 않아요.":"3D에서는 전용 모델 일부가 기본 형태로 보여요."} 상세 사양은 발행 당시의 이미지와 표에서 확인하세요.</p>
        {entry.allow_review?<form onSubmit={e=>{e.preventDefault();void send();}}>
          <label>검토 결과<select value={decision} onChange={e=>decide(e.target.value as typeof decision)}>
            <option value="comment">의견</option><option value="changes">수정 요청</option><option value="approved">v{entry.number} 전체 승인</option>
          </select></label>
          {!approval && <><label>공간<select value={room??""} onChange={e=>{focus(e.target.value===""?null:+e.target.value);point(null);}}>
            <option value="">선택한 층 전체</option>{rooms.map((r,i)=><option key={i} value={i}>{r.name}</option>)}
          </select></label>
          {!!items.length && <label>가구와 소품<select value={item??""} onChange={e=>point(e.target.value===""?null:+e.target.value)}>
            <option value="">공간 전체</option>{items.map((o,i)=><option key={i} value={i}>{String(i+1).padStart(2,"0")} · {o.name}</option>)}
          </select></label>}</>}
          <label>검토자 이름<input value={author} required maxLength={80} onChange={e=>identify(e.target.value)}/></label>
          <label>의견<textarea required={!approval} rows={3} maxLength={1200} value={note} onChange={e=>write(e.target.value)}/></label>
          <button disabled={busy || !author.trim() || (!approval && !note.trim())}>{approval?"이 발행본 승인":"검토 의견 보내기"}</button>
          <p role="status">{message}</p>
        </form>:<p>보기 전용 링크입니다.</p>}
      </aside>
      <div className="ed-main">
        <iframe title="공유 디자인 사양서" srcDoc={html} sandbox="allow-same-origin allow-modals"/>
        {walk && source && <Cinema source={source} startInside onClose={()=>tour(false)}/>}
      </div>
    </div>
  </main>;
}

export default function Page(){
  const [result,setResult]=useState<{entry:PublicEdition;token:string}>();
  const [error,setError]=useState("");
  useEffect(()=>{
    let active=true,version=0;
    async function read(){
      const request=++version;
      const token=location.hash.slice(1);
      setResult(undefined);setError("");
      try{
        if(!/^[\w-]{16,256}$/.test(token))throw Error();
        const entry=await editions.view(token);
        if(active && version===request)setResult({entry,token});
      }catch{if(active && version===request)setError("링크가 만료되었거나 철회됐어요. 주소와 연결 상태를 확인하세요.");}
    }
    void read();
    window.addEventListener("hashchange",read);
    return ()=>{active=false;window.removeEventListener("hashchange",read);};
  },[]);
  return result?<CustomerReview {...result}/>:<main className="ed-public"><p role="status">{error||"발행본을 여는 중…"}</p></main>;
}
