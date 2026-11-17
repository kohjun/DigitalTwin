"use client";

import { ArrowLeft, Box, CircleAlert, Columns2, History, Ruler, ShieldQuestion, Users } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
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

const METRICS: MetricDef[] = [
  { key: "wait_mean_s", label: "평균 대기", help: "대기열에 들어선 뒤 서비스를 받기까지 걸린 시간의 평균입니다. 대기열 시설만 셉니다.", format: fmtDuration, range: fmtDurationShort },
  { key: "queue_peak_max", label: "최대 대기 인원", unit: "명", help: "가장 긴 줄의 인원입니다.", format: fmtAuto },
  { key: "entry_complete_95_s", label: "95% 입장 (개장 후)", help: "참가자의 95%가 행사장에 들어오기까지 개장 후 걸린 시간입니다.", format: fmtDuration, range: fmtDurationShort },
  { key: "entry_complete_s", label: "입장 완료 (개장 후)", help: "마지막 참가자가 들어오기까지 개장 후 걸린 시간입니다.", format: fmtDuration, range: fmtDurationShort },
  { key: "exit_complete_s", label: "퇴장 완료 (종료 후)", help: "행사 종료 후 마지막 참가자가 나가기까지 걸린 시간입니다.", format: fmtDuration, range: fmtDurationShort },
  { key: "peak_density_pm2", label: "최대 밀도", unit: "명/㎡", help: "0.5m 격자, 30초 평균으로 계산한 가장 붐빈 곳의 밀도입니다.", format: (v) => fmtNum(v, 2), density: true },
  { key: "bottleneck_count", label: "병목 구간", unit: "곳", help: "대기열 밖에서 밀도 2명/㎡ 이상, 속도 절반 이하가 30초 넘게 이어진 구간 수입니다.", format: fmtAuto },
  { key: "balks_total", label: "대기 포기", unit: "건", help: "줄이 가득 차거나 인내 시간을 넘겨 시설 이용을 포기한 건수입니다.", format: fmtAuto },
  { key: "completion_ratio", label: "완주율", help: "입장한 참가자 중 퇴장까지 마친 비율입니다.", format: fmtPercent },
];

function rowScale(band: Band): [number, number] {
  const top = Math.max(band.p90, band.mean) * 1.15 || 1;
  return [0, top];
}

