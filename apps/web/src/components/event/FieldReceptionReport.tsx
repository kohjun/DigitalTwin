"use client";

import { useEffect, useState } from "react";
import { Button, LinkButton } from "@/components/ui/Button";
import { useConfirm } from "@/components/feedback/Confirm";
import { api, ApiError } from "@/lib/api";
import type { CaptureMode, PredictionOut, ReceptionReport } from "@/lib/api";
import { absoluteErrorChange, clockFromSeconds, secondsText } from "@/lib/receptionTime";

const metrics = [
  ["arrival", "줄 도착 시각"],
  ["wait", "대기시간"],
  ["service", "접수 시간"],
] as const;

function difference(value?: number | null) {
  if (value == null) return "—";
  const magnitude = Math.round(Math.abs(value) * 10) / 10;
  const sign = magnitude === 0 ? "" : value > 0 ? "+" : "−";
  return sign + secondsText(magnitude, 1);
}

export default function FieldReceptionReport({ prediction, mode, readOnly, record }: {
  prediction: PredictionOut; mode: CaptureMode; readOnly: boolean; record: () => void;
}) {
  const confirm = useConfirm();
  const [report, setReport] = useState<ReceptionReport | null>(null);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      try {
        const result = await api.receptionReport(prediction.id, mode);
        if (!alive) return;
        setReport(result); setError("");
        const state = result.reception_rerun?.status;
        if (state === "running" || state === "queued") timer = setTimeout(refresh, 2000);
      } catch (e) {
        if (alive) setError(e instanceof ApiError ? e.message : "비교 결과를 불러오지 못했습니다.");
      }
    }
    void refresh();
    return () => { alive = false; clearTimeout(timer); };
  }, [prediction.id, mode, revision]);
  async function rerun() {
    if (!report?.can_rerun || readOnly || submitting) return;
    await confirm({
      title: mode === "practice" ? "연습 기록으로 보정 실행할까요?" : "현장 기록으로 보정 실행할까요?",
      tone: "primary", confirmLabel: "보정 실행",
      body: "기록한 접수 시간을 반영해 같은 조건으로 " + report.run_count + "회 다시 실행합니다. 기존 예측은 보존됩니다.",
      action: async () => {
        setSubmitting(true);
        try { await api.rerunReception(prediction.id, mode); }
        finally { setSubmitting(false); setRevision((n) => n + 1); }
      },
    });
  }
  const run = report?.reception_rerun;
  const running = run?.status === "running" || run?.status === "queued";
  const unconfigured = report?.stations.filter((station) => station.service.predicted == null) ?? [];
  const hasCounter = report?.stations.some((station) => station.service.predicted != null);
  return <section className="frc-panel" aria-labelledby="frc-report-title">
    <div className="frc-line"><div><h2 id="frc-report-title">접수대별 결과</h2>
      <p className="frc-caption">{prediction.batch.layout_name}{report && (report.blind ? " · 사전 고정" : " · 사후 고정")}</p></div>
      <Button onClick={() => setRevision((n) => n + 1)}>새로고침</Button></div>
    {error && <p className="frc-error" role="alert">{error}</p>}
    {!report && !error && <p role="status">비교 결과를 불러오는 중…</p>}
    {report && <>
      {report.stations.some((s) => s.arrival.samples > 0)
        ? <p className="frc-caption">평균값 기준 · +는 예측보다 늦거나 오래 걸린 시간입니다.</p>
        : hasCounter && <div className="frc-empty"><p>비교할 {mode === "practice" ? "연습" : "현장"} 기록이 없습니다.</p>
          {!readOnly && <Button variant="primary" onClick={record}>{mode === "practice" ? "연습 접수 시작" : "현장 접수 시작"}</Button>}</div>}
      {report.excluded_samples > 0 && <p className="frc-caption">배치 버전·접수대가 다른 기록 {report.excluded_samples}건 제외</p>}
      {(unconfigured.length > 0 || !report.stations.length) && <div className="frc-setup">
        <h3>{report.stations.length ? "개별 창구 설정 필요" : "배치에 접수대가 없습니다"}</h3>
        {unconfigured.length > 0 && <p>{unconfigured.map((s) => s.label).join(", ")} · 개인별 접수 시간 예측 없음</p>}
        <p className="frc-caption">{!report.stations.length && "배치에 접수대를 추가하세요. "}개별 창구와 처리 시간을 저장한 뒤 다시 실행해 새 예측을 고정하세요.</p>
        <p className="frc-caption">기존 기록은 {prediction.batch.layout_name} v{prediction.batch.layout_revision}에 남습니다.</p>
        {!readOnly && <LinkButton href={`/layouts/${prediction.batch.layout_id}?view=top&panel=event`}>접수 창구 설정 열기</LinkButton>}
      </div>}
      {report.stations.map((station) => {
        const changes = ([["arrival", "도착"], ["wait", "대기"], ["service", "접수"]] as const).flatMap(([key, label]) => {
          const change = absoluteErrorChange(station[key].error, station[key].adjusted_error);
          return change ? [label + " " + change] : [];
        });
        return <section key={station.station_id} className="frc-station">
        <h3>{station.label}</h3>
        {changes.length > 0 && <div className="frc-changes"><strong>보정 후 절대오차</strong>
          <p>{changes.join(" · ")}</p>
          {changes.some((item) => item.endsWith("유사")) && <small>유사 = 1초 미만 차이</small>}
        </div>}
        <div className="frc-metrics">{metrics.map(([key, label]) => {
          const m = station[key];
          const format = (v: number | null | undefined) => v == null ? "—" : key === "arrival" ? clockFromSeconds(v) : secondsText(v);
          return <div className="frc-metric" key={key}><h4>{label} <small>{m.samples}건</small></h4>
            <dl><div><dt>{mode === "practice" ? "연습 기록" : "실측"}</dt><dd>{format(m.observed)}</dd></div>
              <div><dt>{key === "service" ? "예측 입력" : "고정 예측"}</dt><dd>{format(m.predicted)}</dd></div>
              <div><dt>원래 오차</dt><dd>{difference(m.error)}</dd></div>
              {run && <><div><dt>보정 후</dt><dd>{format(m.adjusted)}</dd></div>
                <div><dt>보정 오차</dt><dd>{difference(m.adjusted_error)}</dd></div></>}
            </dl>
          </div>;
        })}</div>
        {station.arrival.predicted == null && station.service.predicted != null && <p className="frc-caption">이 실행에 접수 줄 도착 예측값이 없습니다.</p>}
        {station.arrival.samples > 0 && station.arrival.observed == null && <p className="frc-caption">여러 날짜에 걸쳐 기록해 평균 도착 시각을 생략했습니다.</p>}
        {station.service.samples > 0 && station.service.samples < 20 && <p className="frc-caption">완료 {station.service.samples}건으로 계산한 초기 추정입니다.</p>}
      </section>;
      })}
      {hasCounter && <div className="frc-correction"><h3>접수 시간 보정</h3>
        <p className="frc-caption">완료 기록으로 접수 시간을 맞춥니다. 정확도는 다음 행사에서 확인하세요.</p>
        {report.stale && <p role="status">완료 표본이 바뀌었습니다. 다시 실행하면 새 표본으로 오차를 계산합니다.</p>}
        {report.reason && <p className="frc-caption">{report.reason}</p>}
        {run && !report.stale && <p role="status">{running ? "보정 실행 중…" : run.status === "succeeded" ? "보정 실행 완료" : "보정 실행 상태 · " + run.status}</p>}
        {!readOnly && <Button variant="primary" disabled={!report.can_rerun || submitting || running} onClick={() => void rerun()}>
          {mode === "practice" ? "연습 기록으로 보정" : "현장 기록으로 보정"}</Button>}
      </div>}
    </>}
  </section>;
}
