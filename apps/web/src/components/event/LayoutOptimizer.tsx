"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowLeft, Check, Play } from "lucide-react";
import { api, ApiError, type DesignStudy, type LayoutContext, type OptimizationSpec } from "@/lib/api";
import { designBrief } from "@/lib/designBrief";
import { Button } from "@/components/ui/Button";
import { CandidatePlan } from "./CandidatePlan";
import "./layout-optimizer.css";

const kinds = { party: "파티·네트워킹", exhibition: "전시회", wedding: "결혼식", sports: "체육 행사", festival: "축제" };
const priorities = { balanced: "균형", flow: "동선", capacity: "좌석", cost: "비용" };
const won = (v: number) => v.toLocaleString("ko-KR") + "원";
const failure = (e: unknown) => e instanceof ApiError ? e.message : "연결을 확인하고 다시 시도하세요.";
const active = (study: DesignStudy | null) => study?.options.some(o => ["queued", "running"].includes(o.status));

function defaults(context: LayoutContext): OptimizationSpec {
  const event = context.event!;
  const kind = Object.keys(kinds).find(k => k === event.event_type) as keyof typeof kinds | undefined;
  return {
    revision: context.layout.revision, priority: "balanced", seat_target: 0, budget: null,
    hourly_wage: 15000, seat_price: 3000, table_price: 10000, fixture_price: 20000,
    plan: { kind: kind ?? "party", participants: event.expected_participants, staff_count: event.staff_count,
      start: event.starts_at.slice(0, 5), end: event.ends_at.slice(0, 5) },
  };
}

