"use client";

import { SITE_NAME } from "@/lib/brand";
import Link from "next/link";
import Image from "next/image";
import { ArrowUpRight, Cuboid } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, setActiveWorkspace, type ExampleSummary, type Identity } from "@/lib/api";
import EmailCodeFields from "./EmailCodeFields";
import { drawingStartPath, placeStartPath, resumeDesignPath } from "@/lib/projectStartPaths";
import { readSizedDraft } from "@/lib/sizedDraft";
import { SizedPlanPreview, type SizedProjectInput } from "../venue/SizedProjectForm";
import TeamSettings from "./TeamSettings";
import StorageUsage from "./StorageUsage";
import SimulationAllowance from "./SimulationAllowance";
import { RecoveryCodeReceipt, RecoverySettings, ResetPasswordForm } from "./AccountRecovery";
import "./account.css";

function AccountDraft() {
  const [draft, setDraft] = useState<SizedProjectInput>();
  useEffect(() => { setDraft(readSizedDraft()); }, []);
  if (!draft) return null;
  return <aside className="account-draft" aria-label="로그인 후 이어서 설계할 공간">
    <SizedPlanPreview width={draft.width_m} depth={draft.depth_m} outdoors={draft.environment === "outdoor"} />
    <div><small>이어서 설계할 공간</small><h2>{draft.name}</h2>
      <p>{draft.environment === "outdoor" ? "야외" : "실내"} · {draft.width_m} × {draft.depth_m} m
        {draft.ceiling_m != null && <> · 천장 {draft.ceiling_m} m</>}</p>
      <Link href={resumeDesignPath}>치수 다시 보기 <ArrowUpRight size={15} aria-hidden="true" /></Link>
    </div>
  </aside>;
}

function AccountExample({ next }: { next: string }) {
  const slug = /^\/examples\/([^/?]+)(?:\/(?:plan|flow))?\/?(?:\?|$)/.exec(next)?.[1];
  const [example, setExample] = useState<ExampleSummary | null>(null);
  useEffect(() => {
    let active = true;
    api.examples().then(rows => {
      if (active) setExample(rows.find(item => item.slug === (slug ?? "hotel-banquet")) ?? null);
    }).catch(() => { /* Account access is available while the public gallery is offline. */ });
    return () => { active = false; };
  }, [slug]);
  if (!example) return null;
  return <aside className="account-example" aria-label="예제 공간">
    <Image src={`/design/${example.slug}.jpg`} width={1000} height={620} sizes="(min-width: 840px) 48vw, 112px"
      alt={`${example.name}의 실측 배치 모형`} />
    <div><small>{slug ? "이어서 편집할 예제" : "공개 설계 예제"} · {example.area_m2} m²</small>
      <Link href={slug ? next : `/examples/${example.slug}`}>{example.name}<ArrowUpRight size={18} aria-hidden="true" /></Link></div>
  </aside>;
}

