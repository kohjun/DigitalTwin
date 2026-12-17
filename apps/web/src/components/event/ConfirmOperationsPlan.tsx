import Link from "next/link";
import { useCallback, useContext, useEffect, useRef, useState, type FormEvent } from "react";
import { ReadOnlyWorkspace } from "@/components/workspace/WorkspaceGate";
import { Button } from "@/components/ui/Button";
import { api, ApiError, type ConfirmedOperationsPlan, type OperationsStudy } from "@/lib/api";
import { announceConfirmedPlan, watchOperationsPlan } from "@/lib/operationsPlanUpdates";
import "./operations-plan.css";

export function ConfirmOperationsPlan({ eventId, study }: { eventId: string; study: OperationsStudy }) {
  const viewer = useContext(ReadOnlyWorkspace);
  const [current, setCurrent] = useState<ConfirmedOperationsPlan | null>();
  const [editing, setEditing] = useState(false);
  const [selection, setSelection] = useState("");
  const [memo, setMemo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [savedVersion, setSavedVersion] = useState(0);
  const [expectedVersion, setExpectedVersion] = useState(0);
  const request = useRef<AbortController | null>(null);
  const choices = study.options.filter(o => o.status === "succeeded" && o.completed >= study.repeats);
  const sheetPath = `/events/${eventId}/operations-plan`;

  const reload = useCallback(async (reviewConflict = false) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setError("");
    try {
      const saved = await api.getOperationsPlan(eventId, undefined, signal);
      if (!signal.aborted) {
        setCurrent(saved);
        if (!saved && !viewer) setEditing(true);
        if (reviewConflict) setExpectedVersion(saved?.version ?? 0);
        setConflict(false);
      }
    } catch (e) {
      if (!signal.aborted) setError(e instanceof ApiError ? e.message : "운영표를 불러오지 못했습니다.");
    }
  }, [eventId, viewer]);
  useEffect(() => {
    if (editing) return () => request.current?.abort();
    const refresh = () => { void reload(); };
    const timer = window.setTimeout(refresh, 0);
    const detach = watchOperationsPlan(eventId, refresh);
    return () => { window.clearTimeout(timer); detach(); request.current?.abort(); };
  }, [reload, editing, eventId]);

  function openEditor() {
    request.current?.abort();
    setExpectedVersion(current?.version ?? 0);
    const same = current?.baseline_id === study.baseline_id;
    setSelection(same ? current.option_key : "");
    setMemo(same ? current.memo : "");
    setSavedVersion(0);
    setEditing(true);
  }

  async function confirm(e: FormEvent) {
    e.preventDefault();
    const choice = choices.find(o => o.key === selection);
    if (viewer || busy || !choice || conflict || current === undefined) return;
    setBusy(true);
    setError("");
    try {
      const plan = await api.confirmOperationsPlan(eventId, {
        baseline_id: study.baseline_id, option_key: choice.key, fingerprint: study.fingerprint,
        expected_version: expectedVersion, memo: memo.trim(),
      });
      setCurrent(plan);
      setEditing(false);
      setSavedVersion(plan.version);
      announceConfirmedPlan(eventId);
    } catch (cause) {
      setConflict(cause instanceof ApiError && cause.status === 409);
      setError(cause instanceof ApiError ? cause.message : "연결을 확인하고 다시 확정하세요.");
    } finally {
      setBusy(false);
    }
  }

  return <section className="op-choice-confirm" aria-label="행사 운영안 확정">
    {current && <div className="op-saved-summary" role={current.version === savedVersion ? "status" : undefined}>
      <span>확정 운영안 <strong>{current.option_title}</strong> · {current.version}판</span>
      <Link href={`${sheetPath}?version=${current.version}`}>운영표 보기</Link>
    </div>}
    {current === undefined && !error && <p role="status">확정 기록을 확인하는 중…</p>}
    {editing ? <form onSubmit={confirm} className="op-confirm-form">
      <label>사용할 운영안
        <select required value={selection} disabled={busy} onChange={e => setSelection(e.target.value)}>
          <option value="">운영안 선택</option>
          {choices.map(o => <option key={o.key} value={o.key}>{o.title}</option>)}
        </select>
      </label>
      <label>인계 메모 <small>선택</small>
        <textarea maxLength={500} rows={2} value={memo} disabled={busy} onChange={e => setMemo(e.target.value)} />
      </label>
      <div className="op-confirm-actions">
        <Button type="submit" variant="primary" disabled={!selection || conflict || busy} loading={busy}>
          {busy ? "저장 중" : current ? "새 운영표 확정" : "운영안 확정"}
        </Button>
        {current && <Button disabled={busy} onClick={() => {
          setEditing(false);
          setError("");
        }}>취소</Button>}
      </div>
    </form> : !viewer && current !== undefined && choices.length > 0 &&
      <Button variant={current ? "secondary" : "primary"} onClick={openEditor}>{current ? "확정안 변경" : "운영안 확정"}</Button>}
    {error && <div className="op-confirm-error">
      <p role="alert">{error}</p>
      {(conflict || !editing) && <Button onClick={() => void reload(conflict)}>최신 운영표 다시 확인</Button>}
    </div>}
  </section>;
}
