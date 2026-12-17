import { useId } from "react";
import type { Floor, LayoutDoc, LayoutObject, LayoutOut, LayoutReport, Point } from "@/lib/api";
import { doorName } from "@/lib/doors";
import { rectCorners } from "@/lib/plan-geometry";
import { MeasuredPlan } from "./MeasuredPlan";

export type SeatResult = NonNullable<LayoutReport["seat_access"]>;
type Row = SeatResult["rows"][number];
const faces = ["앞면", "오른쪽 면", "뒷면", "왼쪽 면"];

export function faceName(item: LayoutObject, edge: number) {
  if (item.footprint.shape === "circle") return ["남쪽", "동쪽", "북쪽", "서쪽"][edge];
  return item.footprint.shape === "rect" ? faces[edge] : `${edge + 1}번 변`;
}

export function seatStatus(row: Row) {
  switch (row.status) {
    case "edge_needed": return "접근할 면 지정 필요";
    case "entry_needed": return "기준 입구·보행 영역 확인 필요";
    case "placement_needed": return "위치·규격 확인 필요";
    case "first_seat_needed": return "첫 좌석 방향 지정 필요";
    case "measured": return `접근 ${row.reachable}석 · 차단 ${row.seats - (row.reachable ?? 0)}석`;
  }
}

export function seatNumbers(row: Row) {
  return row.reachable_ranges?.map(([a, b]) => a === b ? String(a) : `${a}–${b}`).join(", ") ?? "";
}

export function SeatDetail({ floor, layout, item, row }: { floor: Floor; layout: LayoutOut; item: LayoutObject; row: Row }) {
  const fp = item.footprint, circle = row.approach_circle;
  const points: Point[] = fp.shape === "rect" ? rectCorners(fp) : fp.shape === "polygon" ? [...fp.points] : [];
  if (row.approach_line) points.push(...row.approach_line);
  if (circle) {
    const [x,y] = circle.center, r = circle.radius_m;
    points.push([x-r,y-r],[x+r,y+r]);
  }
  const detail = { points, caption: `${item.label} · ● 접근 가능 · × 차단` };
  return <MeasuredPlan floor={floor} layout={layout} detail={detail}><SeatMarkers rows={[row]} /></MeasuredPlan>;
}

export function SeatMarkers({ rows }: { rows: Row[] }) {
  return <g>{rows.map(row => {
    const line = row.approach_line, circle = row.approach_circle;
    if (!line && !circle) return null;
    return <g key={row.object_id}><title>{row.object_id} · {seatStatus(row)}</title>
      <g fill="none" stroke="#535746" strokeDasharray=".07 .06" strokeWidth=".035">
        {line && <line x1={line[0][0]} y1={line[0][1]} x2={line[1][0]} y2={line[1][1]} />}
        {circle && <circle cx={circle.center[0]} cy={circle.center[1]} r={circle.radius_m} />}
      </g>
      {row.seats <= 64 && Array.from({length: row.seats}, (_, i) => {
        let px: number, py: number;
        if (circle) {
          const angle = circle.first_deg * Math.PI / 180 + 2*Math.PI*i/row.seats;
          px = circle.center[0] + circle.radius_m*Math.cos(angle);
          py = circle.center[1] + circle.radius_m*Math.sin(angle);
        } else if (line) {
          const [[x,y],[u,v]] = line;
          const fraction = (i + .5) / row.seats;
          px = x + (u-x)*fraction; py = y + (v-y)*fraction;
        } else return null;
        const reached = row.reachable_ranges?.some(([a,b]) => a <= i+1 && i+1 <= b);
        return <g key={i}><title>{i+1}번 · {reached ? "접근 가능" : "차단"}</title>
          {reached ? <circle cx={px} cy={py} r=".082" fill="#29765b" stroke="white" strokeWidth=".03" /> :
            <path d={`M ${px-.10} ${py-.10} l .20 .20 m -.20 0 l .20 -.20`} stroke="#9b3d27" strokeWidth=".06" />}
          {i === 0 && row.seats > 1 && <text x={px} y={-py-.14} transform="scale(1 -1)" textAnchor="middle"
            fill="#283e32" stroke="white" strokeWidth=".055" paintOrder="stroke" fontSize=".28">1</text>}
        </g>;
      })}
    </g>;
  })}</g>;
}

export function SeatAccessTable({ result, doc, floor }: { result: SeatResult; doc: LayoutDoc; floor: Floor }) {
  const caption = useId();
  const items = new Map(doc.objects?.map(item => [item.id, item]));
  const labelCounts = new Map<string, number>();
  for (const item of items.values()) labelCounts.set(item.label, (labelCounts.get(item.label) ?? 0) + 1);
  const portal = floor.openings?.find(opening => opening.id === result.entry_id);
  return <section className="seat-access">
    <div className="design-height-table" tabIndex={0} role="region" aria-labelledby={caption}>
      <table><caption id={caption}>좌석별 보행 접근</caption>
        <thead><tr><th scope="col">집기 · 접근면</th><th scope="col">경로 검사</th></tr></thead>
        <tbody>{result.rows.map(row => {
          const item = items.get(row.object_id);
          return <tr key={row.object_id}><th scope="row">{item?.label ?? row.object_id}
            {item && row.edge_index != null && <small>{item.footprint.shape === "circle" && "첫 자리 "}{faceName(item, row.edge_index)}</small>}
            {item && (labelCounts.get(item.label) ?? 0) > 1 && <small>{item.footprint.shape === "polygon" ? item.id :
              `X ${item.footprint.center[0].toFixed(2)} · Y ${item.footprint.center[1].toFixed(2)} m`}</small>}</th>
            <td>{seatStatus(row)}{row.reachable != null && row.reachable > 0 && row.reachable < row.seats &&
              <small>접근 가능한 자리 {seatNumbers(row)}번</small>}</td></tr>;
        })}</tbody>
      </table>
    </div>
    <p>기준 입구 {portal ? doorName(floor, portal) + " · " + portal.id : "미지정"}. 폭 {result.diameter_m.toFixed(2)} m의 보행자가 각 자리의 접근면까지 이동할 수 있는지 평면에서 계산합니다. 도면의 점은 접근 가능한 자리, ×는 막힌 자리입니다.</p>
  </section>;
}
