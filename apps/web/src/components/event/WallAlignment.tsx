"use client";

import { useId, useState } from "react";
import type { Floor, LayoutCommand, LayoutObject, Point } from "@/lib/api";
import { dist, edgeOf, nearestEdge } from "@/lib/plan-geometry";

type Alignment = Extract<LayoutCommand, { op: "align_to_edge" }>;

export default function WallAlignment({ floor, item, disabled, onAlign }: {
  floor: Floor; item: LayoutObject; disabled: boolean; onAlign: (command: Alignment) => void;
}) {
  const id = useId();
  const [choice, setChoice] = useState("");
  const [side, setSide] = useState<NonNullable<Alignment["side"]>>("back");
  const fp = item.footprint;
  if (fp.shape === "polygon") return null;
  const nearest = nearestEdge(floor.spaces, fp.center as Point);
  if (!nearest) return null;
  const key = (spaceId: string, index: number) => JSON.stringify([spaceId, index]);
  const edges = floor.spaces.flatMap(space => space.boundary.map((_, index) => {
    const [a, b] = edgeOf(space.boundary as Point[], index);
    return { space, index, a, b, length: dist(a, b), value: key(space.id, index) };
  }).filter(edge => edge.length > 0));
  const edge = edges.find(e => e.value === choice) ?? edges.find(e => e.space.id === nearest.space.id && e.index === nearest.index)!;
  const points = edge.space.boundary;
  const xs = points.map(p => p[0]), ys = points.map(p => -p[1]);
  const w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys);
  const pad = Math.max(w, h) * .07;
  const span = fp.shape === "circle" ? fp.radius_m * 2 : fp.size[side === "back" || side === "front" ? 0 : 1];
  const maxOffset = Math.max(0, edge.length - span);
  return <details className="ed-align">
    <summary id={id + "-title"}>벽·경계에 맞춰 배치</summary>
    <form aria-labelledby={id + "-title"} onSubmit={e => {
      e.preventDefault();
      const data = new FormData(e.currentTarget);
      onAlign({ op: "align_to_edge", id: item.id, space_id: edge.space.id, edge_index: edge.index, side,
        gap_m: Number(data.get("gap")), offset_m: data.get("offset") === "" ? null : Number(data.get("offset")) });
    }}>
      <fieldset disabled={disabled} className="et-stack">
        <div className="et-field">
          <label htmlFor={id + "-edge"}>기준선</label>
          <select className="et-select" id={id + "-edge"} value={edge.value} onChange={e => setChoice(e.target.value)}>
            {edges.map(e => <option key={e.value} value={e.value}>
              {e.space.name} · {e.space.kind === "outdoor" ? "경계" : "벽"} {e.index + 1} · {e.length.toFixed(2)} m
            </option>)}
          </select>
        </div>
        <svg role="img" aria-label={`${edge.space.name} 기준선 ${edge.index + 1}, 원은 시작점`}
          viewBox={`${Math.min(...xs) - pad} ${Math.min(...ys) - pad} ${w + 2 * pad} ${h + 2 * pad}`}>
          <polygon points={points.map(([x, y]) => x + "," + -y).join(" ")} />
          <line x1={edge.a[0]} y1={-edge.a[1]} x2={edge.b[0]} y2={-edge.b[1]} />
          <circle cx={edge.a[0]} cy={-edge.a[1]} r={pad * .55} />
        </svg>
        {fp.shape === "rect" && <div className="et-field">
          <label htmlFor={id + "-side"}>기준선을 향할 가구 면</label>
          <select className="et-select" id={id + "-side"} value={side} onChange={e => setSide(e.target.value as typeof side)}>
            <option value="back">뒷면</option><option value="front">앞면</option>
            <option value="left">왼쪽 면</option><option value="right">오른쪽 면</option>
          </select>
        </div>}
        <div className="et-field">
          <label htmlFor={id + "-gap"}>기준선과의 간격 (m, 필수)</label>
          <input className="et-input" id={id + "-gap"} name="gap" type="number" step="any" min={0} defaultValue="0" required />
        </div>
        <div className="et-field">
          <label htmlFor={id + "-offset"}>시작점에서 가구 가장자리까지 (m)</label>
          <input className="et-input" id={id + "-offset"} name="offset" type="number" step="any" min={0}
            max={maxOffset} aria-describedby={id + "-hint"} />
          <small id={id + "-hint"}>원의 위치가 시작점입니다. 비워 두면 현재 위치에서 기준선 쪽으로 옮깁니다.</small>
        </div>
        {span > edge.length + 1e-8 && <p role="status">가구가 기준선보다 깁니다. 다른 면이나 기준선을 선택하세요.</p>}
        <button className="et-btn et-btn--secondary" type="submit" disabled={span > edge.length + 1e-8}>정렬 적용</button>
      </fieldset>
    </form>
  </details>;
}
