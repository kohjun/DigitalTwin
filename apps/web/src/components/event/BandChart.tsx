"use client";

type Band = { mean: number; p10: number; p90: number };
export type ChartSeries = { origin: string; step_s: number; values: Band[] };
export type ChartPoint = { time: string; value: number };

const WIDTH = 560;
const HEIGHT = 140;
const PAD = { left: 34, right: 10, top: 10, bottom: 22 };

function minutes(clock: string): number {
  const [h, m] = clock.split(":").map(Number);
  return h * 60 + m;
}

function clock(total: number): string {
  const m = Math.round(total) % (24 * 60);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** 예측 P10–P90 범위(면), 평균(선), 실측(점)을 시각 축에 그립니다. second는 실측 입력 재실행입니다. */
export default function BandChart({ series, second, actual, unit }: { series: ChartSeries; second?: ChartSeries | null; actual: ChartPoint[]; unit: string }) {
  const start = minutes(series.origin);
  const step = series.step_s / 60;
  const times = [...series.values.map((_, i) => start + i * step), ...actual.map((p) => minutes(p.time))];
  const t0 = Math.min(...times);
  const t1 = Math.max(...times, t0 + step);
  const top = Math.max(1, ...series.values.map((b) => b.p90), ...(second?.values.map((b) => b.p90) ?? []), ...actual.map((p) => p.value));
  const x = (t: number) => PAD.left + ((t - t0) / (t1 - t0)) * (WIDTH - PAD.left - PAD.right);
  const y = (v: number) => HEIGHT - PAD.bottom - (v / top) * (HEIGHT - PAD.top - PAD.bottom);

  function area(s: ChartSeries): string {
    const origin = minutes(s.origin);
    const upper = s.values.map((b, i) => `${x(origin + i * (s.step_s / 60))},${y(b.p90)}`);
    const lower = s.values.map((b, i) => `${x(origin + i * (s.step_s / 60))},${y(b.p10)}`).reverse();
    return [...upper, ...lower].join(" ");
  }

  function line(s: ChartSeries): string {
    const origin = minutes(s.origin);
    return s.values.map((b, i) => `${x(origin + i * (s.step_s / 60))},${y(b.mean)}`).join(" ");
  }

  const ticks = [t0, (t0 + t1) / 2, t1];
  return (
    <svg className="band-chart" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={`예측 범위와 실측 (${unit})`}>
      <line x1={PAD.left} x2={WIDTH - PAD.right} y1={y(0)} y2={y(0)} className="axis" />
      <text x={PAD.left - 6} y={y(top) + 4} className="tick" textAnchor="end">
        {Math.round(top)}
      </text>
      <text x={PAD.left - 6} y={y(0) + 4} className="tick" textAnchor="end">
        0
      </text>
      {ticks.map((t) => (
        <text key={t} x={x(t)} y={HEIGHT - 6} className="tick" textAnchor="middle">
          {clock(t)}
        </text>
      ))}
      <polygon points={area(series)} className="band fixed" />
      <polyline points={line(series)} className="mean fixed" />
      {second && (
        <>
          <polygon points={area(second)} className="band rerun" />
          <polyline points={line(second)} className="mean rerun" />
        </>
      )}
      {actual.map((p) => (
        <circle key={`${p.time}-${p.value}`} cx={x(minutes(p.time))} cy={y(p.value)} r={3.75} className="actual" />
      ))}
    </svg>
  );
}
