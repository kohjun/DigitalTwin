"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowUpRight } from "lucide-react";
import { api, ApiError, type BillingInvoice, type Identity, type PlanTerms, type Subscription } from "@/lib/api";
import { billDate, openBillingAuth, won } from "@/lib/billing";
import { BillingLayout, BillingTiming, Limits } from "./BillingLayout";

const stateLabel = {
  free: "기본 이용 중", checkout: "카드 등록 대기", active: "구독 이용 중", past_due: "결제 확인 필요",
  canceling: "해지 예약됨", ended: "구독 종료",
};
const paymentLabel = { pending: "결제 진행 중", paid: "결제 완료", declined: "결제 거절", uncertain: "결제사 확인 중", void: "결제 취소" };
function safeReceipt(value?: string | null) {
  if (!value) return;
  try {
    const url = new URL(value);
    if (url.origin === "https://dashboard.tosspayments.com" && url.pathname === "/sales-slip" &&
      !url.username && !url.password && !url.hash && url.searchParams.get("transactionId") &&
      [...url.searchParams.keys()].every(key => key === "transactionId" || key === "ref")) return url.href;
  } catch { /* A receipt is optional. */ }
}
function Statements({ invoices }: { invoices: BillingInvoice[] }) {
  return <section className="bill-statements"><h2>결제 내역</h2>{invoices.length === 0 ? <p>아직 청구된 결제가 없습니다.</p> :
    <ul>{invoices.map(item => {
      const receipt = item.status === "paid" && safeReceipt(item.receipt_url);
      return <li key={item.order_id}><div><strong>{won(item.amount_krw)}</strong><span>{paymentLabel[item.status]}</span></div>
        <p>{item.plan_name}{item.payment_mode === "test" && " · 테스트 결제"}</p>
        {item.status === "paid" && <p>이용 기간 {billDate(item.period_start)} – {billDate(item.period_end)}</p>}
        {item.paid_at && <small>결제일 {billDate(item.paid_at)}</small>}
        <details><summary>주문 번호</summary><small>{item.order_id}</small></details>
        {receipt && <a href={receipt} target="_blank" rel="noreferrer noopener">영수증 보기 <ArrowUpRight size={15} aria-hidden="true"/></a>}</li>;
    })}</ul>}</section>;
}
function CheckoutForm({ terms, busy, test, onSubmit }: { terms: PlanTerms; busy: boolean; test: boolean; onSubmit(): void }) {
  const [consent, setConsent] = useState(false);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (consent && !busy) onSubmit();
  }
  return <form className="bill-checkout" onSubmit={submit} aria-labelledby="choose-plan">
    <h2 id="choose-plan">{terms.name}</h2><p className="bill-price">{won(terms.monthly_krw)} <small>/ 월</small></p>
    <Limits storage={terms.storage_bytes} runs={terms.monthly_runs}/>
    <fieldset><legend>정기 결제 동의</legend>
      {test && <p className="bill-notice">테스트 결제 환경입니다.</p>}
      <p>토스페이먼츠에서 카드 등록을 마치면 첫 {won(terms.monthly_krw)}을 결제합니다. 이후 매월 구독 시작일에 같은 금액이 자동 결제됩니다.</p>
      <p>구독 관리에서 다음 결제 전에 해지를 예약하면 결제한 기간까지 이용할 수 있습니다.</p>
      <label htmlFor="bill-consent"><input id="bill-consent" required type="checkbox" checked={consent} disabled={busy}
        onChange={e => setConsent(e.target.checked)}/> <span>{terms.name} 요금제와 월 {won(terms.monthly_krw)} 정기 결제에 동의합니다.</span></label>
    </fieldset><button className="bill-button" disabled={busy || !consent}>월 {won(terms.monthly_krw)} 구독 · 카드 등록</button>
  </form>;
}

