"use client";

import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Select, TextInput } from "@/components/ui/Form";
import { api, ApiError, type DemandPlan, type EventPlan, type LayoutDoc, type PlanPreview, type ScenarioIn } from "@/lib/api";
import "./event-plan.css";

const kinds = { party: "기업 파티", wedding: "결혼식", exhibition: "전시회", sports: "체육대회", festival: "야외 축제" };
const openTypes = new Set(["stage", "booth", "food", "photo_zone", "rest_area"]);
const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));

export function useEventPlan(layoutId: string, revision: number, demand: DemandPlan | null,
  doc: LayoutDoc | null, scenario: ScenarioIn | null, runs: number) {
  const [plan, setPlan] = useState<EventPlan | null>(null);
  const [checked, setChecked] = useState<{ key: string; result: PlanPreview } | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const key = JSON.stringify([layoutId, revision, plan, scenario, runs]);
  const preview = checked?.key === key ? checked.result : null;
  const targets = (doc?.objects ?? []).filter(o => o.type !== "reception" &&
    (o.service ? o.service.mode === "open" : openTypes.has(o.type)));
  function change(value: EventPlan | null) {
    setChecked(null);
    setError("");
    setPlan(value);
  }
  function choose(kind: EventPlan["kind"] | "") {
    change(kind ? { participants: demand?.total_participants ?? 50, staff_count: 0,
      start: demand?.arrival.gate_open ?? "14:00", end: demand?.departure.bins.at(-1)?.end ?? "15:00",
      ...plan, kind } : null);
  }
  async function check() {
    if (!plan || checking) return;
    setChecked(null);
    setError("");
    if (minutes(plan.end) - minutes(plan.start) < 10) return setError("같은 날에 입장부터 종료까지 최소 10분을 지정하세요.");
    const { program_start: a, program_end: b } = plan;
    if ((a || b) && !(a && b && a >= plan.start && a < b && b <= plan.end))
      return setError("행사 시간 안에서 프로그램 시작과 종료를 순서대로 입력하세요.");
    if (!Number.isInteger(runs) || runs < 1 || runs > 50) return setError("반복 횟수를 1~50회로 지정하세요.");
    setChecking(true);
    try {
      const result = await api.previewBatch(layoutId, scenario, runs, plan);
      setChecked({ key, result });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "연결을 확인하고 미리보기를 다시 시도하세요.");
    } finally {
      setChecking(false);
    }
  }
  return { plan, preview, error, checking, choose, change, check, targets };
}

export function EventPlanForm({ state, previous, locked, children }: {
  children: ReactNode; state: ReturnType<typeof useEventPlan>; previous?: EventPlan; locked: boolean;
}) {
  const { plan, preview, targets, change } = state;
  const session = preview?.demand.programs[0];
  return <form className="event-plan" aria-label="행사 리허설" onSubmit={e => { e.preventDefault(); void state.check(); }}>
    <fieldset disabled={locked || state.checking}>
      <legend>행사 리허설</legend>
      <Select size="sm" name="kind" label="행사 유형" value={plan?.kind ?? ""}
        onChange={e => state.choose(e.target.value as EventPlan["kind"] | "")}>
        <option value="">저장된 운영 설정 사용</option>
        {Object.entries(kinds).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </Select>
      {previous && !plan && <Button size="sm" onClick={() => change(previous)}>직전 {kinds[previous.kind]} 조건 불러오기</Button>}
      {plan && <>
        <div className="event-plan-grid">
          {(["participants", "staff_count"] as const).map(field =>
            <TextInput key={field} size="sm" type="number" name={field} required inputMode="numeric"
              min={field === "participants" ? 1 : 0} max={field === "participants" ? 1000 : 100}
              label={field === "participants" ? "참가자 (명)" : "운영 인력 (명)"}
              value={Number.isNaN(plan[field]) ? "" : plan[field]}
              onChange={e => change({ ...plan, [field]: e.target.valueAsNumber })} />)}
          {(["start", "end"] as const).map(field =>
            <TextInput size="sm" key={field} type="time" name={field} required label={field === "start" ? "입장 시작" : "행사 종료"}
              value={plan[field]} onChange={e => change({ ...plan, [field]: e.target.value })} />)}
        </div>
        <small>인력 0명은 기존 배치를 유지합니다. 입력한 조건은 이번 실행에만 적용됩니다.</small>
        <details open={plan.program_target_id || plan.program_start ? true : undefined}>
          <summary>프로그램 장소와 시간</summary>
          <Select name="target" size="sm" label="진행 장소" value={plan.program_target_id ?? ""}
            onChange={e => change({ ...plan, program_target_id: e.target.value || null })}>
            <option value="">자동 · 무대가 없으면 자유 관람</option>
            {targets.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
          </Select>
          <div className="event-plan-grid">
            {(["program_start", "program_end"] as const).map(field =>
              <TextInput key={field} name={field} type="time" size="sm" label={field === "program_start" ? "시작 (선택)" : "종료 (선택)"}
                value={plan[field] ?? ""} onChange={e => change({ ...plan, [field]: e.target.value || null })} />)}
          </div>
          <small>두 시간을 비우면 행사 길이의 40~70% 구간에 진행합니다.</small>
        </details>
      </>}
      {children}
      {plan && <Button type="submit" loading={state.checking}>행사 미리보기</Button>}
    </fieldset>
    {state.error && <span role="alert" className="et-err">{state.error}</span>}
    {preview && <div className="event-plan-result" role="status">
      <strong>참가자 {preview.demand.total_participants}명 · 인력 {preview.staff_count}명 (안내 {preview.guide_count}명)</strong>
      <div className="event-plan-profiles">
        <span>예상 구성</span>
        {preview.demand.profiles.map(p => <span key={p.id}>{p.label || p.id} {Math.round(p.share * 100)}%</span>)}
      </div>
      {([["입장", preview.demand.arrival], ["퇴장", preview.demand.departure]] as const).map(([label, flow]) =>
        <details key={label}>
          <summary>{label} {flow.bins.map(b => b.start).sort()[0]}–{flow.bins.map(b => b.end).sort().at(-1)} · 구간별 인원</summary>
          {flow.bins.map((bin, i) => <div className="event-plan-bin" key={i}>
            <span>{bin.start}–{bin.end}</span>
            <span className="event-plan-bar" style={{ width: (100 * bin.count / preview.demand.total_participants) + "%" }} />
            <strong>{bin.count}명</strong>
          </div>)}
        </details>)}
      <div>{session ? session.title + " " + session.start + "–" + session.end + " · " +
        (targets.find(t => t.id === session.object_id)?.label ?? session.object_id) : "자유 관람 · 지정 프로그램 없음"}</div>
      <small>유형별 입퇴장 비율과 방문 성향은 추정값입니다.</small>
      {preview.capacity.issues.map((issue, i) => <div className="event-plan-warning" key={i}>{issue.message}</div>)}
    </div>}
  </form>;
}
