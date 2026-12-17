"use client";

import { useCallback, useContext, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { ArrowRight, Cuboid, RefreshCw } from "lucide-react";
import { ActiveWorkspace, ReadOnlyWorkspace, WorkspaceName } from "@/components/workspace/WorkspaceGate";
import { PaymentButton } from "@/components/rental/PaymentButton";
import { SITE_NAME } from "@/lib/brand";
import { won } from "@/lib/billing";
import { rentals, localTime, failure, type Receipt } from "@/lib/rentals";
import { Miniature } from "../collections/Miniature";
import { InquiryForm } from "./InquiryForm";
import "../groundplan.css";
import "./rentals.css";

const statuses = {
  requested: "답변 대기", quoted: "견적 도착", paying: "승인 확인 중",
  paid: "결제 완료", declined: "대관 불가", cancelled: "문의 취소",
};
function status(r: Receipt) {
  if (r.status === "paid" && r.payment_mode !== "live") return "테스트 결제 완료";
  if (!r.current && (r.status === "quoted" || r.status === "requested")) return "재문의 필요";
  if (r.incoming && r.status === "quoted") return "견적 발송";
  return statuses[r.status];
}

function Details({ row, refresh }: { row: Receipt; refresh: () => void }) {
  const [decline, setDecline] = useState(false);
  const [cancel, setCancel] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [flat, setFlat] = useState(false);
  const { venue, attachment: plan, incoming, amount_krw: amount } = row;
  const open = row.status === "requested" || row.status === "quoted";

  async function change(action: () => Promise<Receipt>) {
    if (busy) return;
    setBusy(true); setError("");
    try { await action(); refresh(); }
    catch (e) { setError(failure(e)); }
    finally { setBusy(false); }
  }

  function answer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const message = String(data.get("reply")).trim();
    if (!message) { setError("답변 내용을 입력하세요."); return; }
    void change(() => rentals.reply(row.id, { decision: decline ? "decline" : "quote", message,
      amount_krw: decline ? null : Number(data.get("amount")) }));
  }

  return <article className="rd-detail">
    <div className="rd-row">
      <h2>{[venue.place, venue.branch, venue.floor].filter(Boolean).join(" · ")}</h2>
      <strong className="rd-badge">{status(row)}</strong>
    </div>
    <p>{venue.business} · {venue.title} · 공식 배치 r{venue.revision}</p>
    <div className="rd-summary">
      <div><div className="rd-figure">
        <Miniature item={plan} plan={flat}/>
        <button className="rd-button" onClick={()=>setFlat(!flat)}>{flat?"입체 보기":"평면 보기"}</button>
      </div>
      <p>{plan.custom ? "이용자 첨부" : "공식 배치"} · r{plan.revision} · {plan.tier}</p></div>
      <dl>
        <div><dt>일정</dt><dd>{localTime(row.starts_at)} ~<br/>{localTime(row.ends_at)} (한국 시간)</dd></div>
        <div><dt>인원</dt><dd>{row.guests}명</dd></div>
        <div><dt>집기</dt><dd>{row.equipment.map(v=>v.name+" "+v.quantity+"개").join(", ") || "요청 없음"}</dd></div>
        <div><dt>연락처</dt><dd>{row.contact}</dd></div>
        <div><dt>요청</dt><dd>{row.message}</dd></div>
      </dl>
    </div>
    {row.reply && <section className="rd-note">
      <div className="rd-row"><h3>호스트 답변</h3>{!!amount && <strong>{won(amount)}</strong>}</div>
      <p>{row.reply}</p>
    </section>}
    {!row.current && open && <p>시작 시각이 지났거나 공간 정보 또는 인증 상태가 변경됐습니다. <Link href="/collections?official_only=true">공식 공간 다시 확인</Link></p>}
    {row.status === "paid" && <p role="status">
      {row.paid_at && localTime(row.paid_at)} · {row.payment_mode === "live" ? "결제 승인" : "테스트 승인 · 실제 청구 없음"}
    </p>}
    {incoming && row.status === "requested" && row.current && <form className="rd-form" onSubmit={answer}>
      <div className="rd-actions">
        <button type="button" className="rd-button" aria-pressed={!decline} onClick={()=>setDecline(false)}>견적 작성</button>
        <button type="button" className="rd-button" aria-pressed={decline} onClick={()=>setDecline(true)}>대관 거절</button>
      </div>
      {!decline && <label>최종 견적 금액 (원)<input type="number" required name="amount" min="100" max="1000000000" placeholder="집기를 포함한 총액"/></label>}
      <label>{decline ? "거절 사유" : "견적 내용과 이용 조건"}<textarea key={String(decline)} name="reply" required maxLength={1000} rows={3}/></label>
      <button disabled={busy} className="rd-button rd-primary">{decline ? "거절 사유 보내기" : "견적 보내기"}</button>
    </form>}
    {!incoming && !!amount && ((row.status === "quoted" && row.current) || row.status === "paying") &&
      <PaymentButton rentalId={row.id} amount={amount} paying={row.status === "paying"} onUpdated={refresh}/>}
    {!incoming && open && <div className="rd-actions">
      {cancel && <button className="rd-button" disabled={busy} onClick={()=>change(()=>rentals.cancel(row.id))}>문의 취소 확정</button>}
      <button className="rd-button" disabled={busy} onClick={()=>setCancel(!cancel)}>{cancel?"유지하기":"문의 취소"}</button>
    </div>}
    {error && <p role="alert">{error}</p>}
  </article>;
}

