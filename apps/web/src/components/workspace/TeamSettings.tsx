"use client";

import { useEffect, useState } from "react";
import { api, ApiError, type TeamMember } from "@/lib/api";
import { useConfirm } from "@/components/feedback/Confirm";

type PendingInvite = Awaited<ReturnType<typeof api.pendingInvitations>>[number];

export default function TeamSettings({ workspace, privateBeta = false }: { workspace: string; privateBeta?: boolean }) {
  const confirm = useConfirm();
  const [open, setOpen] = useState(false);
  const [members, setMembers] = useState<TeamMember[] | null>(null);
  const [pending, setPending] = useState<PendingInvite[]>([]);
  const [issued, setIssued] = useState<{ id: string; url: string; role: string } | null>(null);
  const [role, setRole] = useState<"editor" | "viewer">("viewer");
  const [email, setEmail] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);

  function showError(reason: unknown, fallback: string) {
    if (reason instanceof ApiError && [401, 403, 409].includes(reason.status)) {
      setIssued(null);
      setPending([]);
      setMembers(null);
      setNotice("");
      setStale(true);
    }
    setError(reason instanceof Error ? reason.message : fallback);
  }

  useEffect(() => {
    if (!open || stale) return;
    let active = true;
    setError("");
    Promise.all([api.teamMembers(workspace), api.pendingInvitations(workspace)]).then(([rows, invites]) => {
      if (!active) return;
      setMembers(rows);
      setPending(invites);
      setIssued((link) => link && invites.some((invite) => invite.id === link.id) ? link : null);
    })
      .catch((e: unknown) => { if (active) showError(e, "팀원 목록을 불러오지 못했습니다."); });
    const onFocus = () => setRefresh((n) => n + 1);
    window.addEventListener("focus", onFocus);
    return () => { active = false; window.removeEventListener("focus", onFocus); };
  }, [open, refresh, workspace, stale]);

  async function invite() {
    setBusy("invite");
    setError("");
    setNotice("");
    try {
      const { id, token } = await api.invite(role, privateBeta ? email.trim() : undefined);
      setIssued({ id, url: `${location.origin}/account#invite=${token}`, role });
      setRefresh((n) => n + 1);
    } catch (e) { showError(e, "초대 링크를 만들지 못했습니다."); }
    finally { setBusy(""); }
  }

  async function copyInvite(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setNotice("링크를 복사했습니다.");
    } catch { setNotice("위 링크를 선택해 복사하세요."); }
  }

  async function revoke(invite: PendingInvite) {
    const result = await confirm({
      title: "초대 링크를 취소할까요?",
      body: "이 링크로는 팀에 참여할 수 없게 됩니다.",
      confirmLabel: "초대 취소",
    });
    if (!result.confirmed) return;
    setBusy(invite.id);
    setError("");
    setNotice("");
    try {
      await api.revokeInvitation(workspace, invite.id);
      setNotice("초대를 취소했습니다.");
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) {
        showError(e, "초대를 취소하지 못했습니다.");
        return;
      }
      setNotice(e.message);
    } finally { setBusy(""); }
    setIssued((link) => link?.id === invite.id ? null : link);
    setPending((rows) => rows.filter((row) => row.id !== invite.id));
    setRefresh((n) => n + 1);
  }

  async function change(member: TeamMember, role: "viewer" | "editor") {
    setBusy(member.id);
    setError("");
    try {
      await api.changeTeamRole(workspace, member.id, role);
      setMembers((rows) => rows?.map((m) => m.id === member.id ? { ...m, role } : m) ?? null);
      setRefresh((n) => n + 1);
    } catch (e) { showError(e, "팀원 권한을 변경하지 못했습니다."); }
    finally { setBusy(""); }
  }

  async function remove(member: TeamMember) {
    const result = await confirm({ title: member.email + "의 팀 접근을 회수할까요?",
      body: "이 워크스페이스에서 사용 중인 세션이 종료됩니다.", confirmLabel: "접근 회수", tone: "danger",
      action: () => api.removeTeamMember(workspace, member.id) });
    if (result.confirmed) {
      setMembers((rows) => rows?.filter((m) => m.id !== member.id) ?? null);
      setRefresh((n) => n + 1);
    }
  }

  return <details className="team-settings" onToggle={(e) => setOpen(e.currentTarget.open)}>
    <summary>팀원 초대·권한 관리</summary>
    {open && stale && <>
      <p role="alert">{error}</p>
      <button type="button" onClick={() => window.location.reload()}>계정 새로고침</button>
    </>}
    {open && !stale && <>
      <fieldset>
        <legend>팀원 초대</legend>
        {privateBeta && <label>초대할 이메일<input required type="email" autoComplete="off" maxLength={254}
          value={email} disabled={Boolean(busy)} onChange={event => {
            setEmail(event.target.value); setIssued(null); setNotice(""); setError("");
          }} /></label>}
        <label>초대할 권한<select value={role} disabled={Boolean(busy)} onChange={(e) => {
          setRole(e.target.value as "viewer" | "editor"); setIssued(null); setNotice("");
        }}>
          <option value="viewer">열람자</option><option value="editor">편집자</option>
        </select></label>
        <button type="button" disabled={Boolean(busy) || (privateBeta && !email.trim())} onClick={() => void invite()}>일회용 초대 링크 만들기</button>
        {issued && <>
          {privateBeta && <p>링크를 직접 전달하세요. 입력한 이메일로만 참여할 수 있습니다.</p>}
          <label>{issued.role === "editor" ? "편집자" : "열람자"} 초대 링크 · 48시간 유효<input readOnly value={issued.url} onFocus={(e) => e.target.select()} /></label>
          <button type="button" onClick={() => void copyInvite(issued.url)}>링크 복사</button>
        </>}
        {notice && <p role="status">{notice}</p>}
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <button className="account-link" disabled={Boolean(busy)} onClick={() => setRefresh((n) => n + 1)}>목록 새로고침</button>
      {!members && !error && <p role="status">팀원 목록을 불러오는 중…</p>}
      {pending.length > 0 && <>
        <strong>수락 대기 {pending.length}건</strong>
        <ul aria-label="수락 대기">{pending.map((item) => <li key={item.id}>
          <div>
            <span>{item.role === "editor" ? "편집자" : "열람자"}{issued?.id === item.id && " · 위 링크"}</span>
            <button disabled={Boolean(busy)} onClick={() => void revoke(item)}>초대 취소</button>
          </div>
          <small>{new Date(item.expires_at).toLocaleString("ko-KR")} 만료</small>
        </li>)}</ul>
      </>}
      {members && <strong>팀원 {members.length}명</strong>}
      <ul>{members?.map((m) => <li key={m.id}>
        <strong>{m.email}</strong>
        {m.role === "owner" ? <span>소유자</span> : <div>
          <label>팀원 권한<select aria-label={m.email + " 팀원 권한"} value={m.role} disabled={Boolean(busy)}
            onChange={(e) => void change(m, e.target.value as "viewer" | "editor")}>
            <option value="viewer">열람자</option><option value="editor">편집자</option>
          </select></label>
          <button disabled={Boolean(busy)} onClick={() => void remove(m)}>접근 회수</button>
        </div>}
      </li>)}</ul>
    </>}
  </details>;
}
