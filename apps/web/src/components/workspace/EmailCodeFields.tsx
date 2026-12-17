"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";

export default function EmailCodeFields({ purpose, email, disabled, inviteToken }: {
  purpose: "signup" | "reset" | "verify"; email?: string; disabled: boolean; inviteToken?: string;
}) {
  const address = useRef<HTMLInputElement>(null);
  const code = useRef<HTMLInputElement>(null);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");
  const [remaining, setRemaining] = useState(0);
  useEffect(() => {
    if (!sent) return;
    const deadline = Date.now() + 60000;
    const interval = window.setInterval(() => {
      const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      setRemaining(seconds);
      if (!seconds) window.clearInterval(interval);
    }, 1000);
    return () => window.clearInterval(interval);
  }, [sent]);
  async function send() {
    if (address.current && !address.current.reportValidity()) return;
    setSending(true);
    setError("");
    setSent(false);
    try {
      await api.sendEmailCode(email ?? address.current!.value.trim(), purpose, inviteToken);
      setSent(true);
      setRemaining(60);
      if (code.current) { code.current.value = ""; code.current.focus(); }
    } catch (e) {
      setError(e instanceof Error ? e.message : "메일을 보내지 못했습니다.");
    } finally { setSending(false); }
  }
  return <>
    <div className="account-email">
      {email ? <span>{email}</span> : <label>이메일<input ref={address} type="email" required maxLength={254}
        autoComplete="username" name="email" spellCheck={false} readOnly={sending}
        onChange={() => {
          setSent(false); setRemaining(0); setError("");
          if (code.current) code.current.value = "";
        }} /></label>}
      <button type="button" disabled={disabled || sending || remaining > 0} onClick={() => void send()}>
        {sending ? "전송 중…" : remaining ? `재전송 ${remaining}초` : sent ? "다시 받기" : "인증번호 받기"}
      </button>
    </div>
    {error && <p role="alert">{error}</p>}
    <label>인증번호<input ref={code} name="email_code" inputMode="numeric" autoComplete="one-time-code"
      required maxLength={8} pattern="[0-9]{8}" placeholder="숫자 8자리" />
      {sent && <small role="status">메일을 확인하세요. 인증번호는 10분간 유효합니다.</small>}
    </label>
  </>;
}
