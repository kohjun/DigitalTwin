"use client";

import { Play, TriangleAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useToast } from "@/components/feedback/Toast";
import { HelpTip } from "@/components/feedback/Tooltip";
import { Button, ButtonLink, LinkButton } from "@/components/ui/Button";
import { Badge, FlagBadge, Progress, RunStatus, runStateOf } from "@/components/ui/Data";
import { Checkbox, Select } from "@/components/ui/Form";
import { Banner } from "@/components/ui/Notice";
import { EventPlanForm, useEventPlan } from "./EventPlanForm";
import { ProfileEditor } from "@/components/event/ProfileEditor";
import { TimelineEditor } from "@/components/event/TimelineEditor";
import { NumberField } from "@/components/venue/Fields";
import { ApiError, api } from "@/lib/api";
import type { EventPlan, BatchOut, DemandPlan, EventOut, Floor, LayoutDoc, PrecheckReport, ScenarioIn } from "@/lib/api";
import { DESTINATION_TYPES } from "@/lib/catalog";
import { FINISHED_RUN_STATUSES, fmtNum, runsText } from "@/lib/format";

const ACTIVE = new Set(["queued", "running"]);
const POLL_MS = 2000;
const WORKER_HINT_AFTER_S = 15;
const FINISHED = FINISHED_RUN_STATUSES;

function message(caught: unknown, fallback: string): string {
  return caught instanceof ApiError ? caught.message : fallback;
}

/** 입장 인원을 바꾸면 퇴장 인원도 같은 비율로 맞춰 합계를 유지합니다. */
function withArrivalCount(doc: DemandPlan, index: number, count: number): DemandPlan {
  const arrivalBins = doc.arrival.bins.map((b, i) => (i === index ? { ...b, count } : b));
  const total = arrivalBins.reduce((sum, b) => sum + b.count, 0);
  const before = doc.departure.bins.reduce((sum, b) => sum + b.count, 0) || 1;
  const departureBins = doc.departure.bins.map((b) => ({ ...b, count: Math.floor((b.count * total) / before) }));
  departureBins[departureBins.length - 1].count += total - departureBins.reduce((sum, b) => sum + b.count, 0);
  return {
    ...doc,
    total_participants: total,
    arrival: { ...doc.arrival, source: "estimated", bins: arrivalBins },
    departure: { ...doc.departure, bins: departureBins },
  };
}

type ScenarioOption = { id: string; label: string; scenario: ScenarioIn | null; description: string };

function scenarioOptions(doc: LayoutDoc, floor: Floor): ScenarioOption[] {
  const named = (id: string, label: string, ops: ScenarioIn["ops"], description: string): ScenarioOption => ({ id, label, scenario: { name: label, ops }, description });
  const options: ScenarioOption[] = [
    {
      id: "base",
      label: "기본 운영",
      scenario: null,
      description: "선택한 행사 조건과 배치안으로 실행합니다.",
    },
    named("minus", "참가자 20% 감소", [{ op: "scale_participants", factor: 0.8 }], "도착 인원을 시간대별로 20% 줄입니다."),
    named("plus", "참가자 30% 증가", [{ op: "scale_participants", factor: 1.3 }], "도착 인원을 시간대별로 30% 늘립니다."),
    named("rush", "입장 집중 (70%가 10분 안에)", [{ op: "reshape_arrival", share: 0.7, within_minutes: 10 }], "참가자의 70%가 입장 시작 후 10분 안에 몰려 들어옵니다."),
    named("delay", "접수 처리 2배 지연", [{ op: "scale_service_time", object_type: "reception", factor: 2 }], "접수대 한 명당 처리 시간이 두 배가 됩니다."),
    named("exit", "퇴장 집중 (종료 10분 전)", [{ op: "concentrate_departure", share: 1, within_minutes: 10 }], "모든 참가자가 종료 전 10분 동안 한꺼번에 나갑니다."),
  ];
  for (const item of doc.objects ?? []) {
    if (DESTINATION_TYPES.has(item.type) && item.type !== "reception" && item.type !== "rest_area") {
      options.push(named(`hot_${item.id}`, `인기 급증: ${item.label}`, [{ op: "set_visit_probability", object_id: item.id, value: 0.95 }], `참가자의 95%가 ${item.label}에 들릅니다.`));
    }
  }
  (floor.openings ?? [])
    .filter((o) => o.kind === "door" && o.passable && !(o.roles ?? []).includes("main_entrance"))
    .forEach((door, index) => {
      options.push(named(`close_${door.id}`, `출입구 제한: 문 ${index + 1}`, [{ op: "close_opening", opening_id: door.id }], `문 ${index + 1}을 닫고 남은 문으로만 드나듭니다.`));
    });
  return options;
}