export default function AccountPanel({ next, initialSignup }: { next: string; initialSignup: boolean }) {
  const [account, setAccount] = useState<Identity | null>(null);
  const [mode, setMode] = useState<"login" | "signup" | "reset">(initialSignup ? "signup" : "login");
  const privateBeta = Boolean(account?.private_beta);
  const signup = mode === "signup";
  const [initialCode, setInitialCode] = useState("");
  const [resetEmail, setResetEmail] = useState("");
  const passwordField = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [received, setReceived] = useState("");
  const [verified, setVerified] = useState(false);
  useEffect(() => {
    const token = new URLSearchParams(window.location.hash.slice(1)).get("invite");
    if (token) setReceived(token);
    let live = true;
    api.account().then(info => {
      if (!live) return;
      setActiveWorkspace(info.active ?? null);
      if (info.private_beta) setMode(token ? "signup" : "login");
      setAccount(info);
    }).catch((e: Error) => { if (live) setError(e.message); });
    const checkPage = (e: PageTransitionEvent) => { if (e.persisted) window.location.reload(); };
    window.addEventListener("pageshow", checkPage);
    return () => { live = false; window.removeEventListener("pageshow", checkPage); };
  }, []);
  useEffect(() => { if (resetEmail && mode === "login") passwordField.current?.focus(); }, [resetEmail, mode]);
  async function act(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await work(); }
    catch (e) { setError(e instanceof Error ? e.message : "요청을 처리하지 못했습니다."); }
    finally { setBusy(false); }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email")), password = String(form.get("password"));
    void act(async () => {
      const invite = privateBeta && received ? received : undefined;
      function clearInvite() {
        setReceived("");
        history.replaceState(null, "", "/account");
      }
      if (signup) {
        const { recovery_code, ...identity } = await api.register(email, password, String(form.get("workspace") ?? ""),
          form.has("issue_code"), String(form.get("email_code") ?? ""), invite);
        setActiveWorkspace(identity.active ?? null);
        if (invite) clearInvite();
        if (recovery_code) { setAccount(identity); setInitialCode(recovery_code); return; }
        if (received) setAccount(identity);
      } else {
        const identity = await api.login(email, password, invite);
        setActiveWorkspace(identity.active ?? null);
        if (invite) clearInvite();
        if (received) setAccount(identity);
      }
      if (!received || invite) window.location.assign(next);
    });
  }
  const current = account?.workspaces.find((w) => w.id === account.active);
  return <main className="gp-account">
    <Link className="gp-account-brand" href={privateBeta && !account?.active ? "/account" : "/"} prefetch={false}><Cuboid /> {SITE_NAME}</Link>
    <div className="account-content">
    <section aria-labelledby="account-heading">
      <h1 id="account-heading" ref={heading} tabIndex={-1}>{current ? current.name : mode === "reset" ? "계정 복구"
        : privateBeta ? signup ? "초대받은 팀에 참여" : "비공개 베타 로그인" : signup ? "워크스페이스 만들기" : "로그인"}</h1>
      {error && <p role="alert">{error}</p>}
      {!account && error && <button onClick={() => window.location.reload()}>다시 연결</button>}
      {!account && !error && <p role="status">계정 정보를 확인하고 있습니다.</p>}
      {account && !current && mode === "reset" && <ResetPasswordForm mailEnabled={Boolean(account.mail_enabled)} onComplete={email => { setResetEmail(email); setMode("login"); }}
        onCancel={() => { setMode("login"); requestAnimationFrame(() => heading.current?.focus()); }} />}
      {account && !current && mode !== "reset" && <>
        {resetEmail && !signup && <p role="status">새 비밀번호로 로그인하세요.</p>}
        {privateBeta && <p>{received ? "초대받은 이메일을 입력하세요." : "처음이라면 팀에서 받은 초대 링크를 열어 주세요."}</p>}
        {received && !privateBeta && <p>로그인 후 초대받은 워크스페이스에 참여할 수 있습니다.</p>}
        {next === "/billing" && <p>구독을 관리할 팀의 소유자 계정으로 로그인하세요.</p>}
        {next === drawingStartPath && <p>로그인 후 편집할 워크스페이스를 확인하고 내 도면을 등록하세요.</p>}
        {next === placeStartPath && <p>로그인하면 이 탭에서 만든 장소와 가구 배치로 돌아갑니다.</p>}
        <form key={mode} method="post" onSubmit={submit}>
          {signup && !privateBeta && <label>워크스페이스 이름<input required maxLength={100} name="workspace" placeholder="회사 또는 팀 이름" /></label>}
          {signup && account.mail_enabled ? <EmailCodeFields purpose="signup" disabled={busy} inviteToken={privateBeta ? received : undefined} /> :
            <label>이메일<input required autoComplete="username" type="email" maxLength={254} name="email" spellCheck={false} defaultValue={signup ? "" : resetEmail} /></label>}
          <label>비밀번호<input ref={passwordField} required autoComplete={signup ? "new-password" : "current-password"} type="password" minLength={signup ? 12 : 1} maxLength={256} name="password" placeholder={signup ? "12자 이상" : undefined} /></label>
          {signup && <label className="account-code-option"><input type="checkbox" name="issue_code" defaultChecked={!account.mail_enabled} />일회용 복구 코드도 발급받기</label>}
          <button disabled={busy} className="account-primary">{signup ? privateBeta ? "가입하고 팀 참여" : "계정과 워크스페이스 생성" : privateBeta && received ? "로그인하고 팀 참여" : "로그인"}</button>
        </form>
        {!signup && <button type="button" className="account-link" disabled={busy} onClick={() => { setError(""); setResetEmail(""); setMode("reset"); }}>비밀번호를 잊으셨나요?</button>}
        {(!privateBeta || received) && <button className="account-link" disabled={busy} onClick={() => { setError(""); setResetEmail(""); setMode(signup ? "login" : "signup"); }}>{signup ? "이미 계정이 있어요 · 로그인" : "새 계정 만들기"}</button>}
        {privateBeta && received && <a href="/account" className="account-link">초대 없이 로그인</a>}
      </>}
      {current && initialCode && <RecoveryCodeReceipt code={initialCode} done={() => {
        if (received) setInitialCode("");
        else window.location.assign(next);
      }} />}
      {current && !initialCode && <>
        <p>{account?.email} · {current.role === "owner" ? "소유자" : current.role === "editor" ? "편집자" : "열람자"}</p>
        {(account?.workspaces.length ?? 0) > 1 && <label>현재 워크스페이스<select value={current.id} disabled={busy} onChange={(e) => {
          const id = e.target.value;
          void act(async () => { setAccount(await api.chooseWorkspace(id)); });
        }}>{account?.workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></label>}
        {received && <button disabled={busy} className="account-primary" onClick={() => void act(async () => {
          setAccount(await api.acceptInvitation(received)); setReceived(""); history.replaceState(null, "", "/account");
        })}>워크스페이스 초대 수락</button>}
        <a className="account-primary" href={next}>{next === "/billing" ? "팀 구독 관리 열기" : next === drawingStartPath ? "내 도면 등록으로 돌아가기" : next === placeStartPath ? "장소 배치로 돌아가기" : next === resumeDesignPath ? "공간 설계로 돌아가기" : "스튜디오 열기"}</a>
        {current.role === "owner" && next !== "/billing" && <Link href="/billing">요금제 · 구독 및 결제 내역</Link>}
        {account?.mail_enabled && account.email && !account.email_verified && <details className="account-recovery">
          <summary>이메일 인증하기</summary>
          <form method="post" onSubmit={event => {
            event.preventDefault();
            const code = String(new FormData(event.currentTarget).get("email_code"));
            void act(async () => { setAccount(await api.verifyEmail(code)); setVerified(true); });
          }}>
            <p>인증 후 이메일로 비밀번호를 재설정할 수 있어요.</p>
            <EmailCodeFields purpose="verify" email={account.email} disabled={busy} />
            <button className="account-primary" disabled={busy}>인증하기</button>
          </form>
        </details>}
        {verified && <p role="status">이메일 인증을 마쳤습니다.</p>}
        <RecoverySettings email={account?.email ?? ""} active={Boolean(account?.has_recovery_code)}
          onIssued={() => setAccount(old => old && { ...old, has_recovery_code: true })} />
        {current.role === "owner" && <TeamSettings key={current.id} workspace={current.id} privateBeta={privateBeta} />}
        <button className="account-link" disabled={busy} onClick={() => void act(async () => {
          await api.logout();
          setActiveWorkspace(null);
          window.location.replace(next === resumeDesignPath || next === placeStartPath || next === drawingStartPath || next === "/billing" ? "/account?next=" + encodeURIComponent(next) : "/account");
        })}>로그아웃</button>
      </>}
    </section>
    {current && !initialCode && <div className="account-usage" key={current.id}>
      <SimulationAllowance workspace={current.id} owner={current.role === "owner"} />
      <StorageUsage workspace={current.id} owner={current.role === "owner"} />
    </div>}
    {account && !current && !privateBeta && mode !== "reset" && next !== "/billing" && next !== drawingStartPath && next !== placeStartPath && (next === resumeDesignPath ? <AccountDraft /> : <AccountExample next={next} />)}
    </div>
  </main>;
}
