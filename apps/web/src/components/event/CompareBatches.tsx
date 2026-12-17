"use client";

import "./simulation-report.css";
import { ArrowLeft, ArrowLeftRight, Check, CircleAlert, Columns2, Minus, TriangleAlert, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useToast } from "@/components/feedback/Toast";
import { HelpTip } from "@/components/feedback/Tooltip";
import { ButtonLink, IconButton } from "@/components/ui/Button";
import { Badge, Delta, RangeBar } from "@/components/ui/Data";
import type { Band } from "@/components/ui/Data";
import { Banner, Disclaimer, EmptyState, PageSkeleton } from "@/components/ui/Notice";
import { Card } from "@/components/ui/Surface";
import { ApiError, api } from "@/lib/api";
import type { BatchBrief, ComparisonOut } from "@/lib/api";
import { fmtAuto, fmtDateTime, fmtDuration, fmtDurationShort, runsText } from "@/lib/format";

type Metric = { key: string; label: string; a: Band; b: Band; difference: Band; b_better_runs: number; b_worse_runs: number; pairs: number };

/** 짝지은 회차의 90% 이상에서 B가 나으면 "일관되게 낮음"로 봅니다. */
const SURE_SHARE = 0.9;

function label(batch: BatchBrief): string {
  return `${batch.layout_name} r${batch.layout_revision} · ${batch.scenario_name ?? "기본 운영"} · ${runsText(batch)} · ${fmtDateTime(batch.created_at)}`;
}

function formatter(key: string): { main: (v: number) => string; short: (v: number) => string; unit: string } {
  if (key.endsWith("_s")) return { main: fmtDuration, short: fmtDurationShort, unit: "" };
  if (key === "reneged_per_100") return { main: v => v.toFixed(2), short: v => v.toFixed(2), unit: "" };
  if (key.includes("density")) return { main: (v) => v.toFixed(2), short: (v) => v.toFixed(2), unit: "명/㎡" };
  return { main: fmtAuto, short: fmtAuto, unit: "" };
}

function signed(value: number, format: (v: number) => string): string {
  if (value === 0) return format(0);
  return `${value < 0 ? "−" : "+"}${format(Math.abs(value))}`;
}

function verdict(m: Metric) {
  if (m.pairs < 3) return <Badge>참고용 · {m.pairs}회</Badge>;
  if (m.difference.p90 < 0) {
    return m.b_better_runs >= SURE_SHARE * m.pairs ? (
      <Badge tone="success" icon={<Check className="et-ico" />}>B가 일관되게 낮음</Badge>
    ) : (
      <Badge tone="success" icon={<Check className="et-ico" />}>B가 낮음</Badge>
    );
  }
  if (m.difference.p10 > 0) return <Badge tone="danger" icon={<X className="et-ico" />}>A가 낮음</Badge>;
  if (m.difference.p10 === 0 && m.difference.p90 === 0) return <Badge icon={<Minus className="et-ico" />}>차이 없음</Badge>;
  return <Badge icon={<Minus className="et-ico" />}>판단 안 함 · 범위가 0을 걸침</Badge>;
}

function RunBar({ wins, pairs }: { wins: number; pairs: number }) {
  return (
    <span className="et-runbar" aria-hidden="true">
      {Array.from({ length: pairs }, (_, i) => (
        <i key={i} className={i < wins ? "on" : undefined} />
      ))}
    </span>
  );
}