export default function BatchResult({ batchId }: { batchId: string }) {
  const [batch, setBatch] = useState<BatchOut | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [waitView, setWaitView] = useState<"mean" | "p90">("mean");

  useEffect(() => {
    let active = true;
    let timer = 0;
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
  }, [batchId]);

  const aggregate = (batch?.aggregate ?? null) as Aggregate | null;
  const facilities = useMemo(() => {
    const rows = Object.entries(aggregate?.objects ?? {});
    return rows.sort(([, a], [, b]) => (b.wait_mean_s?.mean ?? -1) - (a.wait_mean_s?.mean ?? -1));
  }, [aggregate]);
  const zones = useMemo(() => Object.entries(aggregate?.zones ?? {}).sort(([, a], [, b]) => b.peak_density_pm2.mean - a.peak_density_pm2.mean), [aggregate]);

  if (error) return <EmptyState tone="error" icon={<CircleAlert className="et-ico" />} title="결과를 열지 못했습니다" text={error} />;
  if (!batch) return <PageSkeleton />;

  const trust = batch.trust as Trust | null;
  const done = batch.runs.filter((r) => FINISHED_RUN_STATUSES.has(r.status)).length;
  const failed = batch.runs.filter((r) => r.status === "failed").length;
  const degraded = batch.runs.filter((r) => r.status === "degraded").length;
  const global = aggregate?.global ?? {};
  const running = batch.status === "queued" || batch.status === "running";
  const origin = aggregate?.series?.origin;
  const model = trust?.behavior_model;
  const worst = facilities.find(([, row]) => row.wait_mean_s)?.[0];

  return (
    <div className="rs-shell">
      <header className="et-topbar">
        <Link href={`/layouts/${batch.layout_id}`} className="et-btn et-btn--icon" aria-label="배치 편집으로">
          <ArrowLeft className="et-ico" aria-hidden="true" />
        </Link>
        <div className="ed-title">
          <span className="et-topbar__sub">
            {batch.scenario_name ?? "기본 운영"} · {runsText(batch)} 반복
          </span>
          <h1 className="et-topbar__title" style={{ margin: 0 }}>
            시뮬레이션 결과 · {batch.layout_name}
          </h1>
        </div>
        <span className="ed-spacer" />
        {batch.representative_run_id && (
          <ButtonLink size="sm" href={`/simulations/${batch.representative_run_id}`} icon={<Box className="et-ico" />}>
            3D 재생
          </ButtonLink>
        )}
        <ButtonLink size="sm" href={`/layouts/${batch.layout_id}`} icon={<Ruler className="et-ico" />}>
          배치 편집
        </ButtonLink>
      </header>
      <Disclaimer extra={`수치는 ${runsText(batch)} 반복의 평균과 P10–P90 범위입니다.`} />

      <div className="rs-body">
        <main className="rs-main">
          <div className="rs-head">
            <div className="et-row">
              <RunStatus status={runStateOf(batch.status)} done={done} total={batch.run_count} />
              <span className="et-muted et-caption">
                <span className="t-mono">{batch.id.slice(0, 8)}</span> · {batch.scenario_name ?? "기본 운영"} · {fmtDateTime(batch.created_at)}
              </span>
            </div>
            <div className="et-row">
              {trust && <Badge tone="info">공간 등급 {trust.venue_fidelity === "standard" ? "Standard" : "Basic"}</Badge>}
              {!trust?.behavior_model_validated && <FlagBadge kind="unvalidated">미검증 행동 모델</FlagBadge>}
              {model?.synthetic && <FlagBadge kind="synthetic">합성 데이터로 보정</FlagBadge>}
              <Badge>{batch.stopped_early ? batch.completed_runs : batch.run_count}회 · P10–P90</Badge>
            </div>
          </div>

          {!trust?.behavior_model_validated && (
            <Banner tone="flag" icon={<ShieldQuestion className="et-ico" />} title="미검증 행동 모델로 만든 시뮬레이션 추정입니다" action={<LinkButton href="#trust-model">모델 정보</LinkButton>}>
              {model ? `행동 모델 ${model.version}은 다른 행사로 검증하기 전입니다.` : "행동 모델은 행사 유형 템플릿이며 현장 측정값으로 보정하지 않았습니다."} 절대값보다 배치안 간 비교에 쓰세요.
            </Banner>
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
          {aggregate?.needs_more_runs && <Banner tone="warning">결과의 변동이 큽니다. 회차를 늘리면 범위가 좁아집니다.</Banner>}
          {degraded > 0 && <Banner tone="warning">{degraded}개 회차에서 끼임이 많거나 완주하지 못한 참가자가 있었습니다.</Banner>}

          {aggregate && (
            <>
              <Card title="전체 지표" meta={`평균과 P10–P90 · ${aggregate.run_count_effective}회`} flush>
                <div className="et-table-wrap rs-flush">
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
                            <td>
                              {m.label} <HelpTip label={m.label}>{m.help}</HelpTip>
                            </td>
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
                  <span className="rs-sw rs-sw--band" /> P10–P90 <span className="rs-sw rs-sw--mean" /> 평균 · 목표값은 아직 입력받지 않아 판단 열을 두지 않았습니다.
                </p>
              </Card>

              {aggregate.profiles && Object.keys(aggregate.profiles).length > 1 && (
                <Card title="참가자 유형별" meta={`P10–P90 · ${aggregate.run_count_effective}회`} flush>
                  <div className="et-table-wrap rs-flush">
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
                            <td>{row.label}</td>
                            <td className="n">{row.entered ? <Metric band={row.entered} unit="명" /> : "–"}</td>
                            <td className="n">{row.stay_mean_min ? <Metric band={row.stay_mean_min} unit="분" /> : "–"}</td>
                            <td className="n">{row.visits_mean ? <Metric band={row.visits_mean} unit="곳" /> : "–"}</td>
                            <td className="n et-num">{row.session_share ? fmtPercent(row.session_share.mean) : "–"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="rs-legend">유형 비율, 머무는 시간, 관심 배수는 박람회 템플릿의 가정값입니다(운영 설정 → 참가자 유형).</p>
                </Card>
              )}
              {aggregate.slot_maps && aggregate.slot_maps.slots.length > 0 && <SlotMap maps={aggregate.slot_maps} layoutId={batch.layout_id} />}
              {Object.values(aggregate.objects).some((row) => row.exposed) && (
                <Card title="부스 깔때기" meta={`노출 → 멈춤 → 방문 · P10–P90 · ${aggregate.run_count_effective}회`} flush>
                  <div className="et-table-wrap rs-flush">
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
                                <td>{row.label}</td>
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
              )}
              {aggregate.timeline && (aggregate.timeline.sessions.length > 0 || aggregate.timeline.breaks.length > 0) && (
                <Card title="타임라인" meta={`세션·휴식 시간대 · P10–P90 · ${aggregate.run_count_effective}회`} flush>
                  {aggregate.timeline.sessions.length > 0 && (
                    <div className="et-table-wrap rs-flush">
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
                                <td>
                                  {row.title}
                                  <small className="et-muted et-num" style={{ display: "block" }}>
                                    {row.start}–{row.end}
                                  </small>
                                </td>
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
                    <div className="et-table-wrap rs-flush">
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
                              <td>
                                {row.label}
                                <small className="et-muted et-num" style={{ display: "block" }}>
                                  {row.start}–{row.end}
                                </small>
                              </td>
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
              )}

              <Card
                title="시설별"
                meta={`${facilities.length}개 · 평균 대기 긴 순`}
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
                <div className="et-table-wrap rs-flush">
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
                        const wait = waitView === "mean" ? row.wait_mean_s : row.wait_p90_s;
                        return (
                          <tr key={id} className={id === worst ? "is-selected" : undefined}>
                            <td>
                              {row.label}
                              {row.kind === "open" && <span className="et-muted et-caption"> · 개방형</span>}
                            </td>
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
                  <div className="et-table-wrap rs-flush">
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
                            <td>{zone.label}</td>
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
            </>
          )}
        </main>

        {trust && aggregate && (
          <aside className="rs-trust" aria-label="이 결과의 신뢰도">
            <div className="rs-trust__head">
              <h2 className="t-heading" style={{ margin: 0 }}>
                이 결과의 신뢰도
              </h2>
              <p className="et-caption et-muted" style={{ margin: "4px 0 0" }}>
                결과를 믿을 수 있는 정도를 정하는 입력과 가정입니다.
              </p>
            </div>
            <section className="rs-trust__sec">
              <h3>
                <Ruler className="et-ico et-ico--sm" aria-hidden="true" /> 공간
              </h3>
              <KeyValue
                rows={[
                  [
                    <Term key="t" definition="실측 대조로 정한 공간 정확도 등급입니다. Standard 등급에서만 수치를 냅니다.">
                      공간 등급
                    </Term>,
                    <Badge key="v" tone="info">
                      {trust.venue_fidelity === "standard" ? "Standard · 실측 기반" : "Basic"}
                    </Badge>,
                  ],
                  [
                    <Term key="t" definition="도면 치수와 현장에서 잰 치수의 가장 큰 차이입니다.">
                      실측 잔차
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
                  ["범위", `P10–P90 (${aggregate.run_count_effective}회 중 아래 10%와 위 10%를 뺀 범위)`],
                  ["수렴", aggregate.needs_more_runs ? <Badge key="w" tone="warning">변동 큼 · 회차 늘리기 권장</Badge> : <Badge key="s" tone="success">주요 지표 변동 10% 이내</Badge>],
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
            <Collapsible id="result-assumptions" title={`가정 ${trust.assumptions.length}개`} icon={<Columns2 className="et-ico et-ico--sm" aria-hidden="true" />}>
              <ul className="rs-assumptions">
                {trust.assumptions.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            </Collapsible>
            <div className="rs-trust__sec">
              <Disclaimer inline />
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
