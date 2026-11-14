"use client";

import { ArrowDown, ArrowUp, Check, Circle, CircleAlert, FlaskConical, History, Lock, Minus, ShieldQuestion, X } from "lucide-react";
import type { ReactNode } from "react";
import { cx } from "@/components/ui/Button";
import { fmtAuto } from "@/lib/format";

export type Band = { mean: number; p10: number; p90: number };

/** 결과 수치는 늘 이걸로 그립니다. 범위가 빠지지 않게 band 전체를 받습니다. */
export function Metric({
  band,
  unit = "",
  format = fmtAuto,
  rangeFormat,
  tone,
  block,
}: {
  band?: Band | null;
  unit?: string;
  format?: (value: number) => string;
  rangeFormat?: (value: number) => string;
  tone?: "good" | "bad" | "flat";
  block?: boolean;
}) {
  if (!band) return <span className="et-muted">–</span>;
  const range = rangeFormat ?? format;
  const main = (
    <span className={cx("et-num", tone && `et-delta et-delta--${tone}`)}>
      {tone === "bad" && <ArrowUp className="et-ico et-ico--sm" aria-hidden="true" />}
      {tone === "good" && <ArrowDown className="et-ico et-ico--sm" aria-hidden="true" />}
      {format(band.mean)}
      {unit}
    </span>
  );
  return (
    <>
      {main}
      <span className={cx("et-range", block && "et-range--block")}>
        ({range(band.p10)}–{range(band.p90)})
      </span>
    </>
  );
}

/** 범위 미니 막대: 범위 면과 평균 선. scale은 [최소, 최대]. */
export function RangeBar({ band, scale, zero }: { band: Band; scale: [number, number]; zero?: boolean }) {
  const [lo, hi] = scale;
  const span = hi - lo || 1;
  const x = (v: number) => `${Math.min(100, Math.max(0, ((v - lo) / span) * 100))}%`;
  const crosses = zero && band.p10 < 0 && band.p90 > 0;
  return (
    <span className={cx("et-rangebar", crosses && "is-flat", zero && (band.p90 < 0 ? "is-good" : band.p10 > 0 ? "is-bad" : ""))} aria-hidden="true">
      {zero && <i className="et-rangebar__zero" style={{ left: x(0) }} />}
      <i className="et-rangebar__band" style={{ left: x(band.p10), width: `calc(${x(band.p90)} - ${x(band.p10)})` }} />
      <i className="et-rangebar__mean" style={{ left: x(band.mean) }} />
    </span>
  );
}

type Tone = "neutral" | "success" | "warning" | "danger" | "info" | "brand" | "flag";

export function Badge({ tone = "neutral", icon, size = "md", children, title }: { tone?: Tone; icon?: ReactNode; size?: "sm" | "md"; children: ReactNode; title?: string }) {
  return (
    <span className={cx("et-badge", `et-badge--${tone}`, size === "sm" && "et-badge--sm")} title={title}>
      {icon}
      {children}
    </span>
  );
}

export function VerdictBadge({ verdict }: { verdict: "pass" | "fail" | "na" | "not_evaluated" }) {
  if (verdict === "pass") return <Badge tone="success" icon={<Check className="et-ico" />}>통과</Badge>;
  if (verdict === "fail") return <Badge tone="danger" icon={<X className="et-ico" />}>미달</Badge>;
  return <Badge icon={<Minus className="et-ico" />}>판정 안 함</Badge>;
}

export function PredictionBadge({ kind }: { kind: "blind" | "posthoc" }) {
  return kind === "blind" ? (
    <Badge tone="brand" icon={<Lock className="et-ico" />}>
      블라인드 예측
    </Badge>
  ) : (
    <Badge tone="flag" icon={<History className="et-ico" />}>
      사후 예측
    </Badge>
  );
}

const FLAG_TEXT = { synthetic: "합성 데이터", posthoc: "사후 예측", unvalidated: "미검증 모델" } as const;

export function FlagBadge({ kind, children }: { kind: keyof typeof FLAG_TEXT; children?: ReactNode }) {
  const Icon = kind === "synthetic" ? FlaskConical : kind === "posthoc" ? History : ShieldQuestion;
  return (
    <Badge tone="flag" icon={<Icon className="et-ico" />}>
      {children ?? FLAG_TEXT[kind]}
    </Badge>
  );
}

export const DENSITY_NAMES = ["여유", "보통", "혼잡", "매우 혼잡", "위험"] as const;
const DENSITY_LIMITS = [0.5, 1, 2, 4];

/** 혼잡 등급 1–5. 경계값은 재생 화면과 같게 "기준 미만이면 그 등급"입니다. */
export function densityLevel(value: number): 1 | 2 | 3 | 4 | 5 {
  const index = DENSITY_LIMITS.findIndex((limit) => value < limit);
  return (index === -1 ? 5 : index + 1) as 1 | 2 | 3 | 4 | 5;
}

export function DensityBadge({ level }: { level: 1 | 2 | 3 | 4 | 5 }) {
  return (
    <span className={cx("et-dens", `et-dens--${level}`)}>
      <span className="et-dens__lv" aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
        <i />
      </span>
      {DENSITY_NAMES[level - 1]}
      <span className="et-sr">(등급 {level}/5)</span>
    </span>
  );
}

export type RunState = "queued" | "running" | "done" | "failed";

export function runStateOf(status: string): RunState {
  if (status === "succeeded" || status === "degraded") return "done";
  if (status === "failed" || status === "cancelled") return "failed";
  return status === "running" ? "running" : "queued";
}

export function RunStatus({ status, done, total }: { status: RunState; done?: number; total?: number }) {
  const counts = total ? ` ${done ?? 0}/${total}` : "";
  const icon =
    status === "running" ? (
      <span className="et-spinner" aria-hidden="true" />
    ) : status === "done" ? (
      <Check className="et-ico et-ico--sm" aria-hidden="true" />
    ) : status === "failed" ? (
      <CircleAlert className="et-ico et-ico--sm" aria-hidden="true" />
    ) : (
      <Circle className="et-ico et-ico--sm" aria-hidden="true" />
    );
  const text = { queued: "대기", running: "실행 중", done: "완료", failed: "실패" }[status];
  return (
    <span className={cx("et-status", `et-status--${status}`)}>
      {icon}
      {text}
      {counts && <span className="et-num">{counts}</span>}
    </span>
  );
}

export function Progress({ done, total, failed = 0, running = 0, note, label }: { done: number; total: number; failed?: number; running?: number; note?: ReactNode; label?: ReactNode }) {
  const cells = Array.from({ length: total }, (_, i) => (i < done ? "done" : i < done + failed ? "fail" : i < done + failed + running ? "run" : ""));
  return (
    <div className="et-progress" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
      <div className="et-progress__row">
        <span className="et-progress__count">{label ?? `${done}/${total}회 완료`}</span>
        {note && <span className="et-muted">{note}</span>}
      </div>
      <div className="et-progress__track et-progress__track--seg">
        {cells.map((state, i) => (
          <i key={i} className={state || undefined} />
        ))}
      </div>
    </div>
  );
}

/** 좋음/나쁨을 화살표와 굵기로 함께 보여 줍니다. */
export function Delta({ tone, children }: { tone: "good" | "bad" | "flat"; children: ReactNode }) {
  return (
    <span className={cx("et-delta", `et-delta--${tone}`)}>
      {tone === "good" && <ArrowDown className="et-ico et-ico--sm" aria-hidden="true" />}
      {tone === "bad" && <ArrowUp className="et-ico et-ico--sm" aria-hidden="true" />}
      {children}
    </span>
  );
}
