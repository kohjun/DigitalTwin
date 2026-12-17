"use client";

import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { api, ApiError, type ProposalOption, type ReviewInput, type ReviewReceipt, type SharedView, type TeamReview } from "@/lib/api";
import { MeasuredPlan } from "@/components/venue/MeasuredPlan";
import { AisleOverlay } from "@/components/venue/AisleOverlay";
import { SightlineOverlay } from "@/components/venue/SightlineReport";
import { optionLabel } from "./ProposalComparison";
import "./design-review.css";

const decisions = { approved: "배치 확정", changes_requested: "수정 요청" } as const;

export function Receipt({ receipt, revision, floorCount = 1, comparison }: {
  receipt: ReviewReceipt; revision: number; floorCount?: number; comparison?: SharedView["comparison"];
}) {
  const selected = receipt.option && comparison?.[receipt.option];
  const scope = selected && receipt.option ? `${optionLabel(receipt.option)} · ${selected.name} r${selected.revision}`
    : floorCount > 1 ? `${floorCount}개 층` : `r${revision}`;
  return <p className="review-receipt" role="status"><strong>{scope} · {decisions[receipt.decision]} 접수</strong>
    <time dateTime={receipt.submitted_at}>{new Date(receipt.submitted_at).toLocaleString("ko-KR")}</time></p>;
}

