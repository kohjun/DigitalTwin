import type { ReactNode } from "react";
import type { Floor, LayoutObject, LayoutOut, Point } from "@/lib/api";
import { doorFrame } from "@/lib/plan-geometry";
import { doorIsOpen, doorName } from "@/lib/doors";
import { surfaceDescription, surfaceName } from "@/lib/installation";
import { SurveyContours } from "./SurveyContours";
import { DoorSweepOverlay } from "./DoorSweepReport";
import "./measured-plan.css";

function itemColor(item: LayoutObject) {
  return item.color && /^#[\da-f]{6}$/i.test(item.color) ? item.color : "#a79575";
}

export function MeasuredPlan({ floor, layout, children, onPoint, showPathKey, showDoorSweeps, detail, labelDimensions, highlighted }: {
  floor: Floor; layout: Pick<LayoutOut, "name" | "doc" | "report">;
  children?: ReactNode; onPoint?: (point: Point) => void; showPathKey?: boolean; showDoorSweeps?: boolean;
  detail?: { points: Point[]; caption: string };
  labelDimensions?: boolean;
  highlighted?: ReadonlySet<string>;
}) {
  const points = detail?.points ?? floor.spaces.flatMap((s) => s.boundary);
  if (!points.length) return <p>도면에 공간을 먼저 그려 주세요.</p>;
  const xs = points.map(([x]) => x), ys = points.map(([, y]) => y);
  const left = Math.min(...xs), bottom = Math.min(...ys);
  const width = Math.max(...xs) - left, height = Math.max(...ys) - bottom;
  let xMin = left, xMax = left + width, yMin = bottom, yMax = bottom + height;
  if (showDoorSweeps) {
    for (const door of layout.report.door_sweeps ?? []) {
      for (const { hinge, closed_tip, open_tip } of door.leaves) {
        // This parallelogram also contains the arc of an oblique, outward-opening door.
        const farX = closed_tip[0] + open_tip[0] - hinge[0];
        const farY = closed_tip[1] + open_tip[1] - hinge[1];
        xMin = Math.min(xMin, hinge[0], closed_tip[0], open_tip[0], farX);
        xMax = Math.max(xMax, hinge[0], closed_tip[0], open_tip[0], farX);
        yMin = Math.min(yMin, hinge[1], closed_tip[1], open_tip[1], farY);
        yMax = Math.max(yMax, hinge[1], closed_tip[1], open_tip[1], farY);
      }
    }
  }
  return (
    <figure className="measured-plan">
      <svg viewBox={`${xMin - .6} ${-yMax - .6} ${xMax - xMin + 1.2} ${yMax - yMin + 1.2}`} onClick={onPoint ? event => {
          const transform = event.currentTarget.getScreenCTM();
          if (!transform) return;
          const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(transform.inverse());
          onPoint([Number(p.x.toFixed(3)), Number((-p.y).toFixed(3))]);
        } : undefined} role="img" aria-label={detail?.caption ?? `${layout.name} 실측 배치도`}>
        <g transform="scale(1 -1)" stroke="#536455" strokeWidth=".045">
          {floor.spaces.map((s) => <polygon key={s.id} fill={s.kind === "outdoor" ? "#dfebd6" : "#f0e8da"} points={s.boundary.map((p) => p.join(",")).join(" ")} />)}
          {(floor.floor_zones ?? []).map(zone => <polygon key={`surface-${zone.id}`} fill="#c6b99f" strokeDasharray=".10 .07"
            points={zone.boundary.map(p => p.join(",")).join(" ")}><title>{surfaceName(floor, zone.id)} · {surfaceDescription(zone)}</title></polygon>)}
          {(floor.floor_zones ?? []).map(zone=>zone.survey && <SurveyContours key={zone.id} survey={zone.survey}/>)}
          {(floor.openings ?? []).map((opening) => {
            const space = floor.spaces.find((s) => s.id === opening.space_id);
            const frame = space && doorFrame(space.boundary as Point[], opening);
            if (!frame) return null;
            const closed = opening.kind === "door" && !doorIsOpen(opening, layout.doc);
            return <line key={opening.id} x1={frame.start[0]} y1={frame.start[1]} x2={frame.end[0]} y2={frame.end[1]}
              stroke={closed ? "#a25247" : opening.kind === "window" ? "#789aaf" : "#74a887"} strokeWidth=".16">
              <title>{opening.kind === "window" ? "창" : doorName(floor, opening) + (closed ? " · 닫힘" : " · 열림")} · {opening.width_m} m</title></line>;
          })}
          {[...(floor.fixed_objects ?? []).map((o) => ({ id: o.id, label: o.kind, footprint: o.footprint, fill: "#626c67" })),
            ...(floor.columns ?? []).map((o) => ({ id: o.id, label: "기둥", footprint: o.footprint, fill: "#626c67" })),
            ...(layout.doc.objects ?? []).map((o) => ({ ...o, fill: highlighted?.has(o.id) ? "#bd5330" : itemColor(o) }))].map((o, index) => {
            const f = o.footprint;
            const title = <title>{o.label}</title>;
            const key = `${o.id}-${index}`;
            if (f.shape === "polygon") return <polygon key={key} fill={o.fill} points={f.points.map((p) => p.join(",")).join(" ")}>{title}</polygon>;
            const [x, y] = f.center;
            if (f.shape === "circle") return <circle key={key} cx={x} cy={y} r={f.radius_m} fill={o.fill}>{title}</circle>;
            const [w, d] = f.size;
            return <rect key={key} x={x - w / 2} y={y - d / 2} width={w} height={d} fill={o.fill} transform={`rotate(${f.rotation_deg ?? 0} ${x} ${y})`}>{title}</rect>;
          })}
          {showDoorSweeps && layout.report.door_sweeps && <DoorSweepOverlay sweeps={layout.report.door_sweeps} />}
          {layout.report.dimensions?.map((line, index) => {
            if (!line.start || !line.end) return null;
            const [x1, y1] = line.start, [x2, y2] = line.end;
            return <g key={line.id} stroke="#245d75" strokeWidth=".055">
              <line x1={x1} y1={y1} x2={x2} y2={y2} strokeDasharray=".15 .06" />
              <circle cx={x1} cy={y1} r=".09" fill="white" /><circle cx={x2} cy={y2} r=".09" fill="white" />
              <text x={(x1 + x2) / 2} y={-(y1 + y2) / 2 - .16} transform="scale(1 -1)" textAnchor="middle"
                fill="#153a50" stroke="white" strokeWidth=".08" paintOrder="stroke" fontSize=".43">
                {labelDimensions && line.distance_m != null ? line.distance_m.toFixed(3) + " m" : index + 1}</text>
            </g>;
          })}
          {children}
        </g>
      </svg>
      <figcaption>
        {showPathKey && <span className="measured-plan-key"><span>이동 동선</span><span>최소 폭</span></span>}
        <span>{detail?.caption ?? `부지 경계 ${width.toFixed(2)} × ${height.toFixed(2)} m`}</span>
      </figcaption>
    </figure>
  );
}
