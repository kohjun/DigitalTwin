"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "@/lib/api";
import EmailCodeFields from "./EmailCodeFields";

export function RecoveryCodeReceipt({ code, done }: { code: string; done: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const [copyStatus, setCopyStatus] = useState("");
  useEffect(() => { heading.current?.focus(); }, []);
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopyStatus("복사했습니다. 개인 보관함에 붙여 넣으세요.");
    } catch {
      field.current?.focus(); field.current?.select();
      setCopyStatus("코드를 선택했습니다. 기기의 복사 기능을 사용하세요.");
    }
  }
  return <div className="account-recovery-receipt">
    <h2 ref={heading} tabIndex={-1}>복구 코드를 보관하세요</h2>
    <p>지금만 볼 수 있는 일회용 코드입니다. 비밀번호 관리자에 저장하세요.</p>
    <label htmlFor="issued-recovery-code">일회용 복구 코드</label>
    <textarea id="issued-recovery-code" ref={field} readOnly rows={2} value={code} spellCheck={false}
      onFocus={e => e.currentTarget.select()} />
    <button type="button" onClick={() => void copy()}>코드 복사</button>
    {copyStatus && <p role="status">{copyStatus}</p>}
    <button className="account-primary" type="button" onClick={done}>코드를 보관했습니다</button>
  </div>;
}

export function RecoverySettings({ email, active, onIssued }: { email: string; active: boolean; onIssued: () => void }) {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const summary = useRef<HTMLElement>(null);
  async function issue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const password = String(new FormData(form).get("password"));
    setBusy(true); setError("");
    try {
      const issued = await api.issueRecoveryCode(password);
      if (form.isConnected) { form.reset(); setCode(issued.recovery_code); }
      onIssued();
    } catch (e) { setError(e instanceof Error ? e.message : "복구 코드를 발급하지 못했습니다."); }
    finally { setBusy(false); }
  }
  return <details className="account-recovery" onToggle={event => {
    setOpen(event.currentTarget.open);
    if (!event.currentTarget.open) { setCode(""); setError(""); }
  }}>
    <summary ref={summary}>계정 복구 코드 <small>{active ? "발급됨" : "미발급"}</small></summary>
    {open && (code ? <RecoveryCodeReceipt code={code} done={() => { setCode(""); summary.current?.focus(); }} /> :
      <form method="post" aria-label="복구 코드 발급" onSubmit={issue}>
        <p>{active ? "새 코드를 발급하면 이전 코드는 만료됩니다." : "미리 보관한 코드로 비밀번호를 재설정할 수 있습니다."}</p>
        <input type="hidden" name="email" autoComplete="username" value={email} />
        <label htmlFor="recovery-current-password">현재 비밀번호<input id="recovery-current-password" type="password" name="password"
          autoComplete="current-password" maxLength={256} required enterKeyHint="done" /></label>
        {error && <p role="alert">{error}</p>}
        <button type="submit" disabled={busy}>{active ? "새 복구 코드 발급" : "복구 코드 발급"}</button>
      </form>)}
  </details>;
}

export function ResetPasswordForm({ mailEnabled, onComplete, onCancel }: { mailEnabled: boolean; onComplete: (email: string) => void; onCancel: () => void }) {
  const [byEmail, setByEmail] = useState(mailEnabled);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [visible, setVisible] = useState(false);
  const emailField = useRef<HTMLInputElement>(null), errorText = useRef<HTMLParagraphElement>(null);
  useEffect(() => { emailField.current?.focus(); }, [byEmail]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email"));
    setBusy(true); setError("");
    try {
      await api.resetPassword(email, String(form.get(byEmail ? "email_code" : "recovery_code")), String(form.get("new_password")), byEmail ? "email" : "recovery");
      onComplete(email);
    } catch (e) {
      setError(e instanceof Error ? e.message : "비밀번호를 재설정하지 못했습니다.");
      requestAnimationFrame(() => errorText.current?.focus());
    } finally { setBusy(false); }
  }
  return <>
    <p>{byEmail ? "인증된 이메일로 번호를 받으세요." : "보관한 복구 코드를 입력하세요."} 변경 후 모든 기기에서 로그아웃됩니다.</p>
    <form method="post" onSubmit={submit} aria-labelledby="account-heading">
      {byEmail ? <EmailCodeFields purpose="reset" disabled={busy} /> : <>
      <label htmlFor="recovery-email">이메일<input id="recovery-email" ref={emailField} type="email" name="email" required maxLength={254}
        spellCheck={false} autoComplete="username" enterKeyHint="next" /></label>
      <label htmlFor="recovery-code">복구 코드<input id="recovery-code" name="recovery_code" type="password" required
        autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} maxLength={128} enterKeyHint="next" /></label></>}
      <label htmlFor="recovery-new-password">새 비밀번호<input id="recovery-new-password" name="new_password" required
        type={visible ? "text" : "password"} minLength={12} maxLength={256} autoComplete="new-password" enterKeyHint="done" aria-describedby="new-password-hint" /></label>
      <div className="recovery-password-options"><small id="new-password-hint">12자 이상</small>
        <button type="button" className="account-link" aria-pressed={visible} onClick={() => setVisible(!visible)}>비밀번호 표시</button></div>
      {error && <p role="alert" ref={errorText} tabIndex={-1}>{error}</p>}
      <button type="submit" className="account-primary" disabled={busy}>비밀번호 재설정</button>
    </form>
    {mailEnabled && <button className="account-link" type="button" disabled={busy} onClick={() => { setError(""); setByEmail(!byEmail); }}>
      {byEmail ? "복구 코드로 재설정" : "이메일로 재설정"}
    </button>}
    <button className="account-link" type="button" onClick={onCancel} disabled={busy}>로그인으로 돌아가기</button>
  </>;
}
