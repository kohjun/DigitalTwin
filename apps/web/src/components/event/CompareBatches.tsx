"use client";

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

/** 짝지은 회차의 90% 이상에서 B가 나으면 "확실히"로 봅니다. */
const SURE_SHARE = 0.9;

function label(batch: BatchBrief): string {
  return `${batch.layout_name} · ${batch.scenario_name ?? "기본 운영"} · ${runsText(batch)} · ${fmtDateTime(batch.created_at)}`;
}

function formatter(key: string): { main: (v: number) => string; short: (v: number) => string; unit: string } {
  if (key.endsWith("_s")) return { main: fmtDuration, short: fmtDurationShort, unit: "" };
  if (key.includes("density")) return { main: (v) => v.toFixed(2), short: (v) => v.toFixed(2), unit: "명/㎡" };
  return { main: fmtAuto, short: fmtAuto, unit: "" };
}

function signed(value: number, format: (v: number) => string): string {
  if (value === 0) return format(0);
  return `${value < 0 ? "−" : "+"}${format(Math.abs(value))}`;
}

function verdict(m: Metric) {
  if (m.difference.p90 < 0) {
    return m.b_better_runs >= SURE_SHARE * m.pairs ? (
      <Badge tone="success" icon={<Check className="et-ico" />}>B가 확실히 나음</Badge>
    ) : (
      <Badge tone="success" icon={<Check className="et-ico" />}>B가 나음</Badge>
    );
  }
  if (m.difference.p10 > 0) return <Badge tone="danger" icon={<X className="et-ico" />}>B가 나쁨</Badge>;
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
  const [result, setResult] = useState<ComparisonOut | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .listEventBatches(eventId)
      .then((rows) => {
        setBatches(rows);
        const first = rows[0];
        const other = rows.find((r) => r.layout_id !== first?.layout_id) ?? rows[1];
        if (other) setA(other.id);
        if (first) setB(first.id);
      })
      .catch(() => setError("실행 목록을 불러오지 못했습니다."));
  }, [eventId]);

  useEffect(() => {
    if (!a || !b) return;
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
  }, [a, b]);

  const metrics = (result?.metrics ?? []) as Metric[];
  const briefA = batches?.find((x) => x.id === a);
  const briefB = batches?.find((x) => x.id === b);
  const conditions = result
    ? [
        { label: "시나리오", a: result.a.scenario_name ?? "기본 운영", b: result.b.scenario_name ?? "기본 운영", same: result.same_scenario },
        { label: "배치안", a: `${result.a.layout_name} · 리비전 ${result.a.layout_revision}`, b: `${result.b.layout_name} · 리비전 ${result.b.layout_revision}`, same: null },
        { label: "운영 설정 없는 시설", a: `${result.defaults_used_a}곳`, b: `${result.defaults_used_b}곳`, same: result.defaults_used_a === result.defaults_used_b },
        { label: "회차", a: runsText(result.a), b: runsText(result.b), same: result.a.completed_runs === result.b.completed_runs },
      ]
    : [];
  const differing = conditions.filter((c) => c.same === false);

  return (
    <div className="rs-shell">
      <header className="et-topbar">
        <Link href="/events" className="et-btn et-btn--icon" aria-label="행사 목록으로">
          <ArrowLeft className="et-ico" aria-hidden="true" />
        </Link>
        <div className="ed-title">
          <span className="et-topbar__sub">같은 시드로 짝지은 회차 비교</span>
          <h1 className="et-topbar__title" style={{ margin: 0 }}>
            배치안 비교
          </h1>
        </div>
        <span className="ed-spacer" />
        {briefB && (
          <ButtonLink size="sm" href={`/simulation-batches/${briefB.id}`}>
            B 결과로 이동
          </ButtonLink>
        )}
      </header>
      <Disclaimer />

      <main className="cp-main">
        {error && <Banner tone="danger">{error}</Banner>}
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
                  <option key={batch.id} value={batch.id}>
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
                  <option key={batch.id} value={batch.id}>
                    {label(batch)}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        {result && differing.length > 0 && (
          <Banner tone="warning" title={`두 실행의 조건이 ${differing.length}가지 다릅니다`}>
            {!result.same_scenario && "시나리오가 달라 차이에 배치 효과와 시나리오 효과가 섞여 있습니다. "}
            {result.defaults_used_a !== result.defaults_used_b &&
              `운영 설정을 입력하지 않은 시설 수가 다릅니다(A ${result.defaults_used_a}곳, B ${result.defaults_used_b}곳). 입력하지 않은 시설은 대기열 없이 계산되어 대기시간 차이를 그대로 비교할 수 없습니다.`}
          </Banner>
        )}

        {result && (
          <Card title="조건" meta={differing.length ? `다른 조건 ${differing.length}개` : "모든 조건이 같습니다"} flush>
            <div className="et-table-wrap rs-flush">
              <table className="et-table et-table--compact">
                <thead>
                  <tr>
                    <th>조건</th>
                    <th className="cp-th-a">A</th>
                    <th className="cp-th-b">B</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {conditions.map((c) => (
                    <tr key={c.label}>
                      <td>{c.label}</td>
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
            <div className="et-table-wrap rs-flush">
              <table className="et-table">
                <thead>
                  <tr>
                    <th>지표</th>
                    <th className="n cp-th-a">A 평균 (P10–P90)</th>
                    <th className="n cp-th-b">B 평균 (P10–P90)</th>
                    <th className="n">차이 B−A</th>
                    <th>차이 범위 · 0 기준</th>
                    <th>
                      B가 나은 회차 <HelpTip label="B가 나은 회차">같은 시드로 짝지은 회차 가운데 B의 값이 A보다 작았던 회차 수입니다.</HelpTip>
                    </th>
                    <th>판단</th>
                  </tr>
                </thead>
                <tbody>
                  {metrics.map((m) => {
                    const f = formatter(m.key);
                    const tone = m.difference.p90 < 0 ? "good" : m.difference.p10 > 0 ? "bad" : "flat";
                    const span = Math.max(Math.abs(m.difference.p10), Math.abs(m.difference.p90), 1e-6) * 1.2;
                    return (
                      <tr key={m.key} className={tone === "bad" ? "is-selected" : undefined}>
                        <td>{m.label}</td>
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
              차이 범위: 0보다 왼쪽은 B가 작음(좋음), 오른쪽은 B가 큼(나쁨), 0을 걸치면 판단하지 않습니다. 짝지은 회차의 90% 이상에서 B가 나으면 &quot;확실히&quot;로 표시합니다.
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
        {error && batches && batches.length >= 2 && (
          <EmptyState tone="error" icon={<CircleAlert className="et-ico" />} title="비교하지 못했습니다" text={error} />
        )}
      </main>
    </div>
  );
}
