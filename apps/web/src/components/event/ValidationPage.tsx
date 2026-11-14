"use client";

import { ArrowLeft, Check, CircleAlert, FlaskConical, History, Lock, RefreshCw, Save, ShieldQuestion, Sparkles, Trash2 } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import BandChart, { type ChartSeries } from "@/components/event/BandChart";
import { useConfirm } from "@/components/feedback/Confirm";
import { useToast } from "@/components/feedback/Toast";
import { HelpTip } from "@/components/feedback/Tooltip";
import { Button, LinkButton, cx } from "@/components/ui/Button";
import { Badge, DensityBadge, FlagBadge, PredictionBadge, RunStatus, VerdictBadge, densityLevel, runStateOf } from "@/components/ui/Data";
import { LineTextarea, Select, Textarea } from "@/components/ui/Form";
import { Banner, Disclaimer, EmptyState, PageSkeleton } from "@/components/ui/Notice";
import { Card, SectionHeader } from "@/components/ui/Surface";
import { SegmentedToggle } from "@/components/ui/Toggle";
import { ApiError, api } from "@/lib/api";
import type { BatchBrief, BatchOut, BehaviorModelOut, EventOut, Observation, PredictionOut, PredictionReportOut, ValidationReport } from "@/lib/api";
import { fmtDateTime, fmtDuration, fmtNum, fmtTime, runsText } from "@/lib/format";
import { type ActualsForm, emptyFacility, methodsOf, parseForm, toForm } from "@/lib/observations";

type Band = { mean: number; p10: number; p90: number };
type Series = { origin: string; step_s: number; entered: Band[]; queues: Record<string, Band[]>; zones?: Record<string, Band[]> };
type Objects = Record<string, { label: string; kind?: string | null; exposed?: unknown }>;
type TimelineAgg = { sessions?: { object_id: string; title: string; start: string; end: string }[] };
type ProfilesAgg = Record<string, { label: string }>;
type Zones = Record<string, { label: string; area_m2: number; from_space?: boolean }>;

const RERUN = "실측 입력 재실행";
const POLL_MS = 2000;
const VALIDATE_DELAY_MS = 300;

function label(batch: BatchBrief): string {
  return `${batch.layout_name} · ${batch.scenario_name ?? "기본 운영"} · ${runsText(batch)} · ${fmtDateTime(batch.created_at)}`;
}

function criterionValue(key: string, value: number | null | undefined): string {
  if (value == null) return "–";
  if (key === "coverage" || key === "wait_error") return `${Math.round(value * 100)}%`;
  if (key === "top_zones") return `${Math.round(value)}/3곳`;
  return `${value.toFixed(1)}분`;
}

function message(caught: unknown, fallback: string): string {
  return caught instanceof ApiError ? caught.message : fallback;
}

function seriesOf(batch: BatchOut | null): Series | null {
  return ((batch?.aggregate as { series?: Series } | null)?.series ?? null) as Series | null;
}

function verdictOf(v: string): "pass" | "fail" | "na" {
  return v === "pass" ? "pass" : v === "fail" ? "fail" : "na";
}

/** 행사 시작 전이고 측정값이 없으면 블라인드 예측입니다(서버와 같은 규칙, 현지 시각 기준). */
function expectedBlind(event: EventOut | null, hasActuals: boolean): boolean {
  if (!event || hasActuals) return false;
  return new Date(`${event.event_date}T${event.starts_at}`) > new Date();
}

