"use client";

import "./simulation-report.css";
import EventWorkflow from "./EventWorkflow";
import { ArrowLeft, Box, CircleAlert, Columns2, History, Ruler, Users } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { AlternativePanel } from "./AlternativePanel";
import { SlotMap } from "@/components/event/SlotMap";
import type { SlotMaps } from "@/components/event/SlotMap";
import { HelpTip, Term } from "@/components/feedback/Tooltip";
import { ButtonLink, LinkButton } from "@/components/ui/Button";
import { Badge, DensityBadge, FlagBadge, Metric, Progress, RangeBar, RunStatus, densityLevel, runStateOf } from "@/components/ui/Data";
import type { Band } from "@/components/ui/Data";
import { Banner, Disclaimer, EmptyState, PageSkeleton } from "@/components/ui/Notice";
import { Card, Collapsible, KeyValue } from "@/components/ui/Surface";
import { SegmentedToggle } from "@/components/ui/Toggle";
import { ApiError, api } from "@/lib/api";
import type { BatchOut } from "@/lib/api";
import { FINISHED_RUN_STATUSES, clockAfter, fmtAuto, fmtDateTime, fmtDuration, fmtDurationShort, fmtNum, fmtPercent, runsText } from "@/lib/format";

type ObjectRow = {
  label: string;
  kind?: string | null;
  wait_mean_s?: Band;
  wait_p90_s?: Band;
  queue_peak?: Band;
  utilization?: Band;
  served?: Band;
  balks?: Band;
  reneged?: Band;
  reneged_wait_mean_s?: Band;
  joined?: Band;
  exposed?: Band;
  stopped?: Band;
  interested?: Band;
  visible_cells?: Band;
};
type ZoneRow = { label: string; area_m2: number; from_space: boolean; peak_count: Band; peak_density_pm2: Band; peak_time_s: Band; mean_count: Band; crowded_s: Band };
type SessionRow = {
  title: string;
  object_id: string;
  start: string;
  end: string;
  capacity: number | null;
  invited?: Band;
  at_start?: Band;
  peak_present?: Band;
  overflow?: Band;
  turned_away?: Band;
  after_food?: Band;
};
type BreakRow = { label: string; start: string; end: string; sent?: Band; food_peak?: Band };
type ProfileRow = { label: string; entered?: Band; stay_mean_min?: Band; visits_mean?: Band; session_share?: Band };
type Aggregate = {
  slot_maps?: SlotMaps | null;
  profiles?: Record<string, ProfileRow>;
  timeline?: { sessions: SessionRow[]; breaks: BreakRow[] };
  zones?: Record<string, ZoneRow>;
  series?: { origin: string } | null;
  run_count_effective: number;
  global: Record<string, Band>;
  objects: Record<string, ObjectRow>;
  bottlenecks: { bbox: number[]; occurrence_rate: number; delay_person_s: Band }[];
  needs_more_runs: boolean;
};
type Trust = {
  joinus?: string;
  paired_rehearsal?: { fingerprint: string; spec?: { event_minutes?: number } };
  venue_fidelity: string;
  max_measurement_residual_m: number | null;
  input_sources: Record<string, number>;
  assumptions: string[];
  behavior_model_validated: boolean;
  behavior_model?: { version: string; calibrated_from: string | null; synthetic: boolean } | null;
  run_count: number;
};

const POLL_MS = 2000;
const SOURCE_LABEL: Record<string, string> = { measured: "실측", observed: "과거 실측", drawing: "도면", estimated: "추정", default: "기본값" };

type MetricDef = { key: string; label: string; unit?: string; help: string; format: (v: number) => string; range?: (v: number) => string; density?: boolean };

const BEHAVIORS = [
  ["group_conversations", "일행 대화", "회"],
  ["conversation_participants", "대화 참여", "명"],
  ["group_reunions", "일행 재합류", "회"],
  ["group_spread_m", "일행 평균 거리", "m"],
  ["crowd_changes", "혼잡을 피해 이동", "회"],
  ["guided_changes", "안내로 경로 변경", "회"],
  ["reneged_total", "대기 중 이탈", "건"],
] as const;

