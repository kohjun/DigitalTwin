"use client";

import { Copy, RefreshCw, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, type ExternalAccess, type ExternalProposal, type ProjectSummary } from "@/lib/api";
import { materialNames, type Piece } from "../assistant/individualDesign";
import { interiors } from "../assistant/interiors";
import "./external-access.css";

const dateTime = new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium", timeStyle: "short" });
const signed = (n: number) => (n > 0 ? "+" : "") + n;
function position(p: ExternalProposal["changes"][number]["before"]) {
  const coords = p.center.map(v => Number(v.toFixed(3))).join(", ");
  return `(${coords})m` + (p.rotation_deg == null ? "" : ` · ${Number(p.rotation_deg.toFixed(2))}°`);
}

function design(look?: Piece | null) {
  if (!look) return "개별 설정 없음";
  return <>{look.style && interiors[look.style].label}
    {look.material && " " + materialNames[look.material]}
    {look.color && <> <i className="external-swatch" style={{ backgroundColor: look.color }} /> {look.color}</>}</>;
}

function TokenReceipt({ token, dismiss }: { token: string; dismiss: () => void }) {
  const [visible, setVisible] = useState(false);
  const [message, setMessage] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(token);
      setMessage("토큰을 복사했습니다.");
    } catch {
      setVisible(true);
      setMessage("아래 토큰을 선택해 직접 복사하세요.");
    }
  }
  return <section className="external-receipt" aria-label="발급한 토큰">
    <strong>지금만 토큰을 확인할 수 있습니다.</strong>
    <p>연결할 도구의 비밀 설정에 보관하세요. 이 창을 닫으면 다시 볼 수 없습니다.</p>
    {message && <p role="status">{message}</p>}
    {visible && <code translate="no">{token}</code>}
    <div className="external-row">
      <button className="project-primary" onClick={copy}><Copy size={15} aria-hidden="true" />토큰 복사</button>
      <button className="project-secondary" onClick={() => setVisible(!visible)}>{visible ? "토큰 숨기기" : "토큰 표시"}</button>
      <button className="project-inline" onClick={dismiss}>보관 완료</button>
    </div>
  </section>;
}

function Instructions({ workspace }: { workspace: string }) {
  return <details className="external-help">
    <summary>MCP 연결 방법</summary>
    <p>외부 도구에 로컬 MCP 서버를 추가하고 DreyfussLab 프로젝트 루트에서 아래 명령을 실행하도록 설정하세요.</p>
    <code>uv run --extra mcp python -m edt_agent.mcp_server</code>
    <p>서버의 환경 변수에 다음 값을 등록하세요.</p>
    <dl>
      <dt>DREYFUSSLAB_API_URL</dt><dd>{window.location.origin}/api</dd>
      <dt>DREYFUSSLAB_WORKSPACE_ID</dt><dd>{workspace}</dd>
      <dt>DREYFUSSLAB_TOKEN</dt><dd>이 프로젝트에서 발급한 토큰</dd>
    </dl>
  </details>;
}