export type Simulation = ReturnType<typeof useSimulation>;

/** 편집기의 실행·사전 처리량·수요 계획 상태입니다. 섹션들이 나눠서 그립니다. */
export function useSimulation({
  enabled,
  layoutId,
  revision,
  doc,
  floor,
  demand,
  savingDemand,
  onDemand,
}: {
  enabled: boolean;
  layoutId: string;
  revision: number;
  doc: LayoutDoc | null;
  floor: Floor | null;
  demand: DemandPlan | null;
  savingDemand: boolean;
  onDemand: (next: DemandPlan) => Promise<void>;
}) {
  const toast = useToast();
  const router = useRouter();
  const [batch, setBatch] = useState<BatchOut | null>(null);
  const [precheck, setPrecheck] = useState<PrecheckReport | null>(null);
  const [scenarioId, setScenarioId] = useState("base");
  const [runCount, setRunCount] = useState("20");
  const [remaining, setRemaining] = useState<number | null>(null);
  const [usageRefresh, setUsageRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [waited, setWaited] = useState(0);
  const startedAt = useRef(0);
  const announced = useRef<string | null>(null);

  const [baseline, setBaseline] = useState<BatchOut | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const id = new URLSearchParams(window.location.search).get("baseline");
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return;
    let active = true;
    api.getBatch(id).then(row => { if (active) setBaseline(row); })
      .catch(() => { if (active) toast.error("기준안의 행사 조건을 불러오지 못했습니다."); });
    return () => { active = false; };
  }, [enabled, layoutId, toast]);
  const scenarios = useMemo(() => {
    const options = doc && floor ? scenarioOptions(doc, floor) : [];
    if (baseline?.scenario_ops?.length) {
      options.push({ id: "original", label: "기준안 시나리오", description: baseline.scenario_name ?? "기준안 조건",
        scenario: { name: "기준안 시나리오", ops: baseline.scenario_ops } });
    }
    return options;
  }, [doc, floor, baseline]);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    api
      .listBatches(layoutId)
      .then((batches) => {
        if (!active) return;
        setBatch(batches[0] ?? null);
        announced.current = batches[0]?.id ?? null;
      })
      .catch((caught) => active && toast.error(message(caught, "실행 정보를 불러오지 못했습니다.")));
    return () => {
      active = false;
    };
  }, [enabled, layoutId, toast]);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    api
      .precheck(layoutId)
      .then((report) => active && setPrecheck(report))
      .catch(() => active && setPrecheck(null));
    return () => {
      active = false;
    };
  }, [enabled, layoutId, revision, demand]);

  const batchId = batch?.id;
  const running = batch ? ACTIVE.has(batch.status) : false;
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    api.simulationUsage().then(usage => { if (active) setRemaining(usage.remaining); })
      .catch(() => { if (active) setRemaining(null); });
    return () => { active = false; };
  }, [enabled, layoutId, batchId, running, usageRefresh]);
  useEffect(() => {
    if (!batchId || !running) return;
    const timer = window.setInterval(() => {
      api
        .getBatch(batchId)
        .then((next) => {
          setBatch(next);
          setWaited(Math.round((Date.now() - startedAt.current) / 1000));
          if (!ACTIVE.has(next.status) && announced.current !== next.id) {
            announced.current = next.id;
            if (next.status === "failed") toast.error("시뮬레이션이 실패했습니다", { sub: next.runs.find((r) => r.error)?.error ?? undefined });
            else toast.success(`시뮬레이션 ${runsText(next)}를 마쳤습니다`, { action: { label: "결과 분석", onClick: () => {
              const view = new URLSearchParams(window.location.search).get("view") ?? "render";
              router.push(`/simulation-batches/${next.id}?editorView=${encodeURIComponent(view)}`);
            } } });
          }
        })
        .catch((caught) => toast.error(message(caught, "실행 상태를 확인하지 못했습니다.")));
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [batchId, running, toast, router]);

  const scenario = scenarios.find(s => s.id === scenarioId)?.scenario ?? null;
  const rehearsal = useEventPlan(layoutId, revision, demand, doc, scenario, Number(runCount));
  const { plan, preview } = rehearsal;
  // Mirror prepare_for_simulation: explicit services also qualify, while the
  // default reception and rest area have no spontaneous visits.
  const missingVisit = Boolean(doc && demand && !doc.objects.some(item => {
    if (!item.service && !DESTINATION_TYPES.has(item.type)) return false;
    if (plan) return item.type !== "reception";
    let override: number | undefined;
    for (const op of scenario?.ops ?? []) {
      if (op.op === "set_visit_probability" && op.object_id === item.id) override = op.value;
    }
    if (override !== undefined) return override > 0;
    const implicit = item.type !== "reception" && item.type !== "rest_area";
    return demand.profiles.some(profile => (profile.visit_probability?.[item.id] ?? (implicit ? 1 : 0)) > 0);
  }));
  const runScope="batch-start:"+layoutId;
  useEffect(()=>()=>toast.dismissActions(runScope),[toast,runScope,revision,scenarioId,runCount,demand,plan]);
  const run = useCallback(async () => {
    toast.dismissActions(runScope);
    if (savingDemand || (plan && !preview)) return;
    setBusy(true);
    try {
      startedAt.current = Date.now();
      setWaited(0);
      const created = await api.createBatch(layoutId, scenario, Number(runCount), plan, preview?.preview_hash);
      setBatch(created);
      if (created.reused) {
        announced.current = created.id;
        toast.info("같은 조건의 실행이 이미 있어 그 결과를 씁니다");
      } else {
        toast.info(`시뮬레이션을 시작했습니다 (최대 ${created.run_count}회)`);
      }
    } catch (caught) {
      setUsageRefresh(n => n + 1);
      if (plan) {
        if (caught instanceof ApiError && caught.status === 409) rehearsal.change(plan);
        toast.error(message(caught, "행사 조건을 확인하고 다시 실행하세요."));
        return;
      }
      toast.error(message(caught, "실행을 시작하지 못했습니다."), { action: { scope:runScope, label: "다시 시도", onClick: () => void run() } });
    } finally {
      setBusy(false);
    }
  }, [layoutId, scenario, runCount, toast, plan, preview, rehearsal, runScope, savingDemand]);

  const save = useCallback(
    async (next: DemandPlan) => {
      try {
        await onDemand(next);
        toast.success("참가자 계획을 저장했습니다");
      } catch (caught) {
        toast.error(message(caught, "계획을 저장하지 못했습니다."));
      }
    },
    [onDemand, toast],
  );

  /** 다른 경로(AI 제안 승인)로 시작한 실행을 이어서 추적합니다. */
  const adopt = useCallback((next: BatchOut) => {
    startedAt.current = Date.now();
    setWaited(0);
    setBatch(next);
  }, []);

  const finished = batch?.runs.filter((r) => FINISHED.has(r.status)).length ?? 0;
  const failed = batch?.runs.filter((r) => r.status === "failed").length ?? 0;
  const inProgress = batch?.runs.filter((r) => r.status === "running").length ?? 0;
  return { batch, baseline, setBaseline, adopt, rehearsal, missingVisit, precheck: plan ? preview?.capacity ?? null : precheck, scenarios, scenarioId, setScenarioId, run, runCount, setRunCount, remaining, busy: busy || savingDemand, savingDemand, running, finished, failed, inProgress, waited, save, stale: Boolean(batch && batch.layout_revision !== revision) };
}

export function SimulationSummary({ sim }: { sim: Simulation }) {
  if (!sim.batch) return <span>실행 전</span>;
  return <RunStatus status={runStateOf(sim.batch.status)} done={sim.finished} total={sim.batch.run_count} />;
}

export function SimulationSection({ sim, eventId, replay, editorView, onAddReception }: {
  sim: Simulation; eventId: string; replay?: (id: string) => void; editorView?: string; onAddReception?: () => void;
}) {
  const { batch } = sim;
  const trust = (batch?.trust ?? null) as { event_plan?: EventPlan; behavior_model?: { version: string } | null } | null;
  const model = trust?.behavior_model?.version ?? "유형 템플릿";
  return (
    <div className="et-stack">
      {sim.baseline?.event_id === eventId && (
        <Button size="sm" disabled={sim.busy || sim.running || sim.rehearsal.checking} onClick={() => {
          const original = sim.baseline;
          if (!original) return;
          sim.setRunCount(String(original.run_count));
          sim.setScenarioId(original.scenario_ops?.length ? "original" : "base");
          sim.rehearsal.change((original.trust as { event_plan?: EventPlan } | null)?.event_plan ?? null);
        }}>기준안 조건 불러오기 · {sim.baseline.run_count}회</Button>
      )}
      {onAddReception && !sim.running && <div className="et-stack">
        <p className="et-caption et-muted">접수를 기록하려면 배치에 접수대가 필요합니다.</p>
        <Button size="sm" disabled={sim.busy} onClick={onAddReception}>접수대 놓기</Button>
      </div>}
      <EventPlanForm state={sim.rehearsal} previous={trust?.event_plan} locked={sim.busy || sim.running}>
        <Select label="시나리오" disabled={sim.busy || sim.running || sim.rehearsal.checking} size="sm" value={sim.scenarioId} onChange={(event) => sim.setScenarioId(event.target.value)}>
          {sim.scenarios.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </Select>
      </EventPlanForm>
      <details className="run-assumptions">
        <summary>실행 기준과 한계</summary>
        <p>{sim.scenarios.find(s => s.id === sim.scenarioId)?.description}</p>
        <p>8회 이후 결과가 안정되면 일찍 종료합니다.</p>
        <p>행동 모델 · {sim.rehearsal.plan ? "유형 템플릿" : model} <FlagBadge kind="unvalidated" /></p>
      </details>
      {batch && sim.running && (
        <>
          <Progress done={sim.finished - sim.failed} failed={sim.failed} running={sim.inProgress} total={batch.run_count} />
          {batch.status === "queued" && sim.waited >= WORKER_HINT_AFTER_S && (
            <Banner tone="warning" compact>
              실행 순서를 기다리는 중입니다. 대기가 길어지면 관리자에게 문의하세요.
            </Banner>
          )}
        </>
      )}
      {batch && batch.status === "failed" && (
        <Banner tone="danger" compact title="직전 실행이 실패했습니다">
          {batch.runs.find((r) => r.error)?.error ?? ""}
        </Banner>
      )}
      {batch && sim.stale && !sim.running && (
        <Banner tone="warning" compact>
          배치가 바뀌었습니다. 최신 배치로 다시 실행하세요.
        </Banner>
      )}
      {batch && (batch.status === "succeeded" || batch.status === "degraded") && (
        <>
          <ButtonLink href={`/simulation-batches/${batch.id}${editorView ? "?editorView=" + encodeURIComponent(editorView) : ""}`}>
            {sim.stale ? "이전 배치 결과 보기" : "결과와 운영안 보기"}
          </ButtonLink>
          <details className="run-assumptions">
            <summary>재생·비교 · {batch.scenario_name ?? "기본 운영"} · {runsText(batch)}</summary>
            <div className="event-result-actions">
              {batch.representative_run_id && (replay
                ? <Button disabled={sim.stale} onClick={() => replay(batch.representative_run_id!)}>3D 재생</Button>
                : <LinkButton href={`/simulations/${batch.representative_run_id}`}>3D 재생</LinkButton>)}
              <LinkButton href={sim.baseline?.event_id === eventId
                ? `/events/${eventId}/compare?a=${sim.baseline.id}&b=${batch.id}`
                : `/events/${eventId}/compare?a=${batch.id}`}>배치안 비교</LinkButton>
              {batch.status === "succeeded" && !batch.trust?.reception_calibration && batch.scenario_name !== "실측 입력 재실행" &&
                <LinkButton href={`/events/${eventId}/validation?batch=${batch.id}&view=compare`}>이 예측으로 현장 검증</LinkButton>}
            </div>
          </details>
        </>
      )}
    </div>
  );
}

export function precheckSummary(precheck: PrecheckReport | null) {
  const facilities = precheck?.facilities ?? [];
  const over = facilities.filter((f) => f.status === "over").length;
  const warn = facilities.filter((f) => f.status === "warn").length;
  if (over) return <Badge tone="danger" icon={<TriangleAlert className="et-ico" />}>부족 {over}</Badge>;
  if (warn) return <Badge tone="warning" icon={<TriangleAlert className="et-ico" />}>주의 {warn}</Badge>;
  return facilities.length ? <Badge tone="success">여유</Badge> : null;
}

export function PrecheckSection({ precheck }: { precheck: PrecheckReport | null }) {
  const facilities = precheck?.facilities ?? [];
  if (facilities.length === 0) return <p className="et-caption et-muted">방문할 시설을 배치하면 수요와 처리 능력을 비교합니다.</p>;
  return (
    <>
      <div className="et-table-wrap">
        <table className="et-table et-table--dense">
          <thead>
            <tr>
              <th>시설</th>
              <th className="n">처리 능력</th>
              <th className="n">도착</th>
              <th className="n">
                여유 <HelpTip label="여유">1 − 도착 ÷ 처리 능력. 0% 아래면 줄이 계속 늘어납니다.</HelpTip>
              </th>
            </tr>
          </thead>
          <tbody>
            {facilities.map((f) => {
              const margin = 1 - f.rho;
              const bad = f.status !== "ok";
              return (
                <tr key={f.object_id} className={f.status === "over" ? "is-selected" : undefined}>
                  <td>{f.label}</td>
                  <td className="n">{fmtNum(f.capacity_per_h, 1)}</td>
                  <td className="n">{fmtNum(f.arrivals_per_h, 1)}</td>
                  <td className="n">
                    <span className={bad ? "et-delta et-delta--bad" : "et-num"}>
                      {bad && "↑ "}
                      {Math.round(margin * 100)}%
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="et-caption et-muted" style={{ marginTop: 8 }}>
        명/시 · 대기열 공식으로 계산한 운영 시간 평균이라 범위가 없습니다. 특정 시간에 몰리는 대기는 시뮬레이션으로 확인하세요.
      </p>
      {(precheck?.issues ?? []).map((issue, index) => (
        <div key={index} className="et-issue et-issue--warning">
          <TriangleAlert className="et-ico" aria-hidden="true" />
          <span>
            <b>{issue.code}</b> {issue.message}
          </span>
        </div>
      ))}
    </>
  );
}

export function DemandSection({ sim, demand, isDefault, doc, event }: { sim: Simulation; demand: DemandPlan | null; isDefault: boolean; doc: LayoutDoc; event?: EventOut }) {
  const [panel, setPanel] = useState<"none" | "arrival" | "types" | "timeline" | "behavior">("none");
  if (!demand) return <p className="et-caption et-muted">불러오는 중입니다.</p>;
  const profile = demand.profiles[0];
  const sessions = demand.programs ?? [];
  const breaks = demand.breaks ?? [];
  const setProfile = (patch: Partial<typeof profile>) => void sim.save({ ...demand, profiles: [{ ...profile, ...patch }, ...demand.profiles.slice(1)] });
  return (
    <div className="et-stack">
      <div className="et-row">
        <span className="et-num">
          참가자 {demand.total_participants}명 · 입장 {demand.arrival.gate_open}부터
        </span>
        {isDefault && <Badge size="sm">추정 기본값</Badge>}
        {sim.savingDemand && <span className="et-caption" role="status">참가자 계획 저장 중…</span>}
      </div>
      <div className="et-seg" role="group" aria-label="편집할 계획">
        <button type="button" className="et-seg__btn" aria-pressed={panel === "arrival"} onClick={() => setPanel(panel === "arrival" ? "none" : "arrival")}>
          입장 인원
        </button>
        <button type="button" className="et-seg__btn" aria-pressed={panel === "types"} onClick={() => setPanel(panel === "types" ? "none" : "types")}>
          참가자 유형{demand.profiles.length > 1 ? ` ${demand.profiles.length}` : ""}
        </button>
        <button type="button" className="et-seg__btn" aria-pressed={panel === "timeline"} onClick={() => setPanel(panel === "timeline" ? "none" : "timeline")}>
          타임라인{sessions.length + breaks.length > 0 ? ` ${sessions.length + breaks.length}` : ""}
        </button>
        <button type="button" className="et-seg__btn" aria-pressed={panel === "behavior"} onClick={() => setPanel(panel === "behavior" ? "none" : "behavior")}>
          참가자 행동
        </button>
      </div>
      {panel === "arrival" && (
        <div className="et-insp demand-arrivals">
          {demand.arrival.bins.map((b, index) => (
            <div key={`${b.start}-${b.end}`} style={{ display: "contents" }}>
              <div className="et-insp__k et-num">
                {b.start}–{b.end}
              </div>
              <div className="et-insp__v">
                <NumberField
                  inline
                  label={`${b.start}–${b.end} 입장 인원`}
                  unit="명"
                  min={0}
                  step={1}
                  value={b.count}
                  onCommit={(v) => {
                    if (v == null) return;
                    const next = withArrivalCount(demand, index, Math.round(v));
                    if (next.total_participants >= 1) void sim.save(next);
                  }}
                />
              </div>
            </div>
          ))}
        </div>
      )}
      {panel === "types" && <ProfileEditor demand={demand} onSave={(next) => void sim.save(next)} />}
      {panel === "timeline" && <TimelineEditor demand={demand} doc={doc} event={event} onSave={(next) => void sim.save(next)} />}
      {panel === "behavior" && (
        <>
          <div className="et-insp">
            <div className="et-insp__k">재방문</div>
            <div className="et-insp__v">
              <NumberField inline label="재방문 확률" unit="%" min={0} step={1} value={Math.round((profile.revisit_probability ?? 0) * 100)} onCommit={(v) => setProfile({ revisit_probability: Math.min(100, v ?? 0) / 100 })} />
            </div>
            <div className="et-insp__k">휴식</div>
            <div className="et-insp__v">
              <NumberField inline label="휴식 확률" unit="%" min={0} step={1} value={Math.round((profile.rest_probability ?? 0) * 100)} onCommit={(v) => setProfile({ rest_probability: Math.min(100, v ?? 0) / 100 })} />
            </div>
          </div>
          <p className="et-caption et-muted">휴식은 휴게 공간을 배치했을 때만 반영됩니다.</p>
          <Checkbox
            label="보이는 부스만 들르기 (시야 기반 발견)"
            description="부스를 미리 정해 두지 않고, 걷다가 눈에 띈 부스 앞에서 멈춰 보고 들어갈지 정합니다. 높은 부스·가벽에 가린 부스는 덜 보입니다. 방문 확률은 '눈에 띄었을 때 들를 확률'이 됩니다."
            checked={Boolean(demand.discovery?.enabled)}
            onChange={(event) =>
              void sim.save({
                ...demand,
                discovery: event.target.checked
                  ? {
                      view_range_m: 15,
                      view_angle_deg: 120,
                      stop_base: 0.8,
                      glance_min_s: 3,
                      glance_max_s: 10,
                      eye_height_m: 1.5,
                      browse_legs_min: 4,
                      browse_legs_max: 10,
                      types: ["booth", "photo_zone"],
                      source: "default",
                      ...(demand.discovery ?? {}),
                      ...{ enabled: true },
                    }
                  : null,
              })
            }
          />
          {demand.discovery?.enabled && (
            <div className="et-insp">
              <div className="et-insp__k">멈춰 보기</div>
              <div className="et-insp__v">
                <NumberField
                  inline
                  label="정면 3m 부스가 처음 보였을 때 멈춰 볼 확률"
                  unit="%"
                  min={1}
                  step={5}
                  value={Math.round(demand.discovery.stop_base * 100)}
                  onCommit={(v) => v && void sim.save({ ...demand, discovery: { ...demand.discovery!, stop_base: Math.min(100, v) / 100 } })}
                />
              </div>
              <div className="et-insp__k">시야 거리</div>
              <div className="et-insp__v">
                <NumberField
                  inline
                  label="시야 거리"
                  unit="m"
                  min={3}
                  step={1}
                  value={demand.discovery.view_range_m}
                  onCommit={(v) => v && void sim.save({ ...demand, discovery: { ...demand.discovery!, view_range_m: v } })}
                />
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export function RunFooter({ sim, blocked, locked, editing, editingReception, onAddVisit, onReviewIssues }: {
  sim: Simulation; blocked: boolean; locked: boolean; editing?: boolean; editingReception: boolean; onAddVisit: () => void; onReviewIssues: () => void;
}) {
  if (sim.missingVisit && !editing && !editingReception && !locked && !sim.running && !sim.busy) {
    return <div className="et-stack">
      <p className="et-caption" role="status">부스나 무대를 놓거나 기존 시설의 방문 확률을 높여 주세요.</p>
      <Button variant="primary" className="et-btn--block" onClick={onAddVisit}>방문 시설 배치</Button>
    </div>;
  }
  const runs = Number(sim.runCount);
  const valid = Number.isInteger(runs) && runs >= 1 && runs <= 50;
  const reason = editingReception ? "접수 설정을 저장하거나 닫아 주세요." : editing ? "배치 저장이나 미리보기를 마친 뒤 실행하세요." : locked ? "Standard 등급 공간에서만 실행할 수 있습니다. 공간의 실측 대조를 마치세요." : blocked ? "배치 오류를 해결하면 실행할 수 있습니다." : sim.rehearsal.plan && !sim.rehearsal.preview ? "행사 조건과 반복 횟수를 정한 뒤 미리보기를 눌러 주세요." : null;
  return (
    <div className="et-stack" style={{ gap: 6 }}>
      {reason && <p className="et-caption et-muted" style={{ margin: 0 }}>{reason}</p>}
      {blocked && !locked && !editing && <Button size="sm" onClick={onReviewIssues}>배치 오류 보기</Button>}
      <label className="et-label">반복 횟수 (1~50회)
        <input className="et-input et-input--sm" type="number" inputMode="numeric" min={1} max={50} step={1}
          value={sim.runCount} disabled={sim.busy || sim.running} onChange={e => sim.setRunCount(e.target.value)} />
      </label>
      {sim.remaining != null && <small>이번 달 추가 실행 가능 {sim.remaining.toLocaleString("ko-KR")}회</small>}
      <Button
        variant="primary"
        className="et-btn--block"
        icon={<Play className="et-ico" />}
        loading={sim.busy || sim.running}
        disabled={Boolean(reason) || !valid}
        aria-disabled={sim.busy || sim.running || undefined}
        onClick={() => !sim.busy && !sim.running && void sim.run()}
      >
        {sim.running && sim.batch ? `실행 중 ${sim.finished}/${sim.batch.run_count}` : valid ? `시뮬레이션 ${runs}회 실행` : "시뮬레이션 실행"}
      </Button>
    </div>
  );
}