const METRICS: MetricDef[] = [
  { key: "wait_mean_s", label: "평균 대기", help: "대기열에 들어선 뒤 서비스를 받기까지 걸린 시간의 평균입니다. 대기열 시설만 셉니다.", format: fmtDuration, range: fmtDurationShort },
  { key: "queue_peak_max", label: "최대 대기 인원", unit: "명", help: "가장 긴 줄의 인원입니다.", format: fmtAuto },
  { key: "entry_complete_95_s", label: "95% 입장 (개장 후)", help: "참가자의 95%가 행사장에 들어오기까지 개장 후 걸린 시간입니다.", format: fmtDuration, range: fmtDurationShort },
  { key: "entry_complete_s", label: "입장 완료 (개장 후)", help: "마지막 참가자가 들어오기까지 개장 후 걸린 시간입니다.", format: fmtDuration, range: fmtDurationShort },
  { key: "exit_complete_s", label: "퇴장 완료 (종료 후)", help: "행사 종료 후 마지막 참가자가 나가기까지 걸린 시간입니다.", format: fmtDuration, range: fmtDurationShort },
  { key: "peak_density_pm2", label: "최대 밀도", unit: "명/㎡", help: "0.5m 격자, 30초 평균으로 계산한 가장 붐빈 곳의 밀도입니다.", format: (v) => fmtNum(v, 2), density: true },
  { key: "bottleneck_count", label: "병목 구간", unit: "곳", help: "대기열 밖에서 밀도 2명/㎡ 이상, 속도 절반 이하가 30초 넘게 이어진 구간 수입니다.", format: fmtAuto },
  { key: "balks_total", label: "줄 서기 전 보류", unit: "건", help: "줄이 가득 차거나 예상 대기가 길어 줄을 서지 않은 경우입니다. 같은 사람과 시설은 한 번만 셉니다.", format: fmtAuto },
  { key: "completion_ratio", label: "퇴장 완료율", help: "전체 참가자 중 퇴장까지 마친 비율입니다.", format: fmtPercent },
];

function rowScale(band: Band): [number, number] {
  const top = Math.max(band.p90, band.mean) * 1.15 || 1;
  return [0, top];
}