export default function ValidationPage({ eventId }: { eventId: string }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [event, setEvent] = useState<EventOut | null>(null);
  const [batches, setBatches] = useState<BatchBrief[]>([]);
  const [predictions, setPredictions] = useState<PredictionOut[]>([]);
  const [selected, setSelected] = useState<string>("");
  const [pick, setPick] = useState("");
  const [note, setNote] = useState("");
  const [observations, setObservations] = useState<Observation[]>([]);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [form, setForm] = useState<ActualsForm | null>(null);
  const [checked, setChecked] = useState<ActualsForm | null>(null);
  const [fixedBatch, setFixedBatch] = useState<BatchOut | null>(null);
  const [rerunBatch, setRerunBatch] = useState<BatchOut | null>(null);
  const [report, setReport] = useState<PredictionReportOut | null>(null);
  const [models, setModels] = useState<BehaviorModelOut[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [rankView, setRankView] = useState<"facility" | "zone">("zone");

  const prediction = predictions.find((p) => p.id === selected) ?? null;
  const objects: Objects = useMemo(() => ((fixedBatch?.aggregate as { objects?: Objects } | null)?.objects ?? {}) as Objects, [fixedBatch]);
  const zones: Zones = useMemo(() => ((fixedBatch?.aggregate as { zones?: Zones } | null)?.zones ?? {}) as Zones, [fixedBatch]);
  const sessionVenues = useMemo(() => {
    const list = ((fixedBatch?.aggregate as { timeline?: TimelineAgg } | null)?.timeline?.sessions ?? []) as NonNullable<TimelineAgg["sessions"]>;
    const map: Record<string, string> = {};
    for (const s of list) map[s.object_id] = map[s.object_id] ? `${map[s.object_id]}, ${s.title} ${s.start}` : `${s.title} ${s.start}`;
    return map;
  }, [fixedBatch]);
  const profileLabels: Record<string, string> = useMemo(
    () => Object.fromEntries(Object.entries(((fixedBatch?.aggregate as { profiles?: ProfilesAgg } | null)?.profiles ?? {}) as ProfilesAgg).map(([id, p]) => [id, p.label])),
    [fixedBatch],
  );

  const load = useCallback(async () => {
    const [eventRow, batchRows, predictionRows, actuals, modelRows] = await Promise.all([
      api.getEvent(eventId),
      api.listEventBatches(eventId),
      api.listPredictions(eventId),
      api.getActuals(eventId),
      api.listBehaviorModels(),
    ]);
    setEvent(eventRow);
    const candidates = batchRows.filter((b) => b.scenario_name !== RERUN);
    setBatches(candidates);
    setPick((current) => current || candidates[0]?.id || "");
    setPredictions(predictionRows);
    setSelected((current) => current || predictionRows[0]?.id || "");
    setObservations(actuals.observations);
    setSavedAt(actuals.updated_at ?? null);
    setModels(modelRows);
  }, [eventId]);

  useEffect(() => {
    load().catch((caught) => setLoadError(message(caught, "현장 검증 정보를 불러오지 못했습니다.")));
  }, [load]);

  // 고정한 예측의 시설·구역 목록과 시계열을 불러오고, 측정값 입력 양식을 만듭니다.
  useEffect(() => {
    if (!prediction) return;
    let active = true;
    api.getBatch(prediction.batch.id).then((batch) => {
      if (!active) return;
      setFixedBatch(batch);
      const aggregate = batch.aggregate as { objects?: Objects; zones?: Zones; timeline?: TimelineAgg; profiles?: ProfilesAgg } | null;
      const next = toForm(
        observations,
        Object.keys(aggregate?.objects ?? {}),
        Object.keys(aggregate?.zones ?? {}),
        [...new Set((aggregate?.timeline?.sessions ?? []).map((s) => s.object_id))],
        Object.keys(aggregate?.profiles ?? {}),
      );
      setForm(next);
      setChecked(next);
    });
    return () => {
      active = false;
    };
  }, [prediction?.batch.id, observations]); // eslint-disable-line react-hooks/exhaustive-deps

  // 입력을 멈추고 300ms 뒤에 검사합니다.
  useEffect(() => {
    if (!form) return;
    const timer = window.setTimeout(() => setChecked(form), VALIDATE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [form]);
  const parsed = useMemo(() => (checked ? parseForm(checked, methodsOf(observations)) : null), [checked, observations]);
  const issues = parsed?.issues ?? {};

  // 리포트를 불러오고, 재실행이 끝날 때까지 주기적으로 갱신합니다.
  useEffect(() => {
    if (!selected) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wasRunning = false;
    const tick = async () => {
      try {
        const next = await api.predictionReport(selected);
        if (!active) return;
        setReport(next);
        const rerun = next.prediction.rerun_batch;
        setRerunBatch(rerun ? await api.getBatch(rerun.id) : null);
        const runningNow = Boolean(rerun && (rerun.status === "queued" || rerun.status === "running"));
        if (wasRunning && !runningNow) toast.success("실측 입력 재실행을 마쳤습니다");
        wasRunning = runningNow;
        if (runningNow) timer = setTimeout(tick, POLL_MS);
      } catch (caught) {
        if (active) toast.error(message(caught, "리포트를 불러오지 못했습니다."));
      }
    };
    tick();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [selected, observations, predictions, toast]);

  async function run(action: () => Promise<unknown>, fallback: string) {
    setBusy(true);
    try {
      await action();
    } catch (caught) {
      toast.error(message(caught, fallback));
    } finally {
      setBusy(false);
    }
  }

  const blindNow = expectedBlind(event, observations.length > 0);
  const chosen = batches.find((b) => b.id === pick);

  const freeze = async () => {
    if (!chosen) return;
    const result = await confirm({
      title: `${chosen.layout_name} 실행을 예측으로 고정할까요?`,
      tone: "primary",
      confirmLabel: "예측 고정",
      body: (
        <>
          <div className="et-row" style={{ marginBottom: 8 }}>
            <PredictionBadge kind={blindNow ? "blind" : "posthoc"} />
          </div>
          {chosen.scenario_name ?? "기본 운영"} · {runsText(chosen)} 실행을 비교 기준으로 묶습니다. 고정한 예측은 바꾸거나 지울 수 없습니다.
          {!blindNow && " 행사가 이미 시작됐거나 측정값이 있어 사후 예측으로 표시됩니다."}
        </>
      ),
      action: async () => {
        const created = await api.freezePrediction(eventId, pick, note);
        setNote("");
        await load();
        setSelected(created.id);
      },
    });
    if (result.confirmed) toast.success("예측을 고정했습니다");
  };

  const saveActuals = () =>
    run(async () => {
      if (!form) return;
      const result = parseForm(form, methodsOf(observations));
      setChecked(form);
      if (result.errorCount) {
        toast.error(`측정값에 오류가 ${result.errorCount}건 있어 저장하지 않았습니다`, { sub: "빨갛게 표시한 줄을 고치세요." });
        return;
      }
      const out = await api.putActuals(eventId, result.observations);
      setObservations(out.observations);
      setSavedAt(out.updated_at ?? new Date().toISOString());
      toast.success(`측정값 ${out.observations.length}건을 저장했습니다`);
    }, "측정값을 저장하지 못했습니다.");

  const rerun = () =>
    run(async () => {
      await api.rerunWithActuals(selected);
      setPredictions(await api.listPredictions(eventId));
      toast.info("실측 입력으로 다시 실행합니다", { sub: "같은 시드로 20회를 돌립니다." });
    }, "다시 실행하지 못했습니다.");

  const calibrate = async () => {
    const synthetic = observations.some((o) => o.method === "synthetic");
    const result = await confirm({
      title: `${event?.event_type ?? "이 유형"} 행동 모델을 보정해 등록할까요?`,
      tone: "primary",
      confirmLabel: "행동 모델 보정",
      body: (
        <>
          이 행사의 측정값으로 시설 유형별 방문율과 서비스 시간을 정합니다. 같은 유형의 다음 행사부터 운영 설정을 입력하지 않은 시설의 기본값이 바뀝니다. 이미 실행한 결과는 바뀌지 않습니다.
          {synthetic && " 지금 측정값은 합성 데이터라 보정 모델에도 합성 표시가 붙습니다."}
        </>
      ),
      action: async () => {
        const model = await api.calibrate(selected);
        setModels(await api.listBehaviorModels());
        toast.success(`행동 모델 ${model.version}을 등록했습니다`);
      },
    });
    return result;
  };

  const removeModel = async (model: BehaviorModelOut) => {
    await confirm({
      title: `행동 모델 ${model.version}을 삭제할까요?`,
      confirmLabel: "행동 모델 삭제",
      body: "같은 유형의 다음 행사부터 유형 템플릿 기본값으로 돌아갑니다. 이 모델로 이미 실행한 결과에는 버전 이름이 그대로 남습니다.",
      action: async () => {
        await api.deleteBehaviorModel(model.id);
        setModels(await api.listBehaviorModels());
        toast.success(`행동 모델 ${model.version}을 삭제했습니다`);
      },
    });
  };

  const setFacility = (id: string, field: keyof ReturnType<typeof emptyFacility>, value: string) =>
    setForm((current) => (current ? { ...current, facilities: { ...current.facilities, [id]: { ...(current.facilities[id] ?? emptyFacility()), [field]: value } } } : current));

  if (loadError) return <EmptyState tone="error" icon={<CircleAlert className="et-ico" />} title="현장 검증을 열지 못했습니다" text={loadError} />;
  if (!event) return <PageSkeleton />;

  const fixed = report?.fixed ?? null;
  const again = report?.rerun ?? null;
  const series = seriesOf(fixedBatch);
  const rerunSeries = seriesOf(rerunBatch);
  const synthetic = observations.some((o) => o.method === "synthetic");
  const rerunState = report?.prediction.rerun_batch?.status;
  const rerunning = rerunState === "queued" || rerunState === "running";
  const step = !prediction ? 1 : observations.length === 0 ? 2 : 3;
  const layoutMark = (name: string) => {
    const index = event.layouts.findIndex((l) => l.name === name);
    return index === 0 ? "a" : index === 1 ? "b" : null;
  };
  const predictionNumber = (id: string) => predictions.length - predictions.findIndex((p) => p.id === id);
  const evaluated = fixed?.criteria.filter((c) => c.verdict !== "not_evaluated") ?? [];

  return (
    <div className="rs-shell">
      <header className="et-topbar">
        <Link href="/events" className="et-btn et-btn--icon" aria-label="행사 목록으로">
          <ArrowLeft className="et-ico" aria-hidden="true" />
        </Link>
        <div className="ed-title">
          <span className="et-topbar__sub">
            {event.name} · {event.venue_name}
          </span>
          <h1 className="et-topbar__title" style={{ margin: 0 }}>
            현장 검증
          </h1>
        </div>
        <span className="ed-spacer" />
        <span className="et-caption et-muted">
          행사일 {event.event_date} · {event.starts_at.slice(0, 5)}–{event.ends_at.slice(0, 5)}
        </span>
      </header>
      <nav className="vl-steps" aria-label="검증 단계">
        <ol className="et-steps">
          {["예측 고정", "현장 측정값 입력", "비교 리포트", "행동 모델 보정"].map((name, i) => (
            <li key={name} className={cx("et-step", i + 1 < step && "is-done", i + 1 === step && "is-current")} aria-current={i + 1 === step ? "step" : undefined}>
              <span className="et-step__n">{i + 1 < step ? <Check className="et-ico et-ico--sm" aria-hidden="true" /> : i + 1}</span>
              <a href={`#step-${i + 1}`}>{name}</a>
            </li>
          ))}
        </ol>
      </nav>

      <main className="vl-main">
        {synthetic && (
          <Banner tone="flag" icon={<FlaskConical className="et-ico" />} title="지금 측정값은 시뮬레이션으로 만든 합성 데이터입니다">
            검증 절차를 시험하는 용도이며 실제 정확도가 아닙니다.
          </Banner>
        )}

        <section id="step-1" className="vl-step">
          <SectionHeader eyebrow="1단계" title="예측 고정" meta="현장 측정 전에 시뮬레이션 추정을 잠가 비교 기준으로 씁니다" />
          <div className="vl-grid-freeze">
            <Card title="새로 고정">
              {batches.length === 0 ? (
                <EmptyState icon={<Lock className="et-ico" />} title="고정할 실행이 없습니다" text="배치 편집기에서 20회 시뮬레이션을 먼저 실행하세요." />
              ) : (
                <div className="et-stack">
                  <Select label="실행" value={pick} onChange={(e) => setPick(e.target.value)}>
                    {batches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {label(b)}
                      </option>
                    ))}
                  </Select>
                  <Textarea label="메모" rows={3} value={note} maxLength={500} placeholder="예: 행사 전날 최종안" onChange={(e) => setNote(e.target.value)} />
                  {!blindNow && (
                    <Banner tone="flag" icon={<History className="et-ico" />} title="지금 고정하면 사후 예측입니다">
                      행사가 시작됐거나 측정값이 이미 있습니다. 블라인드 예측과 따로 표시되고, 판정에서 구분해 보여 줍니다.
                    </Banner>
                  )}
                  <div>
                    <Button variant="primary" icon={<Lock className="et-ico" />} disabled={busy || !pick} onClick={() => void freeze()}>
                      예측 고정
                    </Button>
                  </div>
                </div>
              )}
            </Card>
            <Card title="고정 목록" meta={`${predictions.length}개 · 고정 후 수정·삭제 불가`} flush>
              {predictions.length === 0 ? (
                <EmptyState icon={<Lock className="et-ico" />} title="고정한 예측이 없습니다" text="행사 전에 비교 기준이 될 실행을 고정하세요." />
              ) : (
                <div className="et-table-wrap rs-flush">
                  <table className="et-table">
                    <thead>
                      <tr>
                        <th />
                        <th>번호</th>
                        <th>실행</th>
                        <th>배치안</th>
                        <th className="n">고정 시각</th>
                        <th>종류</th>
                        <th>메모</th>
                      </tr>
                    </thead>
                    <tbody>
                      {predictions.map((p) => {
                        const mark = layoutMark(p.batch.layout_name);
                        return (
                          <tr key={p.id} className={p.id === selected ? "is-selected" : undefined}>
                            <td>
                              <input type="radio" name="prediction" checked={p.id === selected} onChange={() => setSelected(p.id)} aria-label={`고정 #${predictionNumber(p.id)} 선택`} />
                            </td>
                            <td className="et-num">#{predictionNumber(p.id)}</td>
                            <td className="t-mono">{p.batch.id.slice(0, 8)}</td>
                            <td>
                              <span className="et-row">
                                {mark && <span className={`et-tab__mark et-tab__mark--${mark}`}>{mark.toUpperCase()}</span>}
                                {p.batch.layout_name}
                              </span>
                            </td>
                            <td className="n">{fmtDateTime(p.frozen_at)}</td>
                            <td>
                              <PredictionBadge kind={p.blind ? "blind" : "posthoc"} />
                            </td>
                            <td>{p.note || <span className="et-muted">–</span>}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </div>
        </section>

        {prediction && form && (
          <section id="step-2" className="vl-step">
            <SectionHeader
              eyebrow="2단계"
              title="현장 측정값 입력"
              meta="한 줄에 하나씩 적습니다 · 인원 수와 소요 시간 같은 집계값만"
              actions={
                <div className="et-row">
                  {savedAt && <span className="et-caption et-muted">저장 {fmtTime(new Date(savedAt))}</span>}
                  {parsed && parsed.errorCount > 0 && <Badge tone="danger">오류 {parsed.errorCount}줄</Badge>}
                  <Button variant="primary" icon={<Save className="et-ico" />} loading={busy} onClick={() => void saveActuals()}>
                    측정값 저장
                  </Button>
                </div>
              }
            />
            <div className="vl-grid3">
              <Card title="입장 기록" meta="구간별 입장 인원">
                <LineTextarea label="시작-끝, 인원" value={form.checkins} placeholder={"13:30-13:40, 25\n13:40-13:50, 40"} rows={8} errors={issues.checkins} onChange={(v) => setForm({ ...form, checkins: v })} />
              </Card>
              <Card title="시설별 측정" meta="대기 인원은 이용 중인 사람을 빼고, 5분 간격" className="vl-span2">
                <div className="vl-facilities">
                  {Object.entries(objects).map(([id, o]) => {
                    const row = form.facilities[id] ?? emptyFacility();
                    return (
                      <div key={id} className="vl-facility">
                        <div className="vl-facility__head">
                          <strong>{o.label}</strong>
                          <span className="et-caption et-muted">{o.kind === "open" ? "개방형 · 머무는 인원" : "대기열"}</span>
                        </div>
                        <LineTextarea label="대기 인원" format="시각, 인원" rows={3} value={row.queue} placeholder="14:05, 3" errors={issues[`queue:${id}`]} onChange={(v) => setFacility(id, "queue", v)} />
                        <LineTextarea label="서비스 시간 표본" format="초, 쉼표로 구분 · 20건 이상 권장" rows={2} value={row.service} placeholder="45, 60, 52" errors={issues[`service:${id}`]} onChange={(v) => setFacility(id, "service", v)} />
                        <LineTextarea label="대기 시간 표본" format="초" rows={2} value={row.wait} placeholder="120, 300" errors={issues[`wait:${id}`]} onChange={(v) => setFacility(id, "wait", v)} />
                        <div className="et-field">
                          <label className="et-label" htmlFor={`vis-${id}`}>
                            이용 인원
                          </label>
                          <div className={cx("et-num-input et-num-input--sm", issues[`visitors:${id}`] && "is-invalid")} style={{ maxWidth: 160 }}>
                            <input id={`vis-${id}`} inputMode="numeric" value={row.visitors} onChange={(e) => setFacility(id, "visitors", e.target.value)} />
                            <span className="et-num-input__unit">명</span>
                          </div>
                          {issues[`visitors:${id}`] && <span className="et-err">{issues[`visitors:${id}`][0].message}</span>}
                        </div>
                        {o.exposed != null && (
                          <div className="et-insp__pair">
                            {(
                              [
                                ["exposed", "앞을 지나며 본 인원"],
                                ["stopped", "멈춰 본 인원"],
                              ] as const
                            ).map(([field, title]) => (
                              <div className="et-field" key={field}>
                                <label className="et-label" htmlFor={`${field}-${id}`}>
                                  {title}
                                </label>
                                <div className={cx("et-num-input et-num-input--sm", issues[`${field}:${id}`] && "is-invalid")}>
                                  <input id={`${field}-${id}`} inputMode="numeric" value={row[field]} onChange={(e) => setFacility(id, field, e.target.value)} />
                                  <span className="et-num-input__unit">명</span>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </Card>
            </div>
            {(Object.keys(sessionVenues).length > 0 || Object.keys(profileLabels).length > 0) && (
              <Card title="세션·체류·일행" meta="행동 모델(타임라인·참가자 유형) 검증과 다음 행사 보정에 씁니다">
                <div className="vl-zones">
                  {Object.entries(sessionVenues).map(([id, titles]) => (
                    <LineTextarea
                      key={`session-${id}`}
                      label={`세션장 인원 · ${objects[id]?.label ?? id}`}
                      format={`${titles} · 시각, 인원 (시작 시각에 한 번 세면 착석과 비교)`}
                      rows={3}
                      value={form.sessions?.[id] ?? ""}
                      placeholder="14:00, 38"
                      errors={issues[`session:${id}`]}
                      onChange={(v) => setForm({ ...form, sessions: { ...(form.sessions ?? {}), [id]: v } })}
                    />
                  ))}
                  {[...Object.entries(profileLabels), ["all", "유형 모름"] as const].map(([id, label]) => (
                    <LineTextarea
                      key={`stay-${id}`}
                      label={`체류 시간 · ${label}`}
                      format="분, 쉼표로 구분 (입장·퇴장 시각 표본)"
                      rows={2}
                      value={form.stays?.[id] ?? ""}
                      placeholder="85, 120, 64"
                      errors={issues[`stay:${id}`]}
                      onChange={(v) => setForm({ ...form, stays: { ...(form.stays ?? {}), [id]: v } })}
                    />
                  ))}
                  <LineTextarea
                    label="일행 크기"
                    format="명, 쉼표로 구분 · 입구에서 30팀 이상"
                    rows={2}
                    value={form.groups ?? ""}
                    placeholder="2, 1, 4, 3"
                    errors={issues.groups}
                    onChange={(v) => setForm({ ...form, groups: v })}
                  />
                </div>
              </Card>
            )}
            {Object.keys(zones).length > 0 && (
              <Card title="구역별 인원" meta="시각마다 구역 안에 있던 인원 · 6곳 이상 재야 혼잡 상위 구역을 판정합니다">
                <div className="vl-zones">
                  {Object.entries(zones).map(([id, zone]) => (
                    <LineTextarea
                      key={id}
                      label={zone.label}
                      format={`${fmtNum(zone.area_m2)}㎡${zone.from_space ? " · 공간 전체" : ""} · 시각, 인원`}
                      rows={4}
                      value={form.zones[id] ?? ""}
                      placeholder="14:05, 23"
                      errors={issues[`zone:${id}`]}
                      onChange={(v) => setForm({ ...form, zones: { ...form.zones, [id]: v } })}
                    />
                  ))}
                </div>
              </Card>
            )}
          </section>
        )}

        {prediction && (
          <section id="step-3" className="vl-step">
            <SectionHeader
              eyebrow="3단계"
              title="비교 리포트"
              meta={
                <span className="et-row">
                  고정 #{predictionNumber(prediction.id)} <PredictionBadge kind={prediction.blind ? "blind" : "posthoc"} /> {prediction.batch.layout_name} · {fmtDateTime(prediction.frozen_at)} 고정
                </span>
              }
            />
            <Disclaimer inline />
            {!fixed ? (
              <Card>
                <EmptyState icon={<Sparkles className="et-ico" />} title="측정값을 저장하면 고정한 예측과 비교합니다" text="2단계에서 입장 기록, 시설별 측정, 구역별 인원 중 잰 것만 넣어도 됩니다." />
              </Card>
            ) : (
              <>
                {!prediction.blind && (
                  <Banner tone="flag" icon={<History className="et-ico" />} title="사후 예측입니다">
                    측정값을 보거나 행사가 시작된 뒤 고정했습니다. 블라인드 예측만큼 정확도를 보여 주지 못합니다.
                  </Banner>
                )}
                {fixed.warnings.length > 0 && (
                  <Banner tone="warning" title={`확인할 점 ${fixed.warnings.length}개`}>
                    <ul className="vl-list">
                      {fixed.warnings.map((w) => (
                        <li key={w}>{w}</li>
                      ))}
                    </ul>
                  </Banner>
                )}

                <Card title="기준별 판정" meta={`${evaluated.length}개 판정 · 통과 ${evaluated.filter((c) => c.verdict === "pass").length} · 미달 ${evaluated.filter((c) => c.verdict === "fail").length}`} actions={<VerdictBadge verdict={verdictOf(fixed.verdict)} />} flush>
                  <div className="et-table-wrap rs-flush">
                    <table className="et-table">
                      <thead>
                        <tr>
                          <th>기준</th>
                          <th>목표</th>
                          <th>내용</th>
                          <th className="n">고정 추정</th>
                          <th className="n">실측 입력 재실행</th>
                          <th className="n">
                            입력 오차 몫 <HelpTip label="입력 오차 몫">고정 추정의 오차에서 실측 입력 재실행의 오차를 뺀 값입니다. 재실행에도 남는 오차는 모델 오차입니다.</HelpTip>
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {fixed.criteria.map((c) => {
                          const split = report?.split.find((s) => s.key === c.key);
                          const second = again?.criteria.find((x) => x.key === c.key);
                          return (
                            <tr key={c.key}>
                              <td>{c.label}</td>
                              <td className="et-num">{c.target}</td>
                              <td className="et-caption et-muted">{c.detail}</td>
                              <td className="n">
                                <span className="vl-verdict">
                                  <span className="et-num">{criterionValue(c.key, c.value)}</span>
                                  <VerdictBadge verdict={verdictOf(c.verdict)} />
                                </span>
                              </td>
                              <td className="n">
                                {second ? (
                                  <span className="vl-verdict">
                                    <span className="et-num">{criterionValue(c.key, second.value)}</span>
                                    <VerdictBadge verdict={verdictOf(second.verdict)} />
                                  </span>
                                ) : (
                                  <span className="et-muted">–</span>
                                )}
                              </td>
                              <td className="n et-num">{split?.input_part == null ? "–" : criterionValue(c.key, split.input_part)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </Card>

                <Card
                  title="고정 추정 vs 실측 입력 재실행"
                  meta="오차를 입력 탓과 모델 탓으로 나눠 봅니다"
                  actions={
                    <div className="et-row">
                      {rerunBatch && <LinkButton href={`/simulation-batches/${rerunBatch.id}`}>재실행 결과</LinkButton>}
                      <Button size="sm" icon={<RefreshCw className="et-ico" />} loading={rerunning} disabled={busy} aria-disabled={rerunning || undefined} onClick={() => !rerunning && void rerun()}>
                        {rerunning ? "재실행 중" : again ? "실측 입력으로 다시 실행 (갱신)" : "실측 입력으로 다시 실행"}
                      </Button>
                    </div>
                  }
                  flush
                >
                  <div className="et-table-wrap rs-flush">
                    <table className="et-table">
                      <thead>
                        <tr>
                          <th />
                          <th>무엇을 넣었나</th>
                          <th className="n">포함률</th>
                          <th className="n">평균 대기 오차</th>
                          <th className="n">입장 완료 오차</th>
                          <th>뜻</th>
                        </tr>
                      </thead>
                      <tbody>
                        {[
                          { name: "고정 추정", input: "행사 전 계획(입장 분포·서비스 시간 가정)", rep: fixed, meaning: "행사 전에 알 수 있었던 정확도" },
                          { name: "실측 입력 재실행", input: "실측 입장 기록과 서비스 시간, 행동 모델은 그대로", rep: again, meaning: "입력을 맞추고도 남는 오차 = 모델 오차" },
                        ].map((row) => {
                          const c = (key: string) => row.rep?.criteria.find((x) => x.key === key)?.value;
                          return (
                            <tr key={row.name}>
                              <td>
                                <strong>{row.name}</strong>
                                {row.rep === again && rerunBatch && (
                                  <div>
                                    <RunStatus status={runStateOf(rerunBatch.status)} />
                                  </div>
                                )}
                              </td>
                              <td className="et-caption">{row.input}</td>
                              <td className="n et-num">{row.rep ? criterionValue("coverage", c("coverage")) : "–"}</td>
                              <td className="n et-num">{row.rep ? criterionValue("wait_error", c("wait_error")) : "–"}</td>
                              <td className="n et-num">{row.rep ? criterionValue("entry_complete", c("entry_complete")) : "–"}</td>
                              <td className="et-caption et-muted">{row.meaning}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </Card>

                {series && <Charts series={series} rerun={rerunSeries} objects={objects} zones={zones} observations={observations} report={fixed} />}

                <Card
                  title="순위와 시설별 비교"
                  actions={
                    <SegmentedToggle<"facility" | "zone">
                      label="순위 기준"
                      value={rankView}
                      onChange={setRankView}
                      options={[
                        { value: "facility", label: "시설" },
                        { value: "zone", label: "구역" },
                      ]}
                    />
                  }
                  flush
                >
                  {rankView === "facility" ? (
                    <div className="et-table-wrap rs-flush">
                      <table className="et-table">
                        <thead>
                          <tr>
                            <th>시설</th>
                            <th className="n">입력 서비스</th>
                            <th className="n">실측 서비스</th>
                            <th className="n">추정 대기 (P10–P90)</th>
                            <th className="n">실측 대기</th>
                            <th className="n">추정 이용 (P10–P90)</th>
                            <th className="n">실측 이용</th>
                          </tr>
                        </thead>
                        <tbody>
                          {fixed.facilities.map((f) => (
                            <tr key={f.object_id}>
                              <td>{f.label}</td>
                              <td className="n">{f.input_service_s == null ? "–" : fmtDuration(f.input_service_s)}</td>
                              <td className="n">
                                {f.actual_service_s == null ? (
                                  <span className="et-muted">측정 없음</span>
                                ) : (
                                  <>
                                    {fmtDuration(f.actual_service_s)}
                                    <span className="et-range">({f.service_samples}건)</span>
                                  </>
                                )}
                              </td>
                              <td className="n">
                                {f.predicted_wait_s ? (
                                  <>
                                    {fmtDuration(f.predicted_wait_s.mean)}
                                    <span className="et-range">
                                      ({fmtDuration(f.predicted_wait_s.p10)}–{fmtDuration(f.predicted_wait_s.p90)})
                                    </span>
                                  </>
                                ) : (
                                  "–"
                                )}
                              </td>
                              <td className="n">{f.actual_wait_s == null ? <span className="et-muted">측정 없음</span> : `${fmtDuration(f.actual_wait_s)} (${f.wait_samples}건)`}</td>
                              <td className="n">
                                {f.predicted_served ? (
                                  <>
                                    {fmtNum(f.predicted_served.mean)}명
                                    <span className="et-range">
                                      ({fmtNum(f.predicted_served.p10)}–{fmtNum(f.predicted_served.p90)})
                                    </span>
                                  </>
                                ) : (
                                  "–"
                                )}
                              </td>
                              <td className="n">{f.actual_visitors == null ? <span className="et-muted">측정 없음</span> : `${f.actual_visitors}명`}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (fixed.zones ?? []).some((z) => z.samples > 0) ? (
                    <>
                      <div className="et-table-wrap rs-flush">
                        <table className="et-table">
                          <thead>
                            <tr>
                              <th>구역</th>
                              <th className="n">측정</th>
                              <th>실측 최대</th>
                              <th>추정 최대</th>
                              <th className="n">실측 순위</th>
                              <th className="n">추정 순위</th>
                            </tr>
                          </thead>
                          <tbody>
                            {(fixed.zones ?? []).map((z) => {
                              const mismatch = z.actual_rank != null && z.predicted_rank != null && z.actual_rank <= 3 !== z.predicted_rank <= 3;
                              return (
                                <tr key={z.zone_id} className={mismatch ? "is-selected" : undefined}>
                                  <td>{z.label}</td>
                                  <td className="n">{z.samples}회</td>
                                  <td>
                                    {z.actual_peak_density_pm2 == null ? (
                                      "–"
                                    ) : (
                                      <span className="et-row">
                                        <DensityBadge level={densityLevel(z.actual_peak_density_pm2)} /> <span className="et-num">{z.actual_peak_density_pm2.toFixed(2)}명/㎡</span>
                                      </span>
                                    )}
                                  </td>
                                  <td>
                                    {z.predicted_peak_density_pm2 == null ? (
                                      "–"
                                    ) : (
                                      <span className="et-row">
                                        <DensityBadge level={densityLevel(z.predicted_peak_density_pm2)} /> <span className="et-num">{z.predicted_peak_density_pm2.toFixed(2)}명/㎡</span>
                                      </span>
                                    )}
                                  </td>
                                  <td className="n et-num">{z.actual_rank ?? "–"}</td>
                                  <td className="n">
                                    {mismatch ? <span className="et-delta et-delta--bad">{z.predicted_rank}</span> : <span className="et-num">{z.predicted_rank ?? "–"}</span>}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                      <p className="rs-legend">측정한 시각들 중 가장 붐볐던 순간의 인원을 면적으로 나눠 순위를 매깁니다. 추정은 회차 평균이라 한 번 일어난 실측보다 최댓값이 낮게 나오므로 순위만 비교하세요.</p>
                    </>
                  ) : (
                    <EmptyState icon={<Sparkles className="et-ico" />} title="구역 인원 측정값이 없습니다" text="2단계 구역별 인원에 시각마다 센 인원을 넣으면 순위를 비교합니다." />
                  )}
                </Card>

                <details className="et-card vl-points">
                  <summary>비교한 측정값 {fixed.points.length}개 보기</summary>
                  <div className="et-table-wrap rs-flush">
                    <table className="et-table et-table--dense">
                      <thead>
                        <tr>
                          <th>항목</th>
                          <th className="n">시각</th>
                          <th className="n">실측</th>
                          <th className="n">추정 (P10–P90)</th>
                          <th>판정</th>
                        </tr>
                      </thead>
                      <tbody>
                        {fixed.points.map((p, i) => (
                          <tr key={i}>
                            <td>{p.label}</td>
                            <td className="n">{p.time ?? "–"}</td>
                            <td className="n">{Math.round(p.actual * 10) / 10}</td>
                            <td className="n">
                              {Math.round(p.predicted.mean * 10) / 10}
                              <span className="et-range">
                                ({Math.round(p.predicted.p10 * 10) / 10}–{Math.round(p.predicted.p90 * 10) / 10})
                              </span>
                            </td>
                            <td>{p.trivial ? <Badge size="sm">제외 · 둘 다 0</Badge> : p.inside ? <Badge size="sm" tone="success">범위 안</Badge> : <Badge size="sm" tone="danger">범위 밖</Badge>}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
              </>
            )}
          </section>
        )}

        {prediction && (
          <section id="step-4" className="vl-step">
            <SectionHeader eyebrow="4단계" title="행동 모델 보정" meta={`측정값으로 ${event.event_type} 유형의 방문율과 서비스 시간을 정합니다`} />
            <Card
              title="보정한 행동 모델"
              meta={`${models.length}개`}
              actions={
                <Button variant="primary" size="sm" icon={<Sparkles className="et-ico" />} disabled={busy || !fixed} onClick={() => void calibrate()}>
                  이 행사로 행동 모델 보정
                </Button>
              }
              flush
            >
              {models.length === 0 ? (
                <EmptyState icon={<ShieldQuestion className="et-ico" />} title="보정한 행동 모델이 없습니다" text="리포트를 확인한 뒤 이 행사의 측정값으로 보정하세요. 보정한 모델은 같은 유형의 다음 행사부터 쓰입니다." />
              ) : (
                <div className="et-table-wrap rs-flush">
                  <table className="et-table">
                    <thead>
                      <tr>
                        <th>버전</th>
                        <th>보정한 행사</th>
                        <th>유형별 값</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {models.map((m) => (
                        <tr key={m.id}>
                          <td>
                            <div className="et-row">
                              <strong>{m.version}</strong>
                              <FlagBadge kind="unvalidated">미검증</FlagBadge>
                              {m.synthetic && <FlagBadge kind="synthetic" />}
                            </div>
                          </td>
                          <td>{m.calibrated_from_event_name ?? "–"}</td>
                          <td className="et-caption">
                            {Object.entries(m.params.types).map(([kind, t]) => (
                              <div key={kind} className="et-num">
                                {kind}: 방문율 {t.visit_probability == null ? "–" : `${Math.round(t.visit_probability * 100)}%`}, 시간{" "}
                                {t.duration_s ? ("value" in t.duration_s ? `${t.duration_s.value}초` : `${t.duration_s.min}/${t.duration_s.mode}/${t.duration_s.max}초`) : "–"} ({t.samples}건)
                              </div>
                            ))}
                            {m.params.discovery && (
                              <div className="et-num">
                                부스 깔때기: 멈춤률 {m.params.discovery.stop_rate == null ? "–" : `${Math.round(m.params.discovery.stop_rate * 100)}%`}, 본 사람 중 방문{" "}
                                {m.params.discovery.visit_given_exposure == null ? "–" : `${Math.round(m.params.discovery.visit_given_exposure * 100)}%`} ({m.params.discovery.booths}곳)
                              </div>
                            )}
                            {Object.entries(m.params.profiles ?? {}).map(([id, p]) => (
                              <div key={`profile-${id}`} className="et-num">
                                {id} 체류: {p.stay_min ? ("value" in p.stay_min ? `${p.stay_min.value}분` : `${p.stay_min.min}/${p.stay_min.mode}/${p.stay_min.max}분`) : "–"} ({p.samples}건)
                              </div>
                            ))}
                            {m.params.group_size && (
                              <div className="et-num">
                                일행 크기:{" "}
                                {Object.entries(m.params.group_size)
                                  .map(([size, share]) => `${size}명 ${Math.round(share * 100)}%`)
                                  .join(", ")}
                              </div>
                            )}
                          </td>
                          <td className="n">
                            <Button size="sm" variant="ghost" icon={<Trash2 className="et-ico" />} disabled={busy} onClick={() => void removeModel(m)}>
                              삭제
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
            <Banner tone="info">보정한 모델도 다른 행사로 검증하기 전까지 &quot;미검증&quot;으로 표시됩니다. 이미 실행한 결과는 바뀌지 않습니다.</Banner>
          </section>
        )}
      </main>
    </div>
  );
}

function Charts({
  series,
  rerun,
  objects,
  zones,
  observations,
  report,
}: {
  series: Series;
  rerun: Series | null;
  objects: Objects;
  zones: Zones;
  observations: Observation[];
  report: ValidationReport;
}) {
  const cumulative: { time: string; value: number }[] = [];
  let total = 0;
  for (const o of [...observations].filter((x) => x.kind === "checkin_count").sort((a, b) => (a.t_start ?? "").localeCompare(b.t_start ?? ""))) {
    total += o.value;
    cumulative.push({ time: o.t_end ?? "", value: total });
  }
  const measured = Object.keys(objects).filter((id) => observations.some((o) => o.kind === "queue_count" && o.target_ref === id));
  const measuredZones = Object.keys(zones).filter((id) => observations.some((o) => o.kind === "zone_count" && o.target_ref === id));
  const chart = (values: Band[], second: Band[] | null | undefined): [ChartSeries, ChartSeries | null] => [
    { origin: series.origin, step_s: series.step_s, values },
    second && rerun ? { origin: rerun.origin, step_s: rerun.step_s, values: second } : null,
  ];
  const figure = (key: string, title: string, values: Band[], second: Band[] | null | undefined, actual: { time: string; value: number }[], kind?: "queue_count" | "zone_count", ref?: string) => {
    const [first, rerunSeries] = chart(values, second);
    const scored = kind ? report.points.filter((p) => p.kind === kind && p.object_id === ref && !p.trivial) : [];
    return (
      <Card key={key} title={title} meta={kind ? `범위 안 ${scored.filter((p) => p.inside).length}/${scored.length}` : "명"}>
        <BandChart series={first} second={rerunSeries} actual={actual} unit="명" />
      </Card>
    );
  };
  return (
    <>
      <p className="vl-legend">
        <span className="vl-sw vl-sw--band" /> 고정 추정 범위·평균 {rerun && <><span className="vl-sw vl-sw--rerun" /> 실측 입력 재실행 범위</>} <span className="vl-sw vl-sw--actual" /> 실측
      </p>
      <div className="vl-charts">
        {cumulative.length > 0 && figure("entered", "누적 입장 인원", series.entered, rerun?.entered, cumulative)}
        {measured.map((id) =>
          figure(
            `q-${id}`,
            `${objects[id].label} ${objects[id].kind === "open" ? "머무는 인원" : "대기 인원"}`,
            series.queues[id] ?? [],
            rerun?.queues[id],
            observations.filter((o) => o.kind === "queue_count" && o.target_ref === id).map((o) => ({ time: o.t_start ?? "", value: o.value })),
            "queue_count",
            id,
          ),
        )}
        {measuredZones.map((id) =>
          figure(
            `z-${id}`,
            `${zones[id].label} 구역 인원`,
            series.zones?.[id] ?? [],
            rerun?.zones?.[id],
            observations.filter((o) => o.kind === "zone_count" && o.target_ref === id).map((o) => ({ time: o.t_start ?? "", value: o.value })),
            "zone_count",
            id,
          ),
        )}
      </div>
    </>
  );
}
