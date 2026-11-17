"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { HelpTip } from "@/components/feedback/Tooltip";
import { Card } from "@/components/ui/Surface";
import { DensityBadge, Metric, densityLevel } from "@/components/ui/Data";
import type { Band } from "@/components/ui/Data";
import { SegmentedToggle } from "@/components/ui/Toggle";
import { api } from "@/lib/api";
import type { LayoutContext } from "@/lib/api";
import { fmtNum } from "@/lib/format";

export type SlotAgg = {
  key: string;
  label: string;
  kind: string;
  start: string;
  end: string;
  peak: Band;
  crowded_cells: Band;
  /** [x, y, 평균, P90] 칸 번호와 회차 사이 최대 밀도 */
  cells: [number, number, number, number][];
};
export type SlotMaps = { origin: [number, number]; cell_m: number; nx: number; ny: number; slots: SlotAgg[] };

const KIND_ORDER: Record<string, number> = { arrival: 0, gather: 1, break: 2, after: 3, departure: 4 };
const LEVEL_NAMES = ["여유", "보통", "붐빔", "매우 붐빔", "위험"];
const PX_PER_M = 14;

type Value = "mean" | "p90";

/**
 * 시간대별 혼잡 지도(docs/05 B1): 세션 집결·종료 직후·휴식·도착 피크·퇴장 피크마다 공간 위에 칸별 최대 밀도를 칠합니다.
 * 4·5등급은 색과 함께 빗금·굵은 테두리로 구분해 색만으로 상태를 나타내지 않습니다.
 */