function ChangeReview({ proposal, revision, busy, decide }: {
  proposal: ExternalProposal; revision?: number; busy: boolean; decide: (action: "approve" | "reject") => void;
}) {
  const stale = revision != null && revision > proposal.base_revision;
  return <article className="external-review">
    <div className="external-row">
      <strong>{proposal.layout_name} · r{proposal.base_revision} 기준</strong>
      <time dateTime={proposal.created_at}>{dateTime.format(new Date(proposal.created_at))}</time>
    </div>
    <ul>{proposal.changes.map(change => <li key={change.object_id}>
      <span>{change.label || change.object_id}</span>
      <strong>{[
        change.dx_m ? "X " + signed(change.dx_m) + "m" : "",
        change.dy_m ? "Y " + signed(change.dy_m) + "m" : "",
        change.rotation_deg ? "회전 " + signed(change.rotation_deg) + "°" : "",
        change.after.furniture_design ? "가구 디자인" : "",
      ].filter(Boolean).join(" · ")}</strong>
      <small>{change.object_id}　{position(change.before)} → {position(change.after)}</small>
      {change.after.furniture_design &&
        <small>개별 설정　{design(change.before.furniture_design)} → {design(change.after.furniture_design)}</small>}
    </li>)}</ul>
    {proposal.report.issues.map((issue, index) => <p key={index}>
      <strong>{issue.severity === "error" ? "오류" : "확인"}</strong> · {issue.message}
    </p>)}
    {stale && <p>배치가 r{revision}로 변경되었습니다. 최신 버전에서 다시 제안해 주세요.</p>}
    {proposal.report.blocked && <p>오류를 해결한 후 다시 제안해 주세요.</p>}
    <div className="external-row">
      <button className="project-secondary" disabled={busy} onClick={() => decide("reject")}>거절</button>
      <button className="project-primary" disabled={busy || stale || proposal.report.blocked}
        onClick={() => decide("approve")}>승인하고 저장</button>
    </div>
  </article>;
}