export default function CompareBatches({ eventId }: { eventId: string }) {
  const toast = useToast();
  const [batches, setBatches] = useState<BatchBrief[] | null>(null);
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [response, setResult] = useState<ComparisonOut | null>(null);
  const result = response?.a.id === a && response.b.id === b ? response : null;
  const [error, setError] = useState<string | null>(null);
  const [listAttempt, retryList] = useState(0);
  const [compareAttempt, retryCompare] = useState(0);

  useEffect(() => {
    let active = true;
    setBatches(null);
    setResult(null);
    setError(null);
    setA("");
    setB("");
    api
      .listEventBatches(eventId)
      .then(async (rows) => {
        if (!active) return;
        const query = new URLSearchParams(window.location.search);
        const original = query.get("a");
        const candidate = query.get("b");
        for (const id of new Set([original, candidate])) {
          if (!id || rows.some(r => r.id === id)) continue;
          if (!/^[a-f0-9-]{36}$/i.test(id)) throw new Error();
          const extra = await api.getBatch(id);
          if (!active) return;
          if (extra.event_id !== eventId || extra.status !== "succeeded") throw new Error();
          rows.push(extra);
        }
        setBatches(rows);
        const first = rows.find(r => r.id === original) ?? rows[1] ?? rows[0];
        const other = rows.find(r => r.id === candidate && r.id !== first?.id) ?? rows.find(r => r.id !== first?.id);
        if (first) setA(first.id);
        if (other) setB(other.id);
      })
      .catch(() => active && setError("실행 목록을 불러오지 못했습니다."));
    return () => { active = false; };
  }, [eventId, listAttempt]);

  useEffect(() => {
    if (!a || !b || a === b) return;
    const url = new URL(window.location.href);
    url.searchParams.set("a", a);
    url.searchParams.set("b", b);
    window.history.replaceState(window.history.state, "", url);
    let active = true;
    setError(null);
    api
      .compare(a, b)
      .then((next) => active && setResult(next))
      .catch((caught: unknown) => {
        if (!active) return;
        setResult(null);
        setError(caught instanceof ApiError ? caught.message : "비교하지 못했습니다.");
      });
    return () => {
      active = false;
    };
  }, [a, b, compareAttempt]);

  const metrics = (result?.metrics ?? []) as Metric[];
  const briefA = batches?.find((x) => x.id === a);
  const briefB = batches?.find((x) => x.id === b);
  const conditions = result
    ? [
        { label: "참가자", a: `${result.participants_a ?? "–"}명`, b: `${result.participants_b ?? "–"}명`, same: result.participants_a == null || result.participants_b == null ? null : result.participants_a === result.participants_b },
        { label: "운영 인력", a: `${result.staff_a ?? "–"}명`, b: `${result.staff_b ?? "–"}명`, same: result.staff_a == null || result.staff_b == null ? null : result.staff_a === result.staff_b },
        { label: "시나리오", a: result.a.scenario_name ?? "기본 운영", b: result.b.scenario_name ?? "기본 운영", same: result.same_scenario },
        { label: "배치안", a: `${result.a.layout_name} · 리비전 ${result.a.layout_revision}`, b: `${result.b.layout_name} · 리비전 ${result.b.layout_revision}`, same: null },
        { label: "운영 설정 없는 시설", a: `${result.defaults_used_a}곳`, b: `${result.defaults_used_b}곳`, same: result.defaults_used_a === result.defaults_used_b },
        { label: "회차", a: runsText(result.a), b: runsText(result.b), same: result.a.completed_runs === result.b.completed_runs },
      ]
    : [];
  const differing = conditions.filter((c) => c.same === false);
  const highlights = metrics.filter(m => ["entry_complete_95_s","wait_mean_s","queue_peak_max","bottleneck_count"].includes(m.key));

  return (
    <div className="rs-shell sim-report">
      <header className="et-topbar">
        <Link href="/events" className="et-btn et-btn--icon" aria-label="행사 목록으로">
          <ArrowLeft className="et-ico" aria-hidden="true" />
        </Link>
        <div className="ed-title">
          <span className="et-topbar__sub">같은 시드 기준</span>
          <h1 className="et-topbar__title">
            행사 운영 비교
          </h1>
        </div>
        <span className="ed-spacer" />
        {briefA && <ButtonLink size="sm" href={`/simulation-batches/${briefA.id}`}>A 결과</ButtonLink>}
        {briefB && (
          <ButtonLink size="sm" href={`/simulation-batches/${briefB.id}`}>
            B 결과
          </ButtonLink>
        )}
      </header>
      <Disclaimer />

      <main className="cp-main">
        {error && <Banner tone="danger" icon={<CircleAlert className="et-ico" aria-hidden="true" />} action={
          <button type="button" className="et-btn et-btn--secondary" onClick={() => {
            if (batches) retryCompare(n => n + 1);
            else retryList(n => n + 1);
          }}>다시 시도</button>
        }>{error}</Banner>}
        {error && !batches && <button type="button" className="et-link" onClick={() => {
          const url = new URL(window.location.href);
          url.searchParams.delete("a");
          url.searchParams.delete("b");
          window.history.replaceState(window.history.state, "", url);
          retryList(n => n + 1);
        }}>선택을 초기화하고 목록 열기</button>}
        {batches === null && !error && <PageSkeleton rows={2} />}
        {batches && batches.length < 2 && (
          <Card>
            <EmptyState
              icon={<Columns2 className="et-ico" />}
              title="비교할 실행이 하나 더 필요합니다"
              text="배치 편집기에서 다른 배치안이나 시나리오로 시뮬레이션을 한 번 더 실행하세요."
            />
          </Card>
        )}

        {batches && batches.length >= 2 && (
          <div className="cp-picks">
            <div className="et-field">
              <label className="et-label" htmlFor="cmp-a">
                <span className="et-tab__mark et-tab__mark--a">A</span> 실행 A
              </label>
              <select id="cmp-a" className="et-select" value={a} onChange={(event) => setA(event.target.value)}>
                {batches.map((batch) => (
                  <option key={batch.id} value={batch.id} disabled={batch.id === b}>
                    {label(batch)}
                  </option>
                ))}
              </select>
            </div>
            <IconButton
              icon={<ArrowLeftRight className="et-ico" />}
              label="A와 B 바꾸기"
              onClick={() => {
                setA(b);
                setB(a);
                toast.info("A와 B를 바꿨습니다");
              }}
            />
            <div className="et-field">
              <label className="et-label" htmlFor="cmp-b">
                <span className="et-tab__mark et-tab__mark--b">B</span> 실행 B
              </label>
              <select id="cmp-b" className="et-select" value={b} onChange={(event) => setB(event.target.value)}>
                {batches.map((batch) => (
                  <option key={batch.id} value={batch.id} disabled={batch.id === a}>
                    {label(batch)}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        {result && highlights.length > 0 && (
          <section className="report-change" aria-label="주요 지표 변화">
            <h2>B안의 변화 <span>A안 대비 · 공통 {result.paired_seeds}회 평균</span></h2>
            <dl className="report-numbers">
              {highlights.map(m => {
                const f = formatter(m.key);
                return <div key={m.key}>
                  <dt>{m.label}</dt>
                  <dd>{signed(m.difference.mean, f.main)}{f.unit}</dd>
                  <dd className="report-pair">A {f.main(m.a.mean)} → B {f.main(m.b.mean)}</dd>
                </div>;
              })}
            </dl>
          </section>
        )}
        {result && (
          <Card title="운영 개선 제안" meta={`공통 ${result.paired_seeds}회 · 규칙 기반`}>
            <div className="op-advice" aria-live="polite">
              <strong>{result.advice.headline}</strong>
              <div className="cp-summary">
                {([result.a, result.b] as const).map((row, i) => (
                  <div key={row.id}>
                    <b>{i ? "B" : "A"} · {row.scenario_name ?? "기본 운영"}</b>
                    <div>참가자 {(i ? result.participants_b : result.participants_a) ?? "–"}명 · 인력 {(i ? result.staff_b : result.staff_a) ?? "–"}명</div>
                  </div>
                ))}
              </div>
              <ul>{result.advice.reasons.map((reason, i) => <li key={i}>{reason}</li>)}</ul>
              <div className="op-actions">
                <b>다음에 시험할 조건</b>
                <ul>{result.advice.actions.map((action, i) => <li key={i}>{action}</li>)}</ul>
              </div>
              {result.layout_changes.length > 0 && (
                <details open>
                  <summary>배치 변경 {result.layout_changes.length}건</summary>
                  <ul>{result.layout_changes.map((change, i) => <li key={i}>{change}</li>)}</ul>
                </details>
              )}
              <p className="et-caption et-muted">공통 회차가 3개 이상이고 주요 지표의 개선 방향이 일관될 때만 추천합니다. 인건비와 임시 창구 설치 공간은 별도로 확인하세요.</p>
            </div>
          </Card>
        )}

        {result && differing.length > 0 && (
          <Banner tone="warning" title={`두 실행의 조건이 ${differing.length}가지 다릅니다`}>
            {!result.same_scenario && "행사 조건이 달라졌습니다. 인원이나 인력 변화를 함께 확인하세요. "}
            {result.defaults_used_a !== result.defaults_used_b &&
              `운영 설정을 입력하지 않은 시설 수가 다릅니다(A ${result.defaults_used_a}곳, B ${result.defaults_used_b}곳). 입력하지 않은 시설은 대기열 없이 계산되어 대기시간 차이를 그대로 비교할 수 없습니다.`}
          </Banner>
        )}

        {result && (
          <Card title="조건" meta={differing.length ? `다른 조건 ${differing.length}개` : "확인된 조건 일치"} flush>
            <div className="et-table-wrap rs-flush" tabIndex={0} role="region" aria-label="실행 조건 비교">
              <table className="et-table et-table--compact">
                <thead>
                  <tr>
                    <th scope="col">조건</th>
                    <th scope="col" className="cp-th-a">A</th>
                    <th scope="col" className="cp-th-b">B</th>
                    <th scope="col">구분</th>
                  </tr>
                </thead>
                <tbody>
                  {conditions.map((c) => (
                    <tr key={c.label}>
                      <th scope="row">{c.label}</th>
                      <td>{c.a}</td>
                      <td>{c.b}</td>
                      <td>
                        {c.same === true && <Badge tone="success" icon={<Check className="et-ico" />}>같음</Badge>}
                        {c.same === false && <Badge tone="warning" icon={<TriangleAlert className="et-ico" />}>다름</Badge>}
                        {c.same === null && <span className="et-muted et-caption">비교 대상</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        )}

        {result && (
          <Card title="지표별 비교" meta={`같은 시드로 짝지은 ${result.paired_seeds}회 · 값이 작을수록 좋은 지표`} flush>
            <div className="et-table-wrap rs-flush cp-metrics" tabIndex={0} role="region" aria-label="운영 지표별 비교">
              <table className="et-table">
                <thead>
                  <tr>
                    <th scope="col">지표</th>
                    <th scope="col" className="n cp-th-a">A 평균<span className="cp-extra"> (P10–P90)</span></th>
                    <th scope="col" className="n cp-th-b">B 평균<span className="cp-extra"> (P10–P90)</span></th>
                    <th scope="col" className="n">차이 B−A</th>
                    <th scope="col">차이 범위 · 0 기준</th>
                    <th scope="col">
                      B가 나은 회차 <HelpTip label="B가 나은 회차">같은 시드로 짝지은 회차 가운데 B의 값이 A보다 작았던 회차 수입니다.</HelpTip>
                    </th>
                    <th scope="col">판단</th>
                  </tr>
                </thead>
                <tbody>
                  {metrics.map((m) => {
                    const f = formatter(m.key);
                    const tone = m.difference.p90 < 0 ? "good" : m.difference.p10 > 0 ? "bad" : "flat";
                    const span = Math.max(Math.abs(m.difference.p10), Math.abs(m.difference.p90), 1e-6) * 1.2;
                    return (
                      <tr key={m.key} className={tone === "bad" ? "is-selected" : undefined}>
                        <th scope="row">{m.label}</th>
                        <td className="n">
                          <span className="et-num">
                            {f.main(m.a.mean)}
                            {f.unit}
                          </span>
                          <span className="et-range">
                            ({f.short(m.a.p10)}–{f.short(m.a.p90)})
                          </span>
                        </td>
                        <td className="n">
                          <span className="et-num">
                            {f.main(m.b.mean)}
                            {f.unit}
                          </span>
                          <span className="et-range">
                            ({f.short(m.b.p10)}–{f.short(m.b.p90)})
                          </span>
                        </td>
                        <td className="n">
                          <Delta tone={tone}>{signed(m.difference.mean, f.main)}</Delta>
                          <span className="et-range et-range--block">
                            {signed(m.difference.p10, f.short)} – {signed(m.difference.p90, f.short)}
                          </span>
                        </td>
                        <td>
                          <RangeBar band={m.difference} scale={[-span, span]} zero />
                        </td>
                        <td className="cp-wins">
                          <RunBar wins={m.b_better_runs} pairs={m.pairs} />
                          <span className="et-num">
                            {m.b_better_runs}/{m.pairs}
                          </span>
                        </td>
                        <td>{verdict(m)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="rs-legend">
              B−A가 음수면 B의 값이 더 작습니다. 3회 미만은 참고용으로 표시합니다.
            </p>
          </Card>
        )}
        {result && (
          <p className="et-caption et-muted" style={{ margin: 0 }}>
            차이는 짝지은 회차별 B−A의 평균과 P10–P90입니다. 두 실행 각각의 범위를 빼서 구한 값이 아닙니다.
            {briefA && briefB && ` A: ${label(briefA)} / B: ${label(briefB)}`}
          </p>
        )}
        {result === null && a && b && !error && batches && batches.length >= 2 && <PageSkeleton rows={2} />}
      </main>
    </div>
  );
}