export function SlotMap({ maps, layoutId }: { maps: SlotMaps; layoutId: string }) {
  const [context, setContext] = useState<LayoutContext | null>(null);
  const [slotKey, setSlotKey] = useState<string>("");
  const [value, setValue] = useState<Value>("p90");
  const hatch4 = useId();
  const hatch5 = useId();

  useEffect(() => {
    let active = true;
    api
      .getLayout(layoutId)
      .then((next) => active && setContext(next))
      .catch(() => active && setContext(null));
    return () => {
      active = false;
    };
  }, [layoutId]);

  const slots = useMemo(() => [...maps.slots].sort((a, b) => a.start.localeCompare(b.start) || (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9)), [maps.slots]);
  const slot = slots.find((s) => s.key === slotKey) ?? slots.reduce((best, s) => (s.peak.mean > best.peak.mean ? s : best), slots[0]);

  const space = context?.venue_geometry.floors[0];
  const bounds = useMemo(() => {
    const points = (space?.spaces ?? []).flatMap((s) => s.boundary as [number, number][]);
    if (points.length === 0) return [maps.origin[0], maps.origin[1], maps.origin[0] + maps.nx * maps.cell_m, maps.origin[1] + maps.ny * maps.cell_m] as const;
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as const;
  }, [space, maps]);
  const [x0, y0, x1, y1] = bounds;
  const width = (x1 - x0) * PX_PER_M;
  const height = (y1 - y0) * PX_PER_M;
  const sx = (x: number) => (x - x0) * PX_PER_M;
  const sy = (y: number) => (y1 - y) * PX_PER_M; // 평면의 y는 위쪽이 큽니다.
  const index = value === "p90" ? 3 : 2;
  const top = slot ? [...slot.cells].sort((a, b) => b[index] - a[index]).slice(0, 3) : [];

  if (!slot) return null;
  const peakLevel = densityLevel(slot.peak.mean);
  return (
    <Card title="시간대별 혼잡 지도" meta={`칸별 최대 밀도 · 1m 칸 · 회차 사이 ${value === "p90" ? "P90" : "평균"}`} flush>
      <div className="sm-controls">
        <SegmentedToggle
          label="시간대"
          value={slot.key}
          onChange={setSlotKey}
          options={slots.map((s) => ({ value: s.key, label: `${s.label} ${s.start}` }))}
        />
        <SegmentedToggle
          label="표시 값"
          value={value}
          onChange={setValue}
          options={[
            { value: "p90", label: "붐빈 경우 (P90)" },
            { value: "mean", label: "평균" },
          ]}
        />
      </div>
      <div className="sm-body">
        <svg className="sm-svg" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${slot.label} ${slot.start}–${slot.end} 혼잡 지도`} style={{ aspectRatio: `${width} / ${height}` }}>
          <defs>
            <pattern id={hatch4} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="6" height="6" className="sm-d4" />
              <rect width="3" height="6" className="sm-d4h" />
            </pattern>
            <pattern id={hatch5} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="6" height="6" className="sm-d5" />
              <rect width="3" height="6" className="sm-d5h" />
            </pattern>
          </defs>
          {(space?.spaces ?? []).map((s) => (
            <polygon key={s.id} className="sm-space" points={(s.boundary as [number, number][]).map((p) => `${sx(p[0])},${sy(p[1])}`).join(" ")} />
          ))}
          {slot.cells.map(([x, y, mean, p90]) => {
            const level = densityLevel(value === "p90" ? p90 : mean);
            const px = sx(maps.origin[0] + x * maps.cell_m);
            const py = sy(maps.origin[1] + (y + 1) * maps.cell_m);
            const fill = level === 4 ? `url(#${hatch4})` : level === 5 ? `url(#${hatch5})` : undefined;
            return <rect key={`${x}-${y}`} x={px} y={py} width={maps.cell_m * PX_PER_M} height={maps.cell_m * PX_PER_M} className={`sm-cell sm-l${level}`} fill={fill} />;
          })}
          {(context?.layout.doc.objects ?? []).map((o) => {
            const f = o.footprint as { shape: string; center: [number, number]; size?: [number, number]; rotation_deg?: number };
            if (f.shape !== "rect" || !f.size) return null;
            return (
              <g key={o.id} transform={`translate(${sx(f.center[0])} ${sy(f.center[1])}) rotate(${-(f.rotation_deg ?? 0)})`}>
                <rect x={(-f.size[0] / 2) * PX_PER_M} y={(-f.size[1] / 2) * PX_PER_M} width={f.size[0] * PX_PER_M} height={f.size[1] * PX_PER_M} className="sm-object" />
              </g>
            );
          })}
        </svg>
        <div className="sm-side">
          <div className="et-stack" style={{ gap: 4 }}>
            <strong>
              {slot.label} <span className="et-muted et-num">{slot.start}–{slot.end}</span>
            </strong>
            <span className="et-caption">
              가장 붐비는 칸 <Metric band={slot.peak} unit="명/㎡" format={(v) => fmtNum(v, 2)} /> <DensityBadge level={peakLevel} />
            </span>
            <span className="et-caption">
              붐빔(1명/㎡ 이상) 칸 <Metric band={slot.crowded_cells} unit="곳" format={(v) => fmtNum(v, 0)} />{" "}
              <HelpTip label="붐빔 칸">1m 칸 중 30초 평균 밀도가 1명/㎡ 이상이었던 칸 수입니다. 한 칸이 1㎡입니다.</HelpTip>
            </span>
            {top.length > 0 && (
              <span className="et-caption et-muted">
                가장 붐빈 곳:{" "}
                {top
                  .map(([x, y, mean, p90]) => `(${fmtNum(maps.origin[0] + (x + 0.5) * maps.cell_m, 1)}, ${fmtNum(maps.origin[1] + (y + 0.5) * maps.cell_m, 1)})m ${fmtNum(value === "p90" ? p90 : mean, 1)}명/㎡`)
                  .join(" · ")}
              </span>
            )}
          </div>
          <ul className="sm-legend" aria-label="혼잡 등급">
            {[1, 2, 3, 4, 5].map((level) => (
              <li key={level}>
                <span className={`et-legend__sw d${level}`} aria-hidden="true" />
                {level}단계 {LEVEL_NAMES[level - 1]}
              </li>
            ))}
          </ul>
        </div>
      </div>
      <p className="rs-legend">밀도가 낮은 칸(0.2명/㎡ 미만)은 칠하지 않았습니다. 4·5단계는 빗금, 5단계는 짙은 색으로 함께 구분합니다. 세션 시각과 사전 집결은 현장 관찰 전 가정값입니다.</p>
    </Card>
  );
}