function Inbox({ initial }: { initial: string }) {
  const workspace = useContext(WorkspaceName);
  const [rows, setRows] = useState<Receipt[]>();
  const [id, setId] = useState(initial);
  const [incoming, setIncoming] = useState<boolean>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const last = useRef(0);
  const refresh = useCallback(async () => {
    const current = ++last.current;
    setLoading(true);
    try {
      const data = await rentals.list();
      if (current === last.current) {
        setRows(data); setError("");
        setIncoming(prev => prev ?? (data.find(r => r.id === initial)?.incoming ?? !!data[0]?.incoming));
      }
    } catch (e) {
      if (current === last.current) {setRows(undefined);setError(failure(e));}
    } finally { if (current === last.current) setLoading(false); }
  }, [initial]);

  useEffect(()=>{
    void refresh();
    function reload(){ if(!document.hidden) void refresh(); }
    window.addEventListener("focus", reload);
    document.addEventListener("visibilitychange",reload);
    return ()=>{last.current++; window.removeEventListener("focus",reload);document.removeEventListener("visibilitychange",reload);};
  },[refresh]);

  const items = rows?.filter(r=>r.incoming===incoming);
  const active = items?.find(r=>r.id===id) ?? items?.[0];

  return <>
    <div className="rd-heading">
      <div><p>{workspace}</p><h1>대관 문의함</h1></div>
      <div className="rd-actions">
        <button className="rd-button" disabled={loading} onClick={refresh}><RefreshCw size={15}/>새로고침</button>
        <Link href="/collections?official_only=true" className="rd-button rd-primary">공식 공간 찾기</Link>
      </div>
    </div>
    {error && <p role="alert">{error}</p>}
    {!rows && !error && <p role="status">문의 내역을 불러오고 있습니다.</p>}
    {rows && <>
      <div className="rd-tabs">{[false,true].map(side=>
        <button key={String(side)} onClick={()=>{setIncoming(side);setId("");}} aria-pressed={side===incoming}>
          {side ? "받은 문의" : "보낸 문의"} {rows.filter(r=>r.incoming===side).length}
        </button>)}</div>
      {!active ? <section className="rd-empty"><h2>{incoming ? "받은 문의가 없습니다." : "보낸 문의가 없습니다."}</h2>
        {incoming ? <Link href="/hosts">공식 공간 관리</Link> : <Link href="/collections?official_only=true">대관할 공간 찾기</Link>}
      </section> : <div className="rd-inbox">
        <aside aria-label="문의 선택">{items?.map(r=><button key={r.id} onClick={()=>setId(r.id)} aria-pressed={active.id===r.id}>
          <span>{status(r)}</span><b>{r.venue.place} · {r.guests}명</b>
          <small>{localTime(r.starts_at)}</small>
        </button>)}</aside>
        <Details key={active.id + active.status} row={active} refresh={refresh}/>
      </div>}
    </>}
  </>;
}

export function RentalDesk({ entry, initial }: {entry:string; initial:string}) {
  const workspace = useContext(ActiveWorkspace);
  const viewer = useContext(ReadOnlyWorkspace);
  return <main className="gp-home rd">
    <header className="gp-header">
      <Link className="gp-brand" href="/"><Cuboid aria-hidden/>{SITE_NAME}</Link>
      <nav aria-label="주 메뉴"><Link href="/collections">공간 컬렉션</Link><Link href="/hosts">호스트 관리</Link></nav>
      <Link className="gp-studio" href={entry ? "/rentals" : "/spaces"}>{entry ? "대관 문의함" : "내 프로젝트"} <ArrowRight size={15}/></Link>
    </header>
    <div className="rd-shell" key={workspace}>
      {!workspace || viewer ? <p>대관을 문의하려면 로그인과 팀 편집 권한이 필요합니다. <Link href="/account?next=/rentals">계정 확인</Link></p> :
        entry ? <InquiryForm key={entry} entry={entry}/> : <Inbox key={initial} initial={initial}/>}
    </div>
  </main>;
}