export default function BatchResult({ batchId }: { batchId: string }) {
  const [batch, setBatch] = useState<BatchOut | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [waitView, setWaitView] = useState<"mean" | "p90">("mean");
  const [attempt, retry] = useState(0);

  useEffect(() => {
    let active = true;
    let timer = 0;
    setError(null);
    setBatch(null);
    const load = () =>
      api
        .getBatch(batchId)
        .then((next) => {
          if (!active) return;
          setBatch(next);
          if (next.status === "queued" || next.status === "running") timer = window.setTimeout(load, POLL_MS);
        })
        .catch((caught: unknown) => active && setError(caught instanceof ApiError ? caught.message : "결과를 불러오지 못했습니다."));
    void load();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [batchId, attempt]);

  const aggregate = (batch?.aggregate ?? null) as Aggregate | null;
  const waitKey = waitView === "mean" ? "wait_mean_s" : "wait_p90_s";
  const facilities = useMemo(() => {
    const rows = Object.entries(aggregate?.objects ?? {});
    return rows.sort(([, a], [, b]) => (b[waitKey]?.mean ?? -1) - (a[waitKey]?.mean ?? -1));
  }, [aggregate, waitKey]);
  const zones = useMemo(() => Object.entries(aggregate?.zones ?? {}).sort(([, a], [, b]) => b.peak_density_pm2.mean - a.peak_density_pm2.mean), [aggregate]);

  if (error) return <main className="sim-report"><EmptyState tone="error" icon={<CircleAlert className="et-ico" />} title="결과를 열지 못했습니다" text={error}
    action={<button type="button" className="et-btn et-btn--secondary" onClick={() => retry(n => n + 1)}>다시 불러오기</button>} /></main>;
  if (!batch || batch.id !== batchId) return <PageSkeleton />;

  const trust = batch.trust as Trust | null;
  const rehearsal = trust?.paired_rehearsal;
  const fullEvent = !!rehearsal?.spec?.event_minutes;
  const mixedEvent = fullEvent && batch.runs.some(run =>
    (run.metrics?.event as Record<string, number> | undefined)?.solo_walkers != null);
  const activityColumns = [
    ["seated", "착석", "명"], ["standing", "입석", "명"], ["circulated", "이동", "명"],
    ...(mixedEvent ? [["solo_walkers", "혼자 걷기", "명"]] : []),
    ["conversations", "전체 대화", "회"],
    ...(mixedEvent ? [["seated_conversations", "착석 대화", "회"], ["group_conversations", "3인 이상 대화", "회"]] : []),
    ["exited", "퇴장", "명"],
  ];
  const source = new URLSearchParams(window.location.search).get("editorView");
  const view = source && ["top", "perspective", "render"].includes(source) ? source : null;
  const originId = batch.trust?.operations_variant;
  const parentStudy = typeof originId === "string" && originId
    ? `/simulation-batches/${encodeURIComponent(originId)}${view ? "?editorView=" + view : ""}#operations-study`
    : null;
  const studio=!view && process.env.NODE_ENV==="development" && trust?.joinus==="studio"
    ? "/cases/joinus/studio?from=spaces&project="+batch.layout_id : null;
  const editor=studio??`/layouts/${batch.layout_id}${view ? "?view=" + view : ""}`;
  const operations = rehearsal ? `/rehearsals/${batch.layout_id}?fingerprint=${encodeURIComponent(rehearsal.fingerprint)}`
    : studio ? studio + "&view=event" : editor + (view ? "&" : "?") + "panel=event";
  const done = batch.runs.filter((r) => FINISHED_RUN_STATUSES.has(r.status)).length;
  const failed = batch.runs.filter((r) => r.status === "failed").length;
  const degraded = batch.runs.filter((r) => r.status === "degraded").length;
  const global = aggregate?.global ?? {};
  const singleRun = aggregate?.run_count_effective === 1;
  const mostLeft = facilities.filter(([, row]) => (row.reneged?.mean ?? 0) > 0)
    .sort(([, a], [, b]) => (b.reneged?.mean ?? 0) - (a.reneged?.mean ?? 0))[0]?.[1];
  const running = batch.status === "queued" || batch.status === "running";
  const origin = aggregate?.series?.origin;
  const model = trust?.behavior_model;
  const worst = facilities.find(([, row]) => (row[waitKey]?.mean ?? 0) > 0)?.[0];
  const headline = ["entry_complete_95_s", "wait_mean_s", "queue_peak_max", "completion_ratio"]
    .flatMap(key => METRICS.filter(m => m.key === key && global[key]));

  return (
    <div className="rs-shell sim-report">
      <header className="et-topbar">
        <Link href={operations} className="et-btn et-btn--icon" aria-label={rehearsal ? "리허설 비교로" : "행사 운영으로"}>
          <ArrowLeft className="et-ico" aria-hidden="true" />
        </Link>
        <div className="ed-title">
          <span className="et-topbar__sub">
            {fullEvent ? "전체 행사 리허설" : rehearsal ? "가상 접수 리허설" : batch.scenario_name ?? "기본 운영"} · {runsText(batch)} 반복
          </span>
          <h1 className="et-topbar__title">
            {studio?"조인어스 결과":`시뮬레이션 결과 · ${batch.layout_name}`}
          </h1>
        </div>
        {!studio && !rehearsal && <EventWorkflow editor={editor} operations={operations} active="report" />}
        <span className="ed-spacer" />
        {batch.representative_run_id && (
          <ButtonLink size="sm" href={`/simulations/${batch.representative_run_id}`} icon={<Box className="et-ico" />}>
            3D 재생
          </ButtonLink>
        )}
        {studio && <ButtonLink size="sm" href={editor} icon={<Ruler className="et-ico" />}>
          배치 편집
        </ButtonLink>}
      </header>
      <Disclaimer />

      <div className="rs-body">
        <main className="rs-main">
          <div className="rs-head">
            <div className="et-row">
              <RunStatus status={runStateOf(batch.status)} done={done} total={batch.run_count} />
              <span className="et-muted et-caption">
                {fmtDateTime(batch.created_at)}
              </span>
            </div>
            <div className="et-row">
              {trust && <Badge tone="info">공간 등급 {trust.venue_fidelity === "standard" ? "Standard" : "Basic"}</Badge>}
              {model?.synthetic && <FlagBadge kind="synthetic">합성 데이터로 보정</FlagBadge>}
              {aggregate && aggregate.run_count_effective !== done && <span className="et-caption">집계 {aggregate.run_count_effective}회</span>}
            </div>
          </div>

          {rehearsal && <p className="entry-clock">
            이 화면의 평균 대기는 접수 줄에 선 뒤부터 계산합니다. 입장 전 대기를 더한 총 대기는{" "}
            <LinkButton href={operations}>리허설 비교</LinkButton>에서 확인하세요.
          </p>}
          {headline.length > 0 && (
            <dl className="report-numbers" aria-label="주요 지표 평균">
              {headline.map(m => <div key={m.key}>
                <dt>{m.key === "entry_complete_95_s" ? "개장 → 95% 입장" : m.label}</dt>
                <dd>{m.format(global[m.key].mean)}{m.unit}</dd>
              </div>)}
            </dl>
          )}
          {headline.some(m=>m.key==="entry_complete_95_s") && <p className="entry-clock">
            95% 입장 시간은 분산 도착을 포함합니다.
          </p>}
          {!trust?.behavior_model_validated && (
            <p className="report-caution">행동 모델은 현장 검증 전입니다.{" "}
              {trust && aggregate && <LinkButton href="#trust-model">모델 정보</LinkButton>}
            </p>
          )}
          {running && (
            <Banner tone="info" title="실행 중입니다">
              <Progress done={done - failed} failed={failed} total={batch.run_count} />
            </Banner>
          )}
          {batch.status === "failed" && (
            <Banner tone="danger" title="실행에 실패했습니다">
              {batch.runs.find((r) => r.error)?.error ?? ""}
            </Banner>
          )}
          {aggregate?.needs_more_runs && <p className="report-caution">회차별 편차가 큽니다. 추가 실행으로 확인하세요.</p>}
          {failed > 0 && aggregate && <Banner tone="danger">실패한 {failed}회는 집계에서 제외했습니다.</Banner>}
          {degraded > 0 && <Banner tone="warning">{degraded}개 회차에서 끼임이 많거나 완주하지 못한 참가자가 있었습니다.</Banner>}
          {parentStudy && <div><ButtonLink href={parentStudy}>원본 운영 대안 비교 보기</ButtonLink></div>}

          {aggregate && (
            <>
              {zones.length>0 && <p className="report-takeaway">
                <strong>최고 밀도</strong> {zones[0][1].label} · {fmtNum(zones[0][1].peak_density_pm2.mean,2)}명/㎡
                <span>병목 {aggregate.bottlenecks.length}곳</span>
              </p>}
              {!rehearsal && !parentStudy && batch.status === "succeeded" && batch.event_id && <AlternativePanel key={batch.id} batch={batch} eventId={batch.event_id} />}
              {!rehearsal && batch.event_id && batch.status === "succeeded" && !batch.trust?.reception_calibration && batch.scenario_name !== "실측 입력 재실행" && (
                <LinkButton href={`/events/${batch.event_id}/validation?batch=${batch.id}&view=compare`}>이 예측으로 현장 검증</LinkButton>
              )}
              <details className="report-expand"><summary>전체 지표와 회차별 편차</summary>
              <Card title="전체 지표" meta={`평균과 P10–P90 · ${aggregate.run_count_effective}회`} flush>
                <div className="et-table-wrap rs-flush report-global" role="region" aria-label="전체 지표" tabIndex={0}>
                  <table className="et-table">
                    <thead>
                      <tr>
                        <th>지표</th>
                        <th className="n">평균</th>
                        <th className="n">P10–P90</th>
                        <th>범위</th>
                      </tr>
                    </thead>
                    <tbody>
                      {METRICS.filter((m) => global[m.key]).map((m) => {
                        const band = global[m.key];
                        const range = m.range ?? m.format;
                        return (
                          <tr key={m.key}>
                            <th scope="row">
                              {m.label} <HelpTip label={m.label}>{m.help}</HelpTip>
                            </th>
                            <td className="n">
                              <span className="et-num">
                                {m.format(band.mean)}
                                {m.unit}
                              </span>
                              {m.density && (
                                <>
                                  {" "}
                                  <DensityBadge level={densityLevel(band.mean)} />
                                </>
                              )}
                            </td>
                            <td className="n">
                              {range(band.p10)}–{range(band.p90)}
                            </td>
                            <td>
                              <RangeBar band={band} scale={m.key === "completion_ratio" ? [0, 1] : rowScale(band)} />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <p className="rs-legend">
                  <span className="rs-sw rs-sw--band" /> P10–P90 <span className="rs-sw rs-sw--mean" /> 평균 · 범위는 회차별 결과의 10~90백분위입니다.
                </p>
              </Card>
              </details>
              <details className="report-expand"><summary>참가자 행동과 유형별 분석</summary>
              {fullEvent ? (
                <Card title="회차별 참가자 행동" flush>
                  <div className="et-table-wrap rs-flush" role="region" aria-label="참가자 행동 통계" tabIndex={0}>
                    <table className="et-table">
                      <thead><tr><th>회차</th>{activityColumns.map(([key, label]) =>
                        <th key={key} scope="col">{label}</th>)}</tr></thead>
                      <tbody>{batch.runs.map((run, i) => {
                        const counts = run.metrics?.event as Record<string,number> | undefined;
                        return <tr key={run.id}><th scope="row">{i+1}회</th>
                          {activityColumns.map(([key, , unit]) =>
                            <td key={key}>{counts?.[key] == null ? "–" : counts[key]+unit}</td>)}
                        </tr>;
                      })}</tbody>
                    </table>
                  </div>
                  <p className="rs-legend">이동은 본행사 중 자리를 옮긴 인원입니다. 대화는 모임당 한 번으로 셉니다.
                    {mixedEvent && " 세 명 이상이 앉아서 나눈 대화는 두 세부 항목에 모두 포함됩니다."}</p>
                </Card>
              ) : BEHAVIORS.some(([key]) => global[key]) && (
                <Card title="참가자 행동" meta={`모의 실행 ${aggregate.run_count_effective}회`} flush>
                  <div className="et-table-wrap rs-flush" role="region" aria-label="참가자 행동 통계" tabIndex={0}>
                    <table className="et-table">
                      <thead><tr><th scope="col">행동</th><th scope="col" className="n">{singleRun ? "결과" : "평균 · P10–P90"}</th></tr></thead>
                      <tbody>
                        {BEHAVIORS.map(([key, label, unit]) => global[key] && (
                          <tr key={key}>
                            <th scope="row">{label}</th>
                            <td className="n">
                              {singleRun ? `${global[key].mean}${unit}` : <Metric band={global[key]} unit={unit} />}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {mostLeft?.reneged && (
                    <p className="rs-legend">
                      <strong>대기 중 이탈 최다 · {mostLeft.label}</strong>
                      {singleRun ? mostLeft.reneged.mean : `평균 ${fmtAuto(mostLeft.reneged.mean)}`}건
                      {mostLeft.reneged_wait_mean_s && ` · 평균 ${fmtDuration(mostLeft.reneged_wait_mean_s.mean)} 대기 후 이탈`}
                    </p>
                  )}
                  <p className="rs-legend">3.5m 이상 떨어진 일행이 1.6m 안으로 돌아오면 재합류로 셉니다. 안내는 6m 안의 안내원이 이동과 대기를 30초 이상 줄여 줄 때 반영합니다.</p>
                </Card>
              )}

              {aggregate.profiles && Object.keys(aggregate.profiles).length > 1 && (
                <Card title="참가자 유형별" meta={`P10–P90 · ${aggregate.run_count_effective}회`} flush>
                  <div className="et-table-wrap rs-flush" role="region" aria-label="참가자 유형별 통계" tabIndex={0}>
                    <table className="et-table">
                      <thead>
                        <tr>
                          <th>유형</th>
                          <th className="n">입장</th>
                          <th className="n">
                            평균 체류 <HelpTip label="평균 체류">입장해서 나갈 때까지 걸린 시간의 평균입니다.</HelpTip>
                          </th>
                          <th className="n">
                            1인 방문 시설 <HelpTip label="1인 방문 시설">한 사람이 이용한 시설(접수·세션 제외) 수의 평균입니다.</HelpTip>
                          </th>
                          <th className="n">세션 참석</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Object.entries(aggregate.profiles).map(([id, row]) => (
                          <tr key={id}>
                            <th scope="row">{row.label}</th>
                            <td className="n">{row.entered ? <Metric band={row.entered} unit="명" /> : "–"}</td>
                            <td className="n">{row.stay_mean_min ? <Metric band={row.stay_mean_min} unit="분" /> : "–"}</td>
                            <td className="n">{row.visits_mean ? <Metric band={row.visits_mean} unit="곳" /> : "–"}</td>
                            <td className="n et-num">{row.session_share ? fmtPercent(row.session_share.mean) : "–"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="rs-legend">유형 비율과 체류 시간, 시설별 관심도는 행사 설정에 따른 가정값입니다.</p>
                </Card>
              )}
              </details>
              {aggregate.slot_maps && aggregate.slot_maps.slots.length > 0 && <details className="report-expand"><summary>시간대별 공간 지도</summary><SlotMap maps={aggregate.slot_maps} layoutId={batch.layout_id} /></details>}
              {Object.values(aggregate.objects).some((row) => row.exposed) && (
                <details className="report-expand"><summary>부스 노출과 방문율</summary>
                <Card title="부스 깔때기" meta={`노출 → 멈춤 → 방문 · P10–P90 · ${aggregate.run_count_effective}회`} flush>
                  <div className="et-table-wrap rs-flush" role="region" aria-label="부스 방문 통계" tabIndex={0}>
                    <table className="et-table">
                      <thead>
                        <tr>
                          <th>부스</th>
                          <th className="n">
                            노출 <HelpTip label="노출">부스가 시야(앞쪽 120도, 15m, 높은 부스·가벽에 가리지 않음)에 처음 들어온 사람 수입니다.</HelpTip>
                          </th>
                          <th className="n">
                            멈춤 <HelpTip label="멈춤">노출된 사람 중 그 자리에서 몇 초 멈춰 본 사람 수입니다.</HelpTip>
                          </th>
                          <th className="n">방문</th>
                          <th className="n">
                            방문율 <HelpTip label="방문율">방문 ÷ 노출. 위치가 같으면 부스의 매력, 매력이 같으면 위치의 손해를 보여 줍니다.</HelpTip>
                          </th>
                          <th className="n">
                            보이는 범위 <HelpTip label="보이는 범위">이 부스가 보이는 바닥 칸(1m²) 수입니다. 클수록 많은 사람 눈에 띌 기회가 있습니다.</HelpTip>
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {Object.entries(aggregate.objects)
                          .filter(([, row]) => row.exposed)
                          .sort(([, a], [, b]) => (b.exposed?.mean ?? 0) - (a.exposed?.mean ?? 0))
                          .map(([id, row]) => {
                            const visits = row.joined ?? row.served;
                            const rate = row.exposed && visits && row.exposed.mean > 0 ? visits.mean / row.exposed.mean : null;
                            return (
                              <tr key={id}>
                                <th scope="row">{row.label}</th>
                                <td className="n">{row.exposed ? <Metric band={row.exposed} unit="명" /> : "–"}</td>
                                <td className="n">{row.stopped ? <Metric band={row.stopped} unit="명" /> : "–"}</td>
                                <td className="n">{visits ? <Metric band={visits} unit="명" /> : "–"}</td>
                                <td className="n et-num">{rate == null ? "–" : fmtPercent(rate)}</td>
                                <td className="n et-num">{row.visible_cells ? `${fmtNum(row.visible_cells.mean, 0)}㎡` : "–"}</td>
                              </tr>
                            );
                          })}
                      </tbody>
                    </table>
                  </div>
                  <p className="rs-legend">멈춤 확률과 시야는 현장 관찰 전 가정값입니다. 부스 2–3곳에서 지나가는 사람·멈추는 사람·들어가는 사람을 세면 보정할 수 있습니다.</p>
                </Card>
                </details>
              )}
              {aggregate.timeline && (aggregate.timeline.sessions.length > 0 || aggregate.timeline.breaks.length > 0) && (
                <details className="report-expand"><summary>프로그램과 휴식 시간대</summary>
                <Card title="타임라인" meta={`세션·휴식 시간대 · P10–P90 · ${aggregate.run_count_effective}회`} flush>
                  {aggregate.timeline.sessions.length > 0 && (
                    <div className="et-table-wrap rs-flush" role="region" aria-label="세션 통계" tabIndex={0}>
                      <table className="et-table">
                        <thead>
                          <tr>
                            <th>세션</th>
                            <th className="n">
                              참석 의사 <HelpTip label="참석 의사">세션 시각(사전 집결 포함)에 행사장에 있던 사람 중 참석 비율로 가겠다고 정한 인원입니다.</HelpTip>
                            </th>
                            <th className="n">
                              시작 시 착석 <HelpTip label="시작 시 착석">세션이 시작되는 순간 이미 자리를 잡은 참석자 수입니다. 사전 집결이 얼마나 일찍 일어나는지 보여 줍니다.</HelpTip>
                            </th>
                            <th className="n">최대 동시</th>
                            <th className="n">정원</th>
                            <th className="n">
                              넘침 <HelpTip label="넘침">정원을 넘어 주변에 서서 본 인원, 또는 들어가지 못하고 돌아간 인원입니다.</HelpTip>
                            </th>
                            <th className="n">끝난 뒤 먹거리·휴게</th>
                          </tr>
                        </thead>
                        <tbody>
                          {aggregate.timeline.sessions.map((row) => {
                            const spill = row.turned_away && row.turned_away.p90 > 0 ? row.turned_away : row.overflow;
                            const label = row.turned_away && row.turned_away.p90 > 0 ? "돌아감" : "서서 봄";
                            return (
                              <tr key={`${row.object_id}-${row.start}`}>
                                <th scope="row">
                                  {row.title}
                                  <small className="et-muted et-num">
                                    {row.start}–{row.end}
                                  </small>
                                </th>
                                <td className="n">{row.invited ? <Metric band={row.invited} unit="명" /> : "–"}</td>
                                <td className="n">{row.at_start ? <Metric band={row.at_start} unit="명" /> : "–"}</td>
                                <td className="n">{row.peak_present ? <Metric band={row.peak_present} unit="명" /> : "–"}</td>
                                <td className="n et-num">{row.capacity ?? "–"}</td>
                                <td className="n">
                                  {spill && spill.p90 > 0 ? (
                                    <>
                                      <Metric band={spill} unit="명" /> <small className="et-muted">{label}</small>
                                    </>
                                  ) : (
                                    "없음"
                                  )}
                                </td>
                                <td className="n">{row.after_food ? <Metric band={row.after_food} unit="명" /> : "–"}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {aggregate.timeline.breaks.length > 0 && (
                    <div className="et-table-wrap rs-flush" role="region" aria-label="점심과 휴식 통계" tabIndex={0}>
                      <table className="et-table">
                        <thead>
                          <tr>
                            <th>점심·휴식</th>
                            <th className="n">먹거리·휴게로 간 인원</th>
                            <th className="n">
                              먹거리·휴게 최대 동시 이용 <HelpTip label="최대 동시 이용">휴식 시간 동안 먹거리·휴게 시설에서 줄을 서거나 이용 중인 사람 수의 최댓값입니다.</HelpTip>
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {aggregate.timeline.breaks.map((row) => (
                            <tr key={`${row.label}-${row.start}`}>
                              <th scope="row">
                                {row.label}
                                <small className="et-muted et-num">
                                  {row.start}–{row.end}
                                </small>
                              </th>
                              <td className="n">{row.sent ? <Metric band={row.sent} unit="명" /> : "–"}</td>
                              <td className="n">{row.food_peak ? <Metric band={row.food_peak} unit="명" /> : "–"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  <p className="rs-legend">세션 참석·사전 집결 시간·휴식 이동 비율은 운영 설정의 타임라인 값(현장 관찰 전 가정값)으로 계산했습니다.</p>
                </Card>
                </details>
              )}

              <details className="report-expand"><summary>시설별 대기와 구역 혼잡도 <span>{facilities.length}개 시설 · {zones.length}개 구역</span></summary>
              <Card
                title="시설별 대기"
                meta={`${facilities.length}개 · ${waitView === "mean" ? "평균" : "P90"} 대기 긴 순`}
                actions={
                  <SegmentedToggle<"mean" | "p90">
                    label="대기 시간 기준"
                    value={waitView}
                    onChange={setWaitView}
                    options={[
                      { value: "mean", label: "평균" },
                      { value: "p90", label: "P90" },
                    ]}
                  />
                }
                flush
              >
                <div className="et-table-wrap rs-flush" role="region" aria-label="시설별 대기 통계" tabIndex={0}>
                  <table className="et-table">
                    <thead>
                      <tr>
                        <th>시설</th>
                        <th className="n">{waitView === "mean" ? "평균 대기" : "P90 대기"}</th>
                        <th className="n">최대 줄·체류</th>
                        <th className="n">이용 인원</th>
                        <th className="n">가동률</th>
                      </tr>
                    </thead>
                    <tbody>
                      {facilities.map(([id, row]) => {
                        const wait = row[waitKey];
                        return (
                          <tr key={id} className={id === worst ? "is-selected" : undefined}>
                            <th scope="row">
                              {row.label}
                              {row.kind === "open" && <span className="et-muted et-caption"> · 개방형</span>}
                            </th>
                            <td className="n">
                              {wait ? <Metric band={wait} format={fmtDuration} rangeFormat={fmtDurationShort} tone={id === worst ? "bad" : undefined} /> : <span className="et-muted">대기열 없음</span>}
                            </td>
                            <td className="n">
                              <Metric band={row.queue_peak} unit="명" />
                            </td>
                            <td className="n">
                              <Metric band={row.served} unit="명" />
                            </td>
                            <td className="n">{row.utilization ? <Metric band={row.utilization} format={fmtPercent} /> : "–"}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </Card>

              {zones.length > 0 && (
                <Card title="구역 혼잡도" meta={`${zones.length}개 · 최대 밀도 높은 순`} flush>
                  <div className="et-table-wrap rs-flush" role="region" aria-label="구역 혼잡도 통계" tabIndex={0}>
                    <table className="et-table">
                      <thead>
                        <tr>
                          <th>구역</th>
                          <th className="n">면적</th>
                          <th className="n">
                            최대 밀도 <HelpTip label="최대 밀도">30초 평균 인원을 구역 중 사람이 설 수 있는 면적으로 나눈 값의 최댓값입니다.</HelpTip>
                          </th>
                          <th>등급</th>
                          <th className="n">1명/㎡ 이상 지속</th>
                          <th className="n">최대 시각</th>
                        </tr>
                      </thead>
                      <tbody>
                        {zones.map(([id, zone]) => (
                          <tr key={id}>
                            <th scope="row">{zone.label}</th>
                            <td className="n">{fmtNum(zone.area_m2)}㎡</td>
                            <td className="n">
                              <Metric band={zone.peak_density_pm2} unit="명/㎡" format={(v) => fmtNum(v, 2)} />
                            </td>
                            <td>
                              <DensityBadge level={densityLevel(zone.peak_density_pm2.mean)} />
                            </td>
                            <td className="n">
                              <Metric band={zone.crowded_s} format={fmtDuration} rangeFormat={fmtDurationShort} />
                            </td>
                            <td className="n">{origin ? clockAfter(origin, zone.peak_time_s.mean) : fmtDuration(zone.peak_time_s.mean)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {zones.some(([, z]) => z.from_space) && <p className="rs-legend">배치안에 구역을 그리지 않아 공간별로 계산했습니다.</p>}
                </Card>
              )}

              </details>
              <details className="report-expand" open={aggregate.bottlenecks.length>0}><summary>병목 구간 <span>{aggregate.bottlenecks.length}곳</span></summary>
              <Card title="병목" meta={`${aggregate.run_count_effective}회 중 자주 나타난 곳`}>
                {aggregate.bottlenecks.length === 0 ? (
                  <p className="et-muted" style={{ margin: 0 }}>
                    기준(밀도 2명/㎡ 이상, 속도 절반 이하, 30초 이상)을 넘는 구간이 없었습니다.
                  </p>
                ) : (
                  <ol className="rs-bottlenecks">
                    {aggregate.bottlenecks.map((b, i) => (
                      <li key={i}>
                        <span className="rs-rank">{i + 1}</span>
                        <div>
                          <strong>
                            x {fmtNum(b.bbox[0], 1)}–{fmtNum(b.bbox[2], 1)}m, y {fmtNum(b.bbox[1], 1)}–{fmtNum(b.bbox[3], 1)}m 구간
                          </strong>
                          <div className="et-caption et-muted">
                            지연 <Metric band={b.delay_person_s} unit="인·초" /> · {aggregate.run_count_effective}회 중 {Math.round(b.occurrence_rate * aggregate.run_count_effective)}회 발생
                          </div>
                        </div>
                      </li>
                    ))}
                  </ol>
                )}
                {batch.representative_run_id && (
                  <p style={{ margin: "12px 0 0" }}>
                    <LinkButton href={`/simulations/${batch.representative_run_id}`}>3D 재생에서 보기</LinkButton>
                  </p>
                )}
              </Card>
              </details>
            </>
          )}
        </main>

        {trust && aggregate && (
          <aside className="rs-trust" aria-label="이 결과의 신뢰도">
            <div className="rs-trust__head">
              <h2 className="t-heading" style={{ margin: 0 }}>
                이 결과의 신뢰도
              </h2>

            </div>
            <section className="rs-trust__sec">
              <h3>
                <Ruler className="et-ico et-ico--sm" aria-hidden="true" /> 공간
              </h3>
              <KeyValue
                rows={[
                  [
                    <Term key="t" definition="등록된 치수와 공간의 연결 상태를 점검한 등급입니다.">
                      공간 등급
                    </Term>,
                    <Badge key="v" tone="info">
                      {trust.venue_fidelity === "standard" ? (trust.joinus === "studio" ? "Standard · 도면 기반" : "Standard") : "Basic"}
                    </Badge>,
                  ],
                  [
                    <Term key="t" definition="등록한 기준 치수와 모델 치수의 가장 큰 차이입니다.">
                      치수 차이
                    </Term>,
                    trust.max_measurement_residual_m == null ? "–" : `최대 ${fmtNum(trust.max_measurement_residual_m * 100, 1)}cm`,
                  ],
                  ...Object.entries(trust.input_sources).map(([source, count]) => [`입력값: ${SOURCE_LABEL[source] ?? source}`, `${count}개`] as [string, string]),
                ]}
              />
            </section>
            <section className="rs-trust__sec">
              <h3>
                <History className="et-ico et-ico--sm" aria-hidden="true" /> 반복
              </h3>
              <KeyValue
                rows={[
                  ["회차", `${aggregate.run_count_effective}회 · 고정 시드`],
                  ["범위", singleRun ? "단일 실행" : "P10–P90 · 회차별 결과의 10~90백분위"],
                  ["편차", singleRun ? "반복 실행 필요" : aggregate.needs_more_runs ? <Badge key="w" tone="warning">추가 실행 권장</Badge> : <Badge key="s" tone="success">주요 지표 안정</Badge>],
                ]}
              />
            </section>
            <section className="rs-trust__sec" id="trust-model">
              <h3>
                <Users className="et-ico et-ico--sm" aria-hidden="true" /> 행동 모델
              </h3>
              <div className="et-row" style={{ marginBottom: 6 }}>
                <strong>{model ? model.version : "유형 템플릿"}</strong>
                {!trust.behavior_model_validated && <FlagBadge kind="unvalidated">미검증</FlagBadge>}
              </div>
              <p className="et-caption et-muted" style={{ margin: 0 }}>
                {trust.assumptions[0]}
              </p>
            </section>
            <Collapsible id="result-assumptions" defaultOpen={false} title={`가정 ${trust.assumptions.length}개`} icon={<Columns2 className="et-ico et-ico--sm" aria-hidden="true" />}>
              <ul className="rs-assumptions">
                {trust.assumptions.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            </Collapsible>

          </aside>
        )}
      </div>
    </div>
  );
}