export default function SubscriptionDesk() {
  const [team, setTeam] = useState<Identity["workspaces"][number] | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [details, setDetails] = useState<Subscription>();
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [cancelRequested, setCancelRequested] = useState(false);
  useEffect(() => {
    let alive = true;
    async function load() {
      const identity = await api.account();
      if (!alive) return;
      const active = identity.workspaces.find(item => item.id === identity.active) ?? null;
      setTeam(active);
      const result = active?.role === "owner" ? await api.subscription(active.id) : undefined;
      if (alive) { setDetails(result); setLoaded(true); }
    }
    load().catch(() => { if (alive) setError("구독 정보를 불러오지 못했습니다. 계정과 연결 상태를 확인하세요."); });
    function returned(event: PageTransitionEvent) { if (event.persisted) window.location.reload(); }
    window.addEventListener("pageshow", returned);
    return () => { alive = false; window.removeEventListener("pageshow", returned); };
  }, [refresh]);
  function reload() {
    setError(""); setNotice(""); setDetails(undefined); setLoaded(false); setCancelRequested(false); setRefresh(i => i + 1);
  }
  async function change(operation: (workspace: string) => Promise<void>) {
    if (!team || lock.current) return;
    lock.current = true; setBusy(true); setError(""); setNotice("");
    try {
      const identity = await api.account();
      if (identity.active !== team.id || identity.workspaces.find(w => w.id === team.id)?.role !== "owner") {
        reload(); setNotice("활성 팀이 변경되었습니다. 팀과 요금제를 다시 확인하세요."); return;
      }
      await operation(team.id);
    } catch (e) {
      if (e instanceof ApiError && (e.status === 403 || e.status === 409)) reload();
      setError(e instanceof Error ? e.message : "요청을 처리하지 못했습니다. 구독 상태를 확인하세요.");
    } finally { lock.current = false; setBusy(false); }
  }
  const billing = details?.billing;
  const canChoose = billing && ["free", "checkout", "ended"].includes(billing.state);
  const terms = billing?.terms;
  const paid = details?.effective_plan;
  const historyOnly = !paid && (billing?.state === "active" || billing?.state === "canceling");
  const latest = billing?.invoices?.[0];
  const confirming = latest?.status === "uncertain" || latest?.status === "pending";
  function renewal(enabled: boolean) {
    const target = billing?.checkout_id ?? latest?.order_id;
    if (!target) { reload(); return; }
    void change(async id => {
      setDetails(await api.renewal(id, enabled, target));
      setCancelRequested(false);
      setNotice(enabled ? "자동 갱신을 다시 시작했습니다." : billing?.state === "checkout" ? "등록 대기 중인 신청을 취소했습니다." : "자동 갱신을 해지했습니다.");
    });
  }
  return <BillingLayout owner><header className="bill-intro"><h1>팀 구독 관리</h1>
    {team && <p>{team.name}</p>}</header>
    {error && <div className="bill-notice" role="alert">{error} <button className="bill-text" disabled={busy} onClick={reload}>현재 상태 확인</button></div>}
    <div role="status">{notice && <p className="bill-notice">{notice}</p>}</div>
    {!loaded && !error && <p role="status">구독 정보를 확인하고 있습니다.</p>}
    {loaded && team?.role !== "owner" && <section className="bill-card"><h2>팀 소유자 계정이 필요합니다</h2>
      <p>워크스페이스의 소유자가 요금제를 선택하고 결제 내역을 열람할 수 있습니다.</p>
      <Link href="/account?next=%2Fbilling" className="bill-button">계정 및 팀 선택</Link></section>}
    {billing && details && <><div className="bill-grid bill-owner"><section className="bill-card">
      <div className="bill-card-heading"><h2>현재 요금제</h2><span className="bill-state">{historyOnly ? "기본 이용 중" : stateLabel[billing.state]}</span></div>
      <p className="bill-current">{paid ? paid.name : "기본 워크스페이스"}</p>
      {paid && <p className="bill-price">{won(paid.monthly_krw)} <small>/ 월</small></p>}
      <Limits storage={paid ? paid.storage_bytes : details.free_storage_bytes} runs={paid ? paid.monthly_runs : details.free_monthly_runs}/>
      {paid && billing.paid_through && <p>{billing.cancel_at_period_end ? "이용 종료 예정일" : "다음 갱신 예정일"} <strong>{billDate(billing.paid_through)}</strong></p>}
      {billing.state === "checkout" && <><p>아직 카드 등록을 완료하지 않았습니다.</p>
        <button className="bill-text" type="button" disabled={busy} onClick={() => renewal(false)}>등록 대기 중인 신청 취소</button></>}
      <Link href="/account?next=%2Fbilling" className="bill-text">팀 사용량 확인 <ArrowUpRight size={15} aria-hidden="true"/></Link>
    </section><div className="bill-actions"><section className="bill-card">
      {canChoose && details.enabled && details.offer ? <CheckoutForm key={JSON.stringify([team?.id, details.offer])} terms={details.offer}
        busy={busy} test={details.mode === "test"} onSubmit={() => void change(async id => {
          const checkout = await api.checkout(id, details.offer!);
          await openBillingAuth(id, checkout);
        })}/> : canChoose ? <><h2>기본 요금제 이용 중</h2><p>현재 신규 유료 구독은 받지 않습니다.</p><Link className="bill-button" href="/spaces">내 프로젝트 열기</Link></> :
        <><h2>자동 갱신</h2>
        {billing.state === "past_due" && <><p>{confirming ? "결제사에서 청구 결과를 확인하고 있습니다." : "최근 청구를 완료하지 못했습니다. 결제 내역에서 처리 상태를 확인하세요."}</p>
          {terms && <p>신청한 구독 <strong>{terms.name} · 월 {won(terms.monthly_krw)}</strong></p>}</>}
        {historyOnly && <p>다른 결제 환경에서 등록한 구독 기록이 있습니다. 현재 팀에는 기본 이용 한도가 적용됩니다.</p>}
        {billing.state === "active" && paid && details.mode !== "off" && <p>매월 {won(paid.monthly_krw)}을 등록된 카드로 결제합니다.</p>}
        {billing.cancel_at_period_end ? <>{billing.can_resume && details.mode !== "off" ? <><p>다음 자동 결제를 해지했습니다. 남은 이용 기간 안에 갱신을 다시 시작할 수 있습니다.</p>
          <button type="button" className="bill-button" disabled={busy} onClick={() => renewal(true)}>월 {terms && won(terms.monthly_krw)} 자동 갱신 재개</button></> :
          <p>{billing.state === "past_due" ? "거래 확인이 필요합니다. 운영자에게 문의하세요." : "자동 갱신이 중지되었습니다. 결제한 기간이 끝나면 구독을 다시 신청할 수 있습니다."}</p>}</> :
          (billing.state === "active" || billing.state === "past_due") && (cancelRequested ? <div className="bill-confirm"><p>{team?.name}의 자동 갱신을 해지할까요? {paid && billing.paid_through ? billDate(billing.paid_through) + "까지 기존 요금제를 이용합니다." : "앞으로 청구할 결제를 중지합니다. 이미 진행 중인 결제 결과는 내역에서 확인하세요."}</p>
            <button type="button" className="bill-button" disabled={busy} onClick={() => renewal(false)}>{paid ? "해지 예약 확정" : "자동 갱신 해지 확정"}</button>
            <button className="bill-text" type="button" disabled={busy} onClick={() => setCancelRequested(false)}>구독 유지</button></div> :
            <button type="button" className="bill-text" disabled={busy} onClick={() => setCancelRequested(true)}>다음 자동 갱신 해지</button>)}
        {details.mode === "off" && !billing.cancel_at_period_end && <p>결제 서비스 연결이 일시 중지되었습니다. 자동 갱신을 해지하거나 나중에 다시 확인하세요.</p>}
        {billing.can_retry && details.mode !== "off" && latest && <button className="bill-button" disabled={busy} onClick={() => void change(async id => {
          const result = confirming ? await api.verifyPayment(id, latest.order_id) : await api.retryPayment(id, latest.order_id);
          const outcome = result.billing.invoices?.[0]?.status;
          setDetails(result);
          if (outcome === "paid") setNotice("결제를 확인했습니다.");
          else if (outcome === "declined") setNotice("결제가 거절됐습니다. 결제 수단을 확인하세요.");
          else setNotice("아직 결과를 확인할 수 없습니다. 잠시 후 다시 확인하세요.");
        })}>{confirming ? "기존 결제 결과 다시 확인" : won(latest.amount_krw) + " 다시 결제"}</button>}
        </>}
    </section>{!canChoose && <Statements invoices={billing.invoices ?? []}/>}</div></div>
      {canChoose && <Statements invoices={billing.invoices ?? []}/>}<BillingTiming paid={!canChoose || Boolean(details.enabled && details.offer)}/></>}
  </BillingLayout>;
}
