import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { api, type LayoutContext, type LayoutOut } from "@/lib/api";

export default function StartRehearsal({context,layout,close,view}:{context:LayoutContext;layout:LayoutOut;close:()=>void;view:"top"|"perspective"|"render"}){
  const router=useRouter();
  const [approved,setApproved]=useState<boolean>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [attempt,setAttempt]=useState(0);
  const seats=layout.doc.objects.reduce((total,item)=>total+(item.seat_count??0),0);
  const defaultName=context.venue_name.trim().endsWith("리허설")?context.venue_name:context.venue_name+" 리허설";
  const version=context.venue_version_id;
  const reviewQuery=new URLSearchParams({tab:"review",design:layout.id,view});
  const [standard,setStandard]=useState(false);
  useEffect(()=>{
    let active=true;
    setApproved(undefined);
    setError("");
    api.getVersion(version).then(v=>{if(active){setApproved(v.status==="approved");setStandard(v.fidelity_tier==="standard");}})
      .catch(e=>{if(active)setError(e instanceof Error ? e.message : "공간 승인 상태를 확인하지 못했습니다.");});
    return ()=>{active=false;};
  },[version,attempt]);
  return <form className="studio-create-event" onInput={()=>{if(error)setError("");}} onSubmit={async e=>{
    e.preventDefault();
    if(busy || !approved)return;
    const form=new FormData(e.currentTarget);
    const field=(name:string)=>String(form.get(name)).trim();
    if(!field("name"))return setError("행사 이름을 입력하세요.");
    if(field("end")<=field("start"))return setError("종료 시각을 시작 시각보다 늦게 지정하세요.");
    setBusy(true);setError("");
    try{
      const result=await api.createEvent({venue_version_id:version,design_layout_id:layout.id,
        design_revision:layout.revision,name:field("name"),event_type:field("type"),event_date:field("date"),
        starts_at:field("start"),ends_at:field("end"),expected_participants:Number(field("guests")),
        staff_count:Number(field("staff")),flow_mode:"free"});
      router.push("/layouts/"+result.layouts[0].id+"?view=render&panel=event");
    }catch(e){setBusy(false);setError(e instanceof Error?e.message:"행사를 만들지 못했습니다.");}
  }}>
    <header><strong>행사 만들기</strong><button className="et-btn" type="button" disabled={busy} onClick={close}>닫기</button></header>
    {approved!==undefined && (!approved || !standard) && <>
      <p>{approved?"배치용으로 승인한 공간입니다. 대기·혼잡을 계산하려면 새 버전에서 검수를 마치세요.":"행사를 만들려면 먼저 공간의 치수와 출입구를 확인하고 승인하세요."}</p>
      <Link className={"et-btn "+(approved?"et-btn--secondary":"et-btn--primary")} href={"/venue-versions/"+version+"?"+reviewQuery}>{approved?"공간 검수 보기":"공간 검수 열기"}</Link>
    </>}
    {approved===undefined && !error && <p role="status">공간 승인 상태 확인 중…</p>}
    {approved && <>
      <small>행사에 복사할 배치 · {layout.name}</small>
      <label>행사 이름<input required name="name" maxLength={200} defaultValue={defaultName.slice(0,200)}/></label>
      <label>행사 유형<select name="type">{Object.entries({party:"파티",exhibition:"전시회",wedding:"결혼식",sports:"체육 행사",festival:"축제"}).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
      <label>행사 날짜<input required type="date" name="date"/></label>
      <div><label>시작<input required type="time" name="start" defaultValue="14:00"/></label>
        <label>종료<input required type="time" name="end" defaultValue="15:00"/></label></div>
      <div><label>참가자 (명)<input required type="number" name="guests" min={1} max={1000} defaultValue={seats?Math.min(1000,seats):50}/></label>
        <label>예정 운영 인력 (명)<input required type="number" name="staff" min={0} max={100} defaultValue={2}/></label></div>
      {seats>0 && <small>현재 좌석 {seats}석</small>}
      <button className="et-btn et-btn--primary" disabled={busy}>{busy?"행사 만드는 중…":"이 배치로 행사 만들기"}</button>
    </>}
    {error && <p role="alert">{error}</p>}
    {error && approved===undefined && <button className="et-btn" type="button" onClick={()=>setAttempt(n=>n+1)}>다시 확인</button>}
  </form>;
}