export function CustomerReview({ token, design, option, onReceipt, onSubmitting }: {
  token?: string; design: SharedView; option?: ProposalOption; onReceipt: (value: ReviewReceipt) => void; onSubmitting: (value: boolean) => void;
}) {
  const id = useId();
  const [decision, setDecision] = useState<ReviewInput["decision"] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submission = useRef<{ fields: string; id: string } | null>(null);
  const pending = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const floors = [design, ...(design.building?.additional_floors ?? [])];
  const [floorId, setFloorId] = useState(design.floor?.id);
  const plan = floors.find(f => f.floor?.id === floorId) ?? design;
  const layout = { name: plan.name, doc: plan.layout, report: plan.report };

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token || !decision || pending.current) return;
    const form = event.currentTarget;
    const nameInput = form.elements.namedItem("reviewer") as HTMLInputElement;
    const noteInput = form.elements.namedItem("note") as HTMLTextAreaElement;
    const reviewer = nameInput.value.trim(), note = noteInput.value.trim();
    if (!reviewer || (decision === "changes_requested" && !note)) {
      const input = !reviewer ? nameInput : noteInput;
      input.setCustomValidity(!reviewer ? "이름 또는 담당팀을 입력하세요." : "수정할 내용을 입력하세요.");
      input.reportValidity();
      return;
    }
    pending.current = true;
    onSubmitting(true);
    setBusy(true); setError("");
    try {
      const fields = JSON.stringify([option, decision, reviewer, note]);
      if (submission.current?.fields !== fields) submission.current = { fields, id: crypto.randomUUID() };
      const receipt = await api.submitReview(token, { option, decision, reviewer, note, submission_id: submission.current.id });
      onReceipt(receipt);
      heading.current?.focus();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        try {
          const latest = await api.sharedView(token, option);
          if (latest.receipt) { onReceipt(latest.receipt); heading.current?.focus(); return; }
        } catch (refreshError) { setError(refreshError instanceof Error ? refreshError.message : "접수 내역을 열 수 없습니다."); return; }
      }
      setError(e instanceof Error ? e.message : "검토 결과를 보내지 못했습니다. 다시 시도하세요.");
    } finally {
      pending.current = false;
      onSubmitting(false);
      setBusy(false);
    }
  }

  return <article className="customer-review">
    <header><h1 ref={heading} tabIndex={-1}>배치안 검토</h1>
      <p>{option && design.comparison ? `${optionLabel(option)} · ${design.comparison[option].name} r${design.revision}` : design.building?.venue_name ?? `${design.name} · r${design.revision}`}</p></header>
    {design.building && <section className="review-floor-scope"><h2>함께 검토하는 층</h2><ul>{floors.map(f =>
      <li key={f.floor?.id}>{f.floor?.name} · {f.name} r{f.revision}</li>)}</ul><p>검토 결과는 위 {floors.length}개 층의 배치안 전체에 적용됩니다.</p>
      <label className="shared-floor-choice" htmlFor={id+"-floor"}>검토 도면 층
        <select id={id+"-floor"} value={plan.floor?.id} onChange={event => setFloorId(event.target.value)}>
          {floors.map(f => <option key={f.floor?.id} value={f.floor?.id}>{f.floor?.name} · r{f.revision}</option>)}
        </select></label></section>}
    <div className="customer-review-grid">
      {plan.floor && layout.report && <MeasuredPlan floor={plan.floor} layout={{ ...layout, report: layout.report }}
        showPathKey={Boolean(plan.layout.aisle_paths?.length)}>
        <SightlineOverlay results={plan.report?.sightlines} />
        {plan.layout.aisle_paths?.map((path, i) => <AisleOverlay key={path.id} points={path.points} label={path.label} number={i + 1}
          result={plan.report?.aisle_paths?.find(row => row.id === path.id)} />)}
      </MeasuredPlan>}
      {design.receipt ? <Receipt receipt={design.receipt} revision={design.revision} floorCount={floors.length} comparison={design.comparison} /> :
        <form aria-label="배치안 검토 결과" method="post" onSubmit={send}>
          <fieldset disabled={busy}><legend>{option ? `${optionLabel(option)}으로 진행할까요?` : "이 배치로 진행할까요?"}</legend>
            {(Object.keys(decisions) as (keyof typeof decisions)[]).map(value => <div className="review-choice" key={value}>
              <input type="radio" required name="decision" id={id+value} value={value} checked={decision === value}
                onChange={() => {
                  setDecision(value);
                  const note = document.getElementById(id+"-note") as HTMLTextAreaElement;
                  note.setCustomValidity("");
                }} /><label htmlFor={id+value}>{decisions[value]}</label>
            </div>)}
            <label className="review-label" htmlFor={id+"-name"}>이름 또는 담당팀 (필수)</label>
            <input id={id+"-name"} name="reviewer" type="text" autoComplete="name" required maxLength={80}
              onInput={event => event.currentTarget.setCustomValidity("")} />
            <label className="review-label" htmlFor={id+"-note"}>{decision === "changes_requested" ? "수정할 내용 (필수)" : "전달할 내용 (선택)"}</label>
            <textarea id={id+"-note"} name="note" rows={3} maxLength={1200} required={decision === "changes_requested"}
              onInput={event => event.currentTarget.setCustomValidity("")} />
          </fieldset>
          <p className="review-help">{token ? "이름과 의견은 공간을 공유한 팀에 전달됩니다. 이 링크로는 한 번 제출할 수 있습니다." : "고객은 발행된 검토 링크에서 의견을 보낼 수 있습니다."}</p>
          {error && <p role="alert">{error}</p>}
          <button type="submit" disabled={busy || !token}>{busy ? "보내는 중…" : `${option ? optionLabel(option) + " " : ""}검토 결과 보내기`}</button>
        </form>}
    </div>
  </article>;
}

function useReviewRows<T>(load: (() => Promise<T[]>) | null) {
  const [result, setResult] = useState<{ source: typeof load; generation: number; rows: T[] | null; error: string } | null>(null);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === "visible") setReload(n => n + 1); };
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, []);
  useEffect(() => {
    if (!load) return;
    let active = true;
    load().then(rows => { if (active) setResult({ source: load, generation: reload, rows, error: "" }); })
      .catch((e: Error) => { if (active) setResult({ source: load, generation: reload, rows: null, error: e.message }); });
    return () => { active = false; };
  }, [load, reload]);
  const current = result?.source === load ? result : null;
  const settled = current?.generation === reload;
  return { rows: current?.rows ?? null, error: settled ? current.error : "", ready: settled && current.rows !== null,
    refresh: () => setReload(n => n + 1) };
}

