import type { Point } from "@/lib/api";
import type { AisleMeasurement } from "@/lib/aislePaths";

export function AisleOverlay({ points, result, label, number, editing = false }: {
  points: Point[]; result?: AisleMeasurement; label: string; number?: number; editing?: boolean;
}) {
  const { left, right, at } = result ?? {};
  return <g fill="none" strokeLinecap="round" strokeLinejoin="round" pointerEvents="none">
    <title>{label}</title>
    <polyline points={points.map(p => p.join(",")).join(" ")} stroke="#165f66"
      strokeWidth={editing ? 3 : 2} strokeDasharray="6 4" vectorEffect="non-scaling-stroke" />
    {(editing ? points : points.slice(0, 1)).map(([x, y], i) =>
      <circle key={i} cx={x} cy={y} r=".09" stroke="#165f66" fill="#fffefa" strokeWidth=".045" />)}
    {left && right && <g stroke="#a34a25" strokeWidth=".085">
      <line x1={left[0]} y1={left[1]} x2={right[0]} y2={right[1]} />
      {[left, right].map(([x,y], i) => <circle key={i} cx={x} cy={y} r=".075" fill="#a34a25" />)}
    </g>}
    {at && result?.status === "blocked" && <path stroke="#a34a25" strokeWidth=".10"
      d={`M ${at[0]-.16} ${at[1]-.16} l .32 .32 m -.32 0 l .32 -.32`} />}
    {points[0] && number != null && <text x={points[0][0]} y={-points[0][1]-.22} transform="scale(1 -1)"
      fill="#165f66" stroke="white" paintOrder="stroke" strokeWidth=".075" fontSize=".43">동선 {number}</text>}
  </g>;
}