export default function LayoutOptimizer({ layoutId, close, applied, onApplying }: { onApplying?:(v:boolean)=>void; layoutId: string; close?:()=>void; applied?:(id:string, spec:OptimizationSpec)=>Promise<void> }) {
  const [context, setContext] = useState<LayoutContext | null>(null);
  const [spec, setSpec] = useState<OptimizationSpec | null>(null);
  const [study, setStudy] = useState<DesignStudy | null>(null);
  const [busy, setBusy] = useState("");
  const [attempt, retry] = useState(0);
  const [error, setError] = useState("");
  const [seatingLayout, setSeatingLayout] = useState("");
  useEffect(() => {
    if (!error || !context || process.env.NODE_ENV !== "development") return;
    let live = true;
    // Only offer the chair editor for server projects with the original Blender model.
    void api.projects().then(projects => {
      if (live && projects.some(p => p.layouts.some(l => l.id === layoutId && l.joinus_studio))) {
        setSeatingLayout(layoutId);
      }
    }).catch(() => { /* Keep the original failure and retry controls available. */ });
    return () => { live = false; };
  }, [context, error, layoutId]);
  const [brief, setBrief] = useState("");
  const [note, setNote] = useState("");
  const [focus, setFocus] = useState<OptimizationSpec["priority"] | null>(null);
  const running = active(study);
  const locked = !!busy || !!running;
  const editor = `/layouts/${layoutId}`;

  useEffect(() => {
    let live = true;
    setError("");
    setContext(null);
    setStudy(null);
    setFocus(null);
    const key = new URLSearchParams(window.location.search).get("study");
    Promise.all([api.getLayout(layoutId), api.designStudy(layoutId, key || undefined)]).then(([ctx, prior]) => {
      if (!live) return;
      if (!ctx.event) return setError("행사에 연결된 배치에서 사용할 수 있습니다.");
      setContext(ctx);
      setStudy(prior);
      const requested = new URLSearchParams(window.location.search).get("priority");
      if (requested && prior?.rankings?.[requested] && Object.hasOwn(priorities, requested)) {
        setFocus(requested as OptimizationSpec["priority"]);
      }
      setSpec(prior ? { ...prior.spec, revision: ctx.layout.revision } : defaults(ctx));
    }).catch(e => { if (live) setError(failure(e)); });
    return () => { live = false; };
  }, [layoutId, attempt]);

  useEffect(() => {
    if (!study || !running || error) return;
    let live = true;
    const timer = window.setTimeout(() => {
      api.designStudy(layoutId, study.fingerprint).then(s => { if (live) setStudy(s); })
        .catch(e => { if (live) setError(failure(e)); });
    }, 2200);
    return () => { live = false; window.clearTimeout(timer); };
  }, [study, running, error, layoutId]);

  function change(patch: Partial<OptimizationSpec>) {
    if (!spec || locked) return;
    setSpec({ ...spec, priority: focus ?? spec.priority, ...patch });
    setFocus(null);
    setStudy(null);
    setNote("");
    setError("");
  }

  async function run(action: "preview" | "simulate" | "apply", id?: string) {
    if (!spec || locked) return;
    const minutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
    if (minutes(spec.plan.end) - minutes(spec.plan.start) < 10) {
      setError("같은 날에 행사 시간을 10분 이상 지정하세요.");
      return;
    }
    setBusy(action);
    setError("");
    try {
      if (action === "apply") {
        if (!id || study?.stale) return;
        onApplying?.(true);
        await api.applyDesign(layoutId, id);
        if(applied) await applied(id,study?.spec??spec);
        else window.location.assign(`${editor}?baseline=${id}`);
        return;
      }
      const next = action === "simulate" && study
        ? await api.runDesigns(layoutId, study.spec, study.fingerprint) : await api.previewDesigns(layoutId, { ...spec, priority: focus ?? spec.priority });
      setStudy(next);
      setFocus(null);
      if (!close && action === "simulate") window.history.replaceState(null, "", `?study=${next.fingerprint}`);
      document.getElementById("design-output")?.scrollIntoView({ block: "start" });
    } catch (e) {
      setError(failure(e));
    } finally {
      onApplying?.(false);
      setBusy("");
    }
  }

  const preview = study?.options[0]?.status === "preview";
  const priority = focus ?? spec?.priority ?? "balanced";
  const ranking = study?.rankings?.[priority] ?? study?.ranking;
  const weights = study?.weights?.[priority];
  function evaluate(value: OptimizationSpec["priority"]) {
    if (!study?.rankings?.[value]) return change({ priority: value });
    setFocus(value);
    if (!close) window.history.replaceState(null, "", `?study=${study.fingerprint}&priority=${value}`);
  }
  const seated = study?.options.filter(o => o.seats >= (spec?.seat_target ?? 0)) ?? [];
  const feasible = seated.filter(o => spec?.budget == null || o.cost <= spec.budget);
  const shortfall = preview && study && spec && !feasible.length
    ? seated.length
      ? `최소 ${spec.seat_target}석을 확보한 후보는 ${won(Math.min(...seated.map(o => o.cost)))}부터입니다. 예산이나 단가를 조정하세요.`
      : `현재 후보는 최대 ${Math.max(...study.options.map(o => o.seats))}석입니다. 최소 좌석이나 기존 배치를 조정하세요.`
    : "";
  const total = study ? study.repeats * study.options.length : 0;
  const progress = study?.options.reduce((n, o) => n + o.completed, 0) ?? 0;
  const plan = spec?.plan;

  return <div className="lo-shell">
    <header className="et-topbar">
      {close?<button type="button" className="et-btn et-btn--icon" aria-label="배치 편집으로" disabled={!!busy} onClick={close}><ArrowLeft size={18}/></button>:<Link href={editor} aria-label="배치 편집으로" className="et-btn et-btn--icon"><ArrowLeft size={18} /></Link>}
      <div className="ed-title">
        <span className="et-topbar__sub">{context?.event?.name ?? "행사 설계"}</span>
        <h1 className="et-topbar__title">자동 배치</h1>
      </div>
      {context && <span className="lo-rev">원본 r{context.layout.revision}</span>}
    </header>
    {!context && !error && <p role="status">도면과 저장된 설계를 확인하고 있습니다.</p>}
    {error && <div className="lo-alert" role="alert">{error} {running && <Button onClick={() => setError("")}>다시 확인</Button>}
      {seatingLayout === layoutId && context && <div>기존 가구는 보행 장애물로 묶여 있습니다.
        <Link href={`/cases/joinus/studio?from=spaces&view=event&project=${layoutId}&step=seating`}>저장된 조인어스 배치에서 의자 조정</Link>
      </div>}
      {!context && <Button onClick={() => retry(n => n + 1)}>다시 불러오기</Button>}
      {!context && !close && <Link href={editor}>편집기로 돌아가기</Link>}</div>}
    {context && spec && plan && <main className="lo-work">
      <form className="lo-form" onSubmit={e => { e.preventDefault(); if (!ranking || study?.stale) void run("preview"); }}>
        <fieldset disabled={locked}>
          <legend>행사 조건</legend>
          <label>행사 요약
            <input value={brief} onChange={e => setBrief(e.target.value)} placeholder="예) 50명 네트워킹 파티, 30석, 40만원" />
          </label>
          <Button disabled={!brief.trim() || locked} onClick={() => {
            const parsed = designBrief(brief);
            change({ plan: { ...plan, kind: parsed.kind ?? plan.kind, participants: parsed.participants ?? plan.participants },
              seat_target: parsed.seat_target ?? spec.seat_target, budget: parsed.budget ?? spec.budget });
            setNote(Object.values(parsed).some(v => v !== undefined) ? "아래에 반영된 조건을 확인하세요." : "행사 유형, 명, 석, 원 단위로 입력하세요.");
          }}>입력한 조건 반영</Button>
          {note && <small role="status">{note}</small>}
          <label>행사 유형<select aria-label="행사 유형" value={plan.kind} onChange={e => change({ plan: { ...plan, kind: e.target.value as keyof typeof kinds } })}>
            {Object.entries(kinds).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <div className="lo-pair">
            {(["participants", "staff_count"] as const).map((k, i) => <label key={k}>{i ? "운영 인력 (명)" : "참가자 (명)"}
              <input type="number" min={i ? 0 : 1} max={i ? 100 : 1000} required value={plan[k]}
                onChange={e => change({ plan: { ...plan, [k]: Number(e.target.value) } })} /></label>)}
            {(["start", "end"] as const).map((k, i) => <label key={k}>{i ? "종료" : "시작"}
              <input type="time" value={plan[k]} required onChange={e => change({ plan: { ...plan, [k]: e.target.value } })} /></label>)}
          </div>
          <label>평가 우선순위<select aria-label="평가 우선순위" value={priority} onChange={e => evaluate(e.target.value as OptimizationSpec["priority"])}>
            {Object.entries(priorities).map(([k, v]) => <option value={k} key={k}>{v}</option>)}</select></label>
          <div id="design-limits" className="lo-pair">
            <label>최소 좌석 (석)<input type="number" min="0" max={plan.participants} required value={spec.seat_target}
              onChange={e => change({ seat_target: Number(e.target.value) })} /></label>
            <label>예산 (원)<input type="number" min="0" placeholder="제한 없음" value={spec.budget ?? ""}
              onChange={e => change({ budget: e.target.value ? Number(e.target.value) : null })} /></label>
          </div>
          <details><summary>비용 가정 수정</summary>
            <div className="lo-pair">
              {(["hourly_wage", "seat_price", "table_price", "fixture_price"] as const).map((k, i) =>
                <label key={k}>{["시급", "좌석당", "테이블당", "기타 시설당"][i]} (원)
                  <input type="number" min="0" max="10000000" required value={spec[k]} onChange={e => change({ [k]: Number(e.target.value) })} />
                </label>)}
            </div>
          </details>
          <small>행사 시간의 인건비와 추가 가구 대여료만 추산합니다. 인력 0명은 기존 배정을 유지합니다.</small>
          {!ranking || study?.stale
            ? <Button type="submit" variant="primary" loading={busy === "preview"}>배치 후보 만들기</Button>
            : <small>인원이나 비용을 바꾸면 새 후보를 만들 수 있습니다.</small>}
        </fieldset>
      </form>

      <section id="design-output" aria-label="배치 후보">
        <div className="lo-intro" aria-live="polite">
          <div>
            <h2>{study?.stale ? "이전 배치의 평가 결과" : ranking?.headline ?? (running ? `모의 실행 중 · ${progress}/${total}회` : study ? `배치 후보 ${study.options.length}개` : "현재 배치 검토")}</h2>
            <p>{study?.stale ? "원본이 변경된 과거 결과입니다. 현재 배치로 다시 설계하세요."
              : running ? "다른 화면으로 이동해도 계속 실행됩니다."
              : ranking ? `공통 ${ranking.paired_seeds}회 · ${priorities[priority]} 기준 · 선택한 안은 원본의 새 판본으로 저장됩니다.`
              : shortfall || (preview ? `후보당 ${study?.repeats}회씩 별도 사본에서 실행합니다. 원본은 그대로 유지됩니다.`
              : "기존 가구를 유지하면서 출입구와 통로를 고려해 좌석을 추가합니다.")}</p>
          </div>
          {shortfall && <Button onClick={() => document.getElementById("design-limits")?.scrollIntoView({ block: "center" })}>조건 조정</Button>}
          {study && !study.stale && preview && !shortfall && <Button variant="primary" icon={<Play size={15} />} disabled={locked} loading={busy === "simulate"}
            onClick={() => run("simulate")}>전체 {total}회 실행</Button>}
        </div>
        {ranking && weights && <div className="lo-rank">
          <div role="group" aria-label="실행 결과 다시 평가">
            {(Object.keys(priorities) as Array<keyof typeof priorities>).map(k => (
              <button type="button" key={k} aria-pressed={priority === k} onClick={() => evaluate(k)}>{priorities[k]}</button>
            ))}
          </div>
          <small>추가 실행 없이 재평가 · {["대기·이탈", "통행", "밀도", "좌석", "비용"].map((k, i) => k + " " + weights[i] + "%").join(" / ")}</small>
        </div>}
        {!study && <div className="lo-base"><h3>{context.layout.name} · 현재 배치</h3>
          <CandidatePlan venue={context.venue_geometry} original={context.layout.doc} candidate={context.layout.doc} />
        </div>}
        {study && <div className="lo-options">
          {[...study.options].sort((a,b) => Number(b.id === ranking?.recommended_id) - Number(a.id === ranking?.recommended_id)).map(o => {
            const row = ranking?.rows.find(r => r.id === o.id);
            const winner = !study.stale && ranking?.recommended_id === o.id;
            const limits = [
              o.seats < spec.seat_target && `좌석 ${spec.seat_target - o.seats}석 부족`,
              spec.budget != null && o.cost > spec.budget && `예산 ${won(o.cost - spec.budget)} 초과`,
            ].filter(Boolean).join(" · ");
            return <article key={o.id} className={winner ? "lo-winner" : ""} aria-label={o.title}>
              <h3><span>{o.id}</span>{o.title}{winner && <em>추천</em>}</h3>
              <CandidatePlan venue={context.venue_geometry} original={context.layout.doc} candidate={o.layout} />
              <dl className="lo-kpi">
                <div><dt>좌석</dt><dd>{o.seats}석</dd></div>
                <div><dt>예상 비용</dt><dd>{won(o.cost)}</dd></div>
              </dl>
              <small>인건비 {won(o.labor)} · 추가 물품 {won(o.cost - o.labor)}</small>
              {preview && <p>{o.detail}</p>}
              {preview && limits && <p className="lo-warn">{limits}</p>}
              {!preview && !row && !o.error && <p>완료 {o.completed}/{study.repeats}회</p>}
              {o.error && <p className="lo-warn">{o.error}</p>}
              {row && <>
                <div className="lo-score">{row.score == null ? "평가 제외" : `${row.score.toFixed(1)}점`}</div>
                {row.wait_s != null && <dl>{[["평균 대기", row.wait_s + "초"], ["최대 밀도 평균", row.density + "명/㎡"], ["대기 이탈 평균", row.reneged + "건"]].map(([k,v]) =>
                  <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}
                {!row.eligible && row.reasons.map(r => <p key={r} className="lo-warn">{r}</p>)}
              </>}
              <div className="lo-controls">
                {o.batch_id && <Link href={`/simulation-batches/${o.batch_id}`}>실행 내역</Link>}
                {row?.eligible && o.batch_id && !study.stale && <Button disabled={locked} variant={winner ? "primary" : "secondary"}
                  onClick={() => run("apply", o.batch_id ?? undefined)} icon={<Check size={15} />}>이 안 적용</Button>}
              </div>
            </article>;
          })}
        </div>}
        <p className="lo-foot">공간 제약을 활용한 탐색과 모의 보행에 기반한 추정입니다. 실제 설치 및 법적 수용 인원은 별도로 확인하세요.</p>
      </section>
    </main>}
  </div>;
}
