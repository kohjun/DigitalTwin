import { useEffect, useState } from "react";
import { api, ApiError, type Alternative, type BatchOut } from "@/lib/api";
import { Button, ButtonLink } from "@/components/ui/Button";
import { Card } from "@/components/ui/Surface";
import { OperationsStudyPanel } from "./OperationsStudyPanel";

const message = (e: unknown) => e instanceof ApiError ? e.message : "연결을 확인하고 다시 시도하세요.";

type PanelProps = { batch: BatchOut; eventId: string };

export function AlternativePanel({ batch, eventId }: PanelProps) {
  return (
    <Card title="운영안 선택" meta={`기준안 · ${batch.completed_runs}회`}>
      <OperationsStudyPanel batchId={batch.id} eventId={eventId} />
      <details className="op-study-more op-manual">
        <summary>개별 대안과 기존 실행</summary>
        <ManualAlternatives batch={batch} eventId={eventId} />
      </details>
    </Card>
  );
}

function ManualAlternatives({ batch, eventId }: PanelProps) {
  const [options, setOptions] = useState<Alternative[] | null>(null);
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [candidate, setCandidate] = useState<BatchOut | null>(null);
  const current = options?.[index];
  const running = candidate?.status === "queued" || candidate?.status === "running";
  const compare = `/events/${eventId}/compare?a=${batch.id}`;

  useEffect(() => {
    if (!candidate || !running || error) return;
    let active = true;
    const timer = window.setTimeout(() => {
      api.getBatch(candidate.id).then(next => {
        if (active) setCandidate(next);
      }).catch(e => { if (active) setError(message(e)); });
    }, 2000);
    return () => { active = false; window.clearTimeout(timer); };
  }, [candidate, running, error]);

  async function perform(action: "load" | "run" | "copy") {
    if (busy || running) return;
    setBusy(true);
    setError("");
    try {
      if (action === "load") {
        setOptions(await api.alternatives(batch.id));
        setIndex(0);
        setCandidate(null);
      } else if (action === "copy") {
        const context = await api.getLayout(batch.layout_id);
        if (context.layout.revision !== batch.layout_revision) {
          setError("배치가 변경됐습니다. 편집기에서 최신 배치를 다시 실행하세요.");
          return;
        }
        const copy = await api.createLayout(eventId, batch.layout_name.slice(0, 80) + " · 가구 대안", batch.layout_id);
        window.location.assign(`/layouts/${copy.id}?baseline=${batch.id}`);
      } else if (current) {
        const r = current.request;
        const result = await api.createBatch(r.layout_id, r.scenario ?? null, r.run_count, r.event_plan, r.preview_hash ?? undefined);
        setCandidate(result);
      }
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  return (
      <div className="op-panel">
        <div className="op-buttons">
          <Button variant={options ? "secondary" : "primary"} disabled={busy || running} onClick={() => perform("load")}>
            {options ? "대안 새로고침" : "인력·인원 대안 보기"}
          </Button>
          <Button disabled={busy || running} onClick={() => perform("copy")}>가구 배치 복사·편집</Button>
          <ButtonLink href={compare}>기존 실행과 비교</ButtonLink>
        </div>
        {options && current && (
          <div className="op-choice">
            <div>
              <label className="et-label" htmlFor="operation-choice">시험할 조건</label>
              <select className="et-select" id="operation-choice" value={index} disabled={busy || running}
                onChange={e => { setIndex(Number(e.target.value)); setCandidate(null); setError(""); }}>
                {options.map((option, i) => <option key={i} value={i}>{option.title}</option>)}
              </select>
              <p><strong>참가자 {current.participants}명 · 인력 {current.staff_count}명</strong></p>
              <p>{current.detail}</p>
              {current.request.run_count < 3 && <p>3회 미만은 차이만 확인할 수 있습니다.</p>}
            </div>
            <div className="op-buttons" aria-live="polite">
              {candidate?.status === "succeeded" ? <>
                {current.request.run_count <= batch.run_count &&
                  <ButtonLink variant="primary" href={`${compare}&b=${candidate.id}`}>기준안과 비교</ButtonLink>}
                <ButtonLink href={`/simulation-batches/${candidate.id}`}>새 결과 보기</ButtonLink>
              </> : running && candidate ? <>
                <span>실행 중 {candidate.completed_runs}/{candidate.run_count}</span>
                <ButtonLink href={`/simulation-batches/${candidate.id}`}>진행 상황</ButtonLink>
              </> : <>
                {candidate && <span>실행 실패 · 조건을 다시 확인하세요.</span>}
                <Button variant="primary" disabled={busy} onClick={() => perform("run")}>{current.request.run_count}회 실행</Button>
              </>}
            </div>
          </div>
        )}
        {options && !options.length && <p>현재 조건에서 실행 가능한 대안이 없습니다.</p>}
        {error && <p role="alert">{error} {running && <Button onClick={() => setError("")}>다시 확인</Button>}</p>}
      </div>
  );
}