export default function ExternalAccessDialog({ project, workspace, close, reload }: {
  project: ProjectSummary; workspace: string; close: () => void; reload: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [grants, setGrants] = useState<ExternalAccess[] | null>(null);
  const [selected, setSelected] = useState("");
  const [receipt, setReceipt] = useState<{ id: string; secret: string } | null>(null);
  const [name, setName] = useState("");
  const [adding, setAdding] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [pending, setPending] = useState<ExternalProposal[] | null>(null);
  const [generation, setGeneration] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const grant = grants?.find(g => g.id === selected) ?? grants?.[0];
  const token = receipt && receipt.id === grant?.id ? receipt.secret : "";

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    let active = true;
    api.externalAccess().then(rows => {
      if (!active) return;
      const current = rows.filter(g => g.venue_id === project.id && g.workspace_id === workspace);
      setGrants(current);
      setReceipt(prev => current.some(g => g.id === prev?.id) ? prev : null);
    }).catch(e => { if (active) setError(e.message); })
      .finally(() => { if (active) setRefreshing(false); });
    return () => { active = false; };
  }, [generation, project.id, workspace]);

  useEffect(() => {
    if (!grant) return;
    let active = true;
    setPending(null);
    api.externalProposals(grant.id).then(rows => { if (active) setPending(rows); })
      .catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [grant]);

  function refresh() {
    setError(""); setNotice(""); setPending(null); setRevoking(false);
    setRefreshing(true); setGeneration(g => g + 1); reload();
  }
  async function perform(action: () => Promise<void>) {
    if (busy || refreshing) return;
    setBusy(true); setError(""); setNotice("");
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : "요청을 처리하지 못했습니다."); }
    finally { setBusy(false); }
  }
  function issue(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    void perform(async () => {
      // Keep the one-time credential out of the connections list.
      const { token: secret, ...row } = await api.issueExternalAccess({ venue_id: project.id, name: name.trim() });
      setGrants([row, ...(grants ?? [])]); setSelected(row.id);
      setName(""); setAdding(false); setReceipt({ id: row.id, secret }); setPending(null);
    });
  }
  function revoke() {
    if (!grant || !grants) return;
    void perform(async () => {
      await api.revokeExternalAccess(grant.id);
      setGrants(grants.filter(g => g.id !== grant.id)); setSelected(""); setPending(null);
      setRevoking(false); setReceipt(null); setNotice(grant.name + " 연결을 해지했습니다.");
    });
  }
  function decide(proposal: ExternalProposal, action: "approve" | "reject") {
    if (!grant) return;
    void perform(async () => {
      const result = await api.decideExternalProposal(grant.id, proposal.id, action);
      setPending(rows => rows?.filter(p => p.id !== proposal.id) ?? null);
      setNotice(result.status === "approved" ? `${proposal.layout_name} r${result.revision}에 저장했습니다.` : "제안을 거절했습니다.");
      if (result.status === "approved") reload();
    });
  }
  return <dialog ref={dialog} className="external-dialog" aria-labelledby="external-title"
    onClose={close} onCancel={event => { if (busy) event.preventDefault(); }}>
    <div className="external-top">
      <div className="external-row">
        <div><p>{project.name}</p><h2 id="external-title">외부 AI 연결</h2></div>
        <button className="project-inline" aria-label="닫기" disabled={busy} onClick={() => dialog.current?.close()}>
          <X size={20} aria-hidden="true" />
        </button>
      </div>
      {error && <p role="alert">{error} <button className="project-inline" disabled={busy} onClick={refresh}>다시 불러오기</button></p>}
      {notice && <p role="status">{notice}</p>}
    </div>
    <div className="external-body">
      <p>연결한 도구는 7일 동안 이 프로젝트의 배치를 조회하고 가구 이동·회전이나 기본 가구의 디자인·색상·재질 변경을 제안할 수 있습니다. 직접 승인한 제안만 새 버전으로 저장합니다.</p>
      {!grants && !error && <p role="status">연결을 불러오는 중…</p>}
      {grants && (!grant || adding) && <form onSubmit={issue}>
        <label htmlFor="external-name">연결 이름</label>
        <div className="external-row">
          <input id="external-name" required maxLength={80} placeholder="예시 · 작업용 AI" autoComplete="off"
            disabled={busy} value={name} onChange={event => setName(event.target.value)} />
          {grant && <button type="button" className="project-inline" disabled={busy} onClick={() => setAdding(false)}>취소</button>}
          <button type="submit" className="project-primary" disabled={!name.trim() || busy}>토큰 발급</button>
        </div>
      </form>}
      {grant && grants && !adding && <>
        <div>
          <div className="external-row">
            <select aria-label="내 연결" value={grant.id} disabled={busy || refreshing || !!token || revoking}
              onChange={event => { setSelected(event.target.value); setPending(null); setError(""); setNotice(""); }}>
              {grants.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
            {!token && <button className="project-secondary" disabled={busy || refreshing || revoking} onClick={() => setAdding(true)}>새 연결</button>}
          </div>
          <div className="external-row">
            <time dateTime={grant.expires_at}>{dateTime.format(new Date(grant.expires_at))} 만료</time>
            {!revoking && <button className="project-inline" disabled={busy || refreshing} onClick={() => setRevoking(true)}>연결 해지</button>}
          </div>
          {revoking && <div className="external-row">
            <p>연결을 해지하면 토큰과 대기 중인 제안을 사용할 수 없습니다.</p>
            <button className="project-inline" disabled={busy} onClick={() => setRevoking(false)}>취소</button>
            <button className="project-secondary" disabled={busy} onClick={revoke}>해지 확인</button>
          </div>}
        </div>
        {token && <TokenReceipt token={token} dismiss={() => setReceipt(null)} />}
      </>}
      <Instructions workspace={workspace} />
      {grant && !adding && !revoking && <section aria-labelledby="external-pending">
        <div className="external-row">
          <h3 id="external-pending">승인 대기{pending && " · " + pending.length}</h3>
          <button className="project-inline" disabled={busy || (!pending && !error)} onClick={refresh}>
            <RefreshCw size={14} aria-hidden="true" />제안 새로고침
          </button>
        </div>
        {!pending && !error && <p role="status">제안을 불러오는 중…</p>}
        {pending?.length === 0 && <p>아직 검토할 제안이 없습니다.</p>}
        {pending?.map(p => <ChangeReview key={p.id} proposal={p} busy={busy}
          revision={project.layouts.find(layout => layout.id === p.layout_id)?.revision} decide={action => decide(p, action)} />)}
      </section>}
    </div>
  </dialog>;
}