export function useRevisionReviews(layout?: { id: string; revision: number } | null) {
  const id = layout?.id, revision = layout?.revision;
  const load = useMemo(() => id && revision != null ? () => api.revisionReviews(id, revision) : null, [id, revision]);
  return useReviewRows<TeamReview>(load);
}

export function ReviewHistory({ revision, history, canBook, linkable = false }: { revision: number; history: ReturnType<typeof useRevisionReviews>; canBook: boolean; linkable?: boolean }) {
  const { rows, error, refresh } = history;
  return <section className="review-history" aria-label={`r${revision} 고객 검토 기록`}>
    <header><h3>고객 검토 기록 <small>r{revision}</small></h3><button type="button" className="et-link" onClick={refresh}>새로 확인</button></header>
    {error && <p role="alert">{error}</p>}
    <div aria-live="polite">{rows?.length ? <ul>{rows.map(row => <li key={row.share_id}
      id={linkable ? `customer-review-${row.share_id}` : undefined} tabIndex={linkable ? -1 : undefined}>
      <strong>{row.option && `${row.option.toUpperCase()}안 · `}{decisions[row.decision]}</strong> · <span>{row.reviewer}</span>
      <time dateTime={row.submitted_at}>{new Date(row.submitted_at).toLocaleString("ko-KR")}</time>
      {row.note && <p>{row.note}</p>}
      {row.option && row.compared?.length === 2 && <ul className="review-offers" aria-label="고객에게 제안한 두 배치안">{row.compared.map((f, index) => {
        const option = index === 0 ? "A" : "B";
        const chosen = row.option === option.toLowerCase();
        return <li key={option}><strong>{option}안{chosen && " · 고객 선택"}</strong>{" "}
          <Link href={`/layouts/${f.layout_id}/compare?revision=${f.revision}#installation-sheet`}>{f.floor_name} · {f.layout_name} r{f.revision}</Link></li>;
      })}</ul>}
      {canBook && row.decision === "approved" && <Link className="review-booking" href={`/events?approved=${row.share_id}`}>이 확정안으로 다음 예약</Link>}
      {(row.scope?.length ?? 0) > (row.option ? 1 : 0) && <ul aria-label={row.option ? "두 안의 공통 층" : "검토한 층별 리비전"}>{row.scope?.slice(row.option ? 1 : 0).map(f => <li key={f.floor_id}>
        {row.option && "공통 층 · "}<Link href={`/layouts/${f.layout_id}/compare?revision=${f.revision}#installation-sheet`}>{f.floor_name} · {f.layout_name} r{f.revision}</Link>
      </li>)}</ul>}
    </li>)}</ul> : <p>{rows ? "이 버전에 접수된 응답이 없습니다." : error ? "" : "검토 기록을 여는 중…"}</p>}</div>
  </section>;
}

export function RecentReviews({ canBook = false }: { canBook?: boolean }) {
  const { rows, error, refresh } = useReviewRows(api.recentReviews);
  if (!error && !rows?.length) return null;
  return <section className="recent-reviews" aria-label="최근 고객 응답"><header><h2>최근 고객 응답</h2>
    <button type="button" className="et-link" onClick={refresh}>새로 확인</button></header>
    {error && <p role="alert">{error}</p>}
    <ul>{rows?.map(row => <li key={row.share_id}>
      <span className="review-decision" data-decision={row.decision}>{decisions[row.decision]}</span>
      <div><Link href={`/layouts/${row.layout_id}/compare?revision=${row.revision}#customer-reviews`}>
        {row.option && `${row.option.toUpperCase()}안 선택 · `}{row.venue_name} · {row.scope?.[0] && `${row.scope[0].floor_name} · `}{row.layout_name} r{row.revision}</Link>
        <small>{row.reviewer} · {new Date(row.submitted_at).toLocaleString("ko-KR")}</small>
        <Link className="review-installation" href={`/layouts/${row.layout_id}/compare?revision=${row.revision}#installation-sheet`}>
          선택한 버전 설치 자료</Link>
        {canBook && row.decision === "approved" && <Link className="review-booking" href={`/events?approved=${row.share_id}`}>이 확정안으로 다음 예약</Link>}</div>
    </li>)}</ul>
  </section>;
}
