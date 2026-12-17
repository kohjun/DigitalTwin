import type { Geometry, LayoutDoc, LayoutObject, Point } from "@/lib/api";
import { doorFrame, rectCorners } from "@/lib/plan-geometry";
import { doorIsOpen, doorName } from "@/lib/doors";
import "./candidate-plan.css";

type Footprint = LayoutObject["footprint"];

const ring = (points: number[][]) => points.map(p => p.join(",")).join(" ");
const outline = (f: Footprint) => f.shape === "circle"
  ? `circle ${f.center.join(",")} ${f.radius_m}`
  : ring(f.shape === "rect" ? rectCorners(f) : f.points);

function Shape({ footprint, label, kind }: { footprint: Footprint; label: string; kind: string }) {
  const title = <title>{label}</title>;
  if (footprint.shape === "circle") {
    return <circle className={kind} cx={footprint.center[0]} cy={footprint.center[1]} r={footprint.radius_m}>{title}</circle>;
  }
  return <polygon className={kind} points={outline(footprint)}>{title}</polygon>;
}

export function CandidatePlan({ venue, original, candidate }: {
  venue: Geometry; original: LayoutDoc; candidate: LayoutDoc;
}) {
  const floorId = candidate.floor_id ?? original.floor_id ?? venue.floors[0]?.id;
  const floor = venue.floors.find(f => f.id === floorId);
  if (!floor?.spaces.length) return <p>이 층에 표시할 공간이 없습니다.</p>;

  let left = Infinity, right = -Infinity, top = -Infinity, bottom = Infinity;
  for (const space of floor.spaces) {
    for (const [x, y] of space.boundary) {
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.max(top, y);
      bottom = Math.min(bottom, y);
    }
  }
  if (right <= left || top <= bottom) return <p>도면 경계를 확인해 주세요.</p>;
  const pad = Math.max(right - left, top - bottom) * 0.045;
  const bounds = [left - pad, -top - pad, right - left + 2 * pad, top - bottom + 2 * pad];
  const before = new Map((original.objects ?? []).map(item => [item.id, item]));
  const items = candidate.objects ?? [];
  const changed = new Set<string>();
  const previous = new Map(before);
  for (const item of items) {
    const prior = before.get(item.id);
    if (!prior || outline(prior.footprint) !== outline(item.footprint)) changed.add(item.id);
    else previous.delete(item.id);
  }
  const labels = items.filter(item => changed.has(item.id)).map(item => item.label);
  const summary = labels.length ? `추가·변경 ${labels.length}개 · ${labels.slice(0, 6).join(", ")}${labels.length > 6 ? " 등" : ""}` : "추가·이동 없음";
  return (
    <figure className="candidate-plan">
      <svg role="img" viewBox={bounds.join(" ")} aria-label={`${floor.name} 후보 배치도 · ${summary}`}>
        <g transform="scale(1 -1)" strokeLinejoin="round">
          {floor.spaces.map(space => (
            <polygon key={space.id} className="room" fill={space.kind === "outdoor" ? "#edf3e8" : "#fffdf8"}
              points={ring(space.boundary)}><title>{space.name}</title></polygon>
          ))}
          {floor.no_go_zones?.map(zone => (
            <polygon key={zone.id} className="restricted" points={ring(zone.boundary)}><title>{`통행 제한 · ${zone.reason}`}</title></polygon>
          ))}
          {floor.fixed_objects?.map(o => <Shape key={o.id} kind="fixed" footprint={o.footprint} label={o.kind} />)}
          {floor.columns?.map(o => <Shape key={o.id} kind="fixed" footprint={o.footprint} label="기둥" />)}
          {items.map(o => <Shape key={o.id} kind={changed.has(o.id) ? "changed" : "existing"} footprint={o.footprint} label={o.label} />)}
          {Array.from(previous.values(), o => <Shape key={o.id} kind="previous" footprint={o.footprint} label={`이전 위치 · ${o.label}`} />)}
          {floor.openings?.map(door => {
            if (door.kind !== "door") return null;
            const space = floor.spaces.find(s => s.id === door.space_id);
            const frame = space && doorFrame(space.boundary as Point[], door);
            if (!frame) return null;
            const open = doorIsOpen(door, candidate);
            return <line key={door.id} className={open ? "open-door" : "closed-door"}
              x1={frame.start[0]} y1={frame.start[1]} x2={frame.end[0]} y2={frame.end[1]}>
              <title>{`${doorName(floor, door)} · ${open ? "열림" : "닫힘"}`}</title>
            </line>;
          })}
        </g>
      </svg>
      <figcaption>
        {changed.size > 0 && <span><i className="changed" />추가·변경 {changed.size}개</span>}
        {previous.size > 0 && <span><i className="previous" />이전 위치</span>}
        {items.length > changed.size && <span><i className="existing" />기존 배치</span>}
        {Boolean(floor.columns?.length || floor.fixed_objects?.length) && <span><i className="fixed" />고정물</span>}
        {floor.openings?.some(o => o.kind === "door" && doorIsOpen(o, candidate)) && <span><i className="open-door" />출입구</span>}
        {floor.openings?.some(o => o.kind === "door" && !doorIsOpen(o, candidate)) && <span><i className="closed-door" />닫힌 문</span>}
        {!!floor.no_go_zones?.length && <span><i className="restricted" />통행 제한</span>}
      </figcaption>
    </figure>
  );
}
