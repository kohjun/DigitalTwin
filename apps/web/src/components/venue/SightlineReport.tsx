import type { LayoutDoc, Sightline, SightResult } from "@/lib/api";

export type SightView = { label: string; result: SightResult };

export function sightStatus(result?: SightResult) {
  if (result?.status === "clear") return "목표 보임";
  if (result?.status === "blocked") return `${result.blocker}에 가림`;
  return result?.reason ?? "판정 전";
}

export function SightlineOverlay({ results }: { results?: SightResult[] }) {
  return results?.map(r => {
    if (!r.observer || !r.target) return null;
    const [x, y] = r.observer, [tx, ty] = r.target;
    const [cx, cy] = r.contact ?? r.target;
    const color = r.status === "blocked" ? "#a14429" : "#286956";
    return <g key={r.id} stroke={color} fill="white" strokeWidth=".065" pointerEvents="none">
      <line x1={x} y1={y} x2={cx} y2={cy} />
      {r.contact && <><line x1={cx} y1={cy} x2={tx} y2={ty} strokeDasharray=".18 .14" />
        <path d={`M ${cx-.16} ${cy-.16} l .32 .32 m -.32 0 l .32 -.32`} strokeWidth=".1" /></>}
      <circle cx={x} cy={y} r=".15" /><circle cx={tx} cy={ty} r=".1" fill={color} />
    </g>;
  });
}

export function SightlineReport({ doc, results, onView }: { doc: LayoutDoc; results?: SightResult[]; onView?: (view: SightView) => void }) {
  if (!doc.sightlines?.length) return null;
  const labels = new Map(doc.objects?.map(o => [o.id, o.label]));
  function anchor(point: Sightline["observer"]) {
    return `${labels.get(point.object_id) ?? point.object_id} · ${point.height_m.toFixed(2)} m`;
  }
  return <section className="design-sightlines"><h3>관람 위치별 시야</h3>
    <p>눈높이와 목표 높이는 각 물품의 밑면 기준입니다. 두 기준 물품 사이의 벽과 집기 외곽으로 가림을 계산합니다.</p>
    <ul>{doc.sightlines.map(line => {
      const result = results?.find(r => r.id === line.id);
      return <li key={line.id}><strong>{line.label}</strong> <span data-sight={result?.status}>{sightStatus(result)}</span>
        <small>{anchor(line.observer)} → {anchor(line.target)}{result?.distance_m != null && ` · 거리 ${result.distance_m.toFixed(2)} m`}</small>
        {onView && result?.observer && result.target && <button className="et-link" type="button" onClick={() => onView({label:line.label,result})}>{line.label}에서 보기</button>}
      </li>;
    })}</ul></section>;
}
