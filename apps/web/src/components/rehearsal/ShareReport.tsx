import { useEffect, useState } from "react";
import { api, type DraftReviewRequest, type LayoutPin, type LayoutRenderState, type ShareBrief } from "@/lib/api";

type Props = {
  pins: LayoutPin[]; names: string[]; initial: number; fingerprint: string; draft?: DraftReviewRequest;
};

export default function ShareReport(props:Props) {
  const [index,setIndex]=useState(props.initial);
  return <section className="rh-share">
    <h2>리허설 공유</h2>
    <p>링크를 가진 사람은 모든 안의 비교 결과와 약도를 볼 수 있습니다. 아래에서 선택한 안의 3D 투어, 평면도와 설치 목록도 같은 버전으로 고정됩니다. 프로젝트 대화와 예산 금액은 포함되지 않습니다.</p>
    <label>공유할 배치안
      <select value={index} onChange={e=>setIndex(Number(e.target.value))}>
        {props.pins.map((p,i)=><option key={p.layout_id} value={i}>{i+1}안 · {props.names[i]} · r{p.revision}</option>)}
      </select>
    </label>
    <Publish key={index} {...props} index={index}/>
  </section>;
}

function Publish({pins,index,fingerprint,draft}:Props & {index:number}) {
  const {layout_id:id,revision}=pins[index];
  const [days,setDays]=useState(7);
  const [shares,setShares]=useState<ShareBrief[]>([]);
  const [render,setRender]=useState<LayoutRenderState>();
  const [include,setInclude]=useState(false);
  const [link,setLink]=useState<{url:string;id:string}>();
  const [error,setError]=useState("");
  const [message,setMessage]=useState("");
  const [busy,setBusy]=useState(false);

  useEffect(()=>{
    let live=true;
    api.listShares(id).then(rows=>{if(live)setShares(rows.filter(s=>s.has_rehearsal));})
      .catch((e:Error)=>{if(live)setError(e.message);});
    return ()=>{live=false;};
  },[id]);
  useEffect(()=>{
    let live=true, timer:number;
    async function check(){
      try{
        const state=await api.layoutRenderStatus(id,revision);
        if(!live)return;
        setRender(state);
        if(state.status==="running")timer=window.setTimeout(check,3500);
      }catch{if(live)setError("렌더 상태를 읽지 못했습니다. 이미지 없이 공유할 수 있습니다.");}
    }
    if(!render || render.status==="running")void check();
    return ()=>{live=false;window.clearTimeout(timer);};
  },[id,revision,render?.status]);

  async function act(run:()=>Promise<void>){
    setBusy(true);setError("");setMessage("");
    try{await run();}catch(e){setError(e instanceof Error?e.message:"연결을 확인하세요.");}finally{setBusy(false);}
  }
  function issue(){
    return act(async()=>{
      const result=await api.shareRehearsal(id,{revision,days,allow_review:false,include_cad_reference:false,
        include_render:include,include_panorama:false,
        ...(draft?{draft_review:{spec:draft,fingerprint}}:{rehearsal:{fingerprint}})});
      setLink({url:location.origin+"/share/"+result.token,id:result.id});
      setShares(rows=>[result,...rows]);
    });
  }
  function revoke(shareId:string){
    if(!window.confirm("이 링크로 공유한 리허설, 공간 투어와 설치 자료를 모두 비공개로 전환할까요?"))return;
    void act(async()=>{
      await api.revokeShare(id,shareId);
      setShares(rows=>rows.filter(s=>s.id!==shareId));
      if(link?.id===shareId)setLink(undefined);
      setMessage("공유 링크를 철회했습니다.");
    });
  }

  return <>
    <div className="rh-actions">
      <label>공개 기간<select disabled={busy} value={days} onChange={e=>setDays(Number(e.target.value))}>
        {[1,7,14,30].map(n=><option key={n} value={n}>{n}일</option>)}
      </select></label>
      {render?.status==="ready"?<label className="rh-check"><input type="checkbox" checked={include} disabled={busy}
        onChange={e=>setInclude(e.target.checked)}/>렌더 이미지 포함</label>:
        render?.status==="running"?<span role="status">렌더링 중 · 완료 후 포함할 수 있습니다.</span>:
        render?.status==="unavailable"?<span>현재 렌더 이미지 없음</span>:
        <button className="rh-btn" disabled={!render||busy} onClick={()=>act(async()=>setRender(await api.startLayoutRender(id,revision)))}>
          {render?.status==="failed"?"렌더 재시도":"렌더 이미지 만들기"}</button>}
      <button className="rh-btn primary" disabled={busy} onClick={issue}>공유 링크 만들기</button>
    </div>
    {render?.status==="failed" && <p className="rh-warn">{render.detail}</p>}
    {link && <div className="rh-actions"><input aria-label="공유 주소" value={link.url} readOnly onClick={e=>e.currentTarget.select()}/>
      <button className="rh-btn" onClick={()=>act(async()=>{await navigator.clipboard.writeText(link.url);setMessage("링크를 복사했습니다.");})}>주소 복사</button>
      <a href={link.url} target="_blank" rel="noreferrer">공유본 열기 ↗</a></div>}
    {message && <p role="status">{message}</p>}
    {error && <p role="alert" className="rh-warn">{error}</p>}
    {shares.length>0 && <div className="rh-links">
      <h3>이 배치안의 리허설 링크</h3>
      {shares.map(s=><div key={s.id}><span>{s.id===link?.id?"방금 발행 · ":""}r{s.revision} · {s.has_render?"렌더 포함 · ":""}
        {new Date(s.expires_at).toLocaleString("ko-KR")} 만료</span>
        <button className="rh-btn" disabled={busy} onClick={()=>revoke(s.id)}>공유 철회</button></div>)}
    </div>}
  </>;
}
