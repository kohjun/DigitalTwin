import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { ConfirmOperationsPlan } from "./ConfirmOperationsPlan";
import { api, ApiError, type OperationsStudy } from "@/lib/api";
import { fmtDuration, fmtNum } from "@/lib/format";

type Option = OperationsStudy["options"][number];

function statusLabel(option: Option, repeats: number) {
  switch (option.status) {
    case "unavailable": return "제외";
    case "queued": return "대기 중";
    case "running": return `실행 중 · ${option.completed}/${repeats}회`;
    case "failed": return "실행 실패";
    case "degraded": return "일부 회차 미완료";
    case "succeeded": return "완료";
    default: return "실행 예정";
  }
}

function ComparisonTable({ study, eventId }: { study: OperationsStudy; eventId: string }) {
  const baseline = study.options.find(option => option.key === "baseline" && option.status === "succeeded");
  return (
    <div className="op-study-table" role="region" aria-label="운영안별 시뮬레이션 지표" tabIndex={0}>
      <table>
        <caption className="et-sr">동일한 회차 조건에서 측정한 운영안별 평균값</caption>
        <thead><tr>
          <th scope="col">운영안</th>
          <th scope="col">평균 대기</th>
          <th scope="col">최대 대기 인원</th>
          <th scope="col">최고 밀도</th>
        </tr></thead>
        <tbody>
          {study.options.map(option => <tr key={option.key}>
            <th scope="row">
              {baseline?.batch_id && option.key !== "baseline" && option.status === "succeeded" && option.batch_id
                ? <Link aria-label={option.title + " 상세 비교"}
                    href={`/events/${eventId}/compare?a=${baseline.batch_id}&b=${option.batch_id}`}>
                    {option.title}
                  </Link>
                : <strong>{option.title}</strong>}
              <small>
                {option.key === study.recommended_key ? "추천 · " : ""}
                {statusLabel(option, study.repeats)}
              </small>
            </th>
            <td>{option.wait_s == null ? "—" : fmtDuration(option.wait_s)}</td>
            <td>{option.queue_peak == null ? "—" : fmtNum(option.queue_peak, 1) + "명"}</td>
            <td>{option.density == null ? "—" : fmtNum(option.density, 2) + "명/㎡"}</td>
          </tr>)}
        </tbody>
      </table>
    </div>
  );
}

function OptionDetails({ options }: { options: Option[] }) {
  return <dl className="op-study-options">
    {options.map(option => <div key={option.key}>
      <dt>{option.title}{option.status === "unavailable" && " · 제외"}</dt>
      <dd>{option.detail}</dd>
    </div>)}
  </dl>;
}

const connectionError = (error: unknown) => error instanceof ApiError
  ? error.message : "서버 연결을 확인하고 다시 시도하세요.";

export function OperationsStudyPanel({ batchId, eventId }: { batchId: string; eventId: string }) {
  const [study, setStudy] = useState<OperationsStudy | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      const next = await api.getOperationsStudy(batchId, signal);
      if (!signal?.aborted) setStudy(next);
    } catch (cause) {
      if (!signal?.aborted) setError(connectionError(cause));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [batchId]);

  useEffect(() => {
    if (window.location.hash !== "#operations-study") return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => void load(controller.signal), 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [load]);

  function openStudy() {
    window.history.replaceState(window.history.state, "", "#operations-study");
    void load();
  }

  async function start() {
    if (!study || loading) return;
    setLoading(true);
    setError("");
    try {
      setStudy(await api.runOperationsStudy(batchId, study.fingerprint));
    } catch (cause) {
      setError(connectionError(cause));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (study?.status !== "running" || error || loading) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const next = await api.getOperationsStudy(batchId, controller.signal);
        if (!controller.signal.aborted) setStudy(next);
      } catch (cause) {
        if (!controller.signal.aborted) setError(connectionError(cause));
      }
    }, 2000);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [batchId, study, error, loading]);

  return <div className="op-study" id="operations-study">
    {!study && !error && <div className="op-study-start">
      <p>접수 인력·입장 시간·가구 배치를 비교하세요.</p>
      <Button variant="primary" disabled={loading} onClick={openStudy}>
        {loading ? "불러오는 중…" : "비교할 운영안 보기"}
      </Button>
    </div>}
    {study && <>
      <div role="status" className="op-study-outcome">
        <strong>{study.status === "preview" && study.additional_runs > 0
          ? study.options.filter(o => o.status !== "unavailable").map(o => o.title).join(" · ")
          : study.status === "running" ? "운영안 비교 중" : study.headline}</strong>
        {study.status !== "complete" && !!study.reasons?.length && <ul>
          {study.reasons.map((reason, index) => <li key={index}>{reason}</li>)}
        </ul>}
      </div>
      {study.status !== "preview" && <>
        <ComparisonTable study={study} eventId={eventId} />
        {study.status === "complete" && <ConfirmOperationsPlan key={study.fingerprint} eventId={eventId} study={study} />}
        {study.status === "complete" && !!study.reasons?.length && <details className="op-study-more op-study-reasons">
          <summary>판단 근거 · 공통 {study.paired_seeds}회</summary>
          <ul>{study.reasons.map((reason, index) => <li key={index}>{reason}</li>)}</ul>
        </details>}
      </>}
      {!error && (study.status === "preview" || study.status === "failed") && study.additional_runs > 0 &&
        <div className="op-study-start">
          <p>운영안마다 같은 조건으로 {study.repeats}회 실행합니다.</p>
          <Button variant="primary" disabled={loading} onClick={start}>
            {loading ? "요청 중…" : study.status === "failed"
              ? `실패한 안 다시 실행 · ${study.additional_runs}회`
              : `운영안 비교 실행 · 추가 ${study.additional_runs}회`}
          </Button>
        </div>}
      <details className="op-study-more">
        <summary>비교 조건과 제외 사유</summary>
        <OptionDetails options={study.options} />
      </details>
    </>}
    {error && <div className="op-study-retry">
      <p role="alert">{error}</p>
      <Button disabled={loading} onClick={() => load()}>비교 상태 다시 확인</Button>
    </div>}
  </div>;
}
