import type { Floor, FloorZone, Point, RectFootprint } from "./api";
import { insideRing, surfacePlane } from "@/components/walkthrough/collision";
import { surveyFootprintLevel } from "./survey-terrain";

export const cadUnits = { 1: "in", 2: "ft", 4: "mm", 5: "cm", 6: "m" } as const;

export const measurementBasisLabels = {
  site: "현장 실측",
  manufacturer: "제조사 규격",
  design: "설계값",
} as const;

export function surfaceDescription(zone: FloorZone) {
  if (zone.survey) {
    const heights = zone.survey.points.map(p => p[2]);
    return `측량점 ${heights.length}개 · 높이 ${Math.min(...heights).toFixed(2)} ~ ${Math.max(...heights).toFixed(2)} m`;
  }
  if (!zone.slope) return `${zone.level_m} m`;
  const { run } = surfacePlane(zone);
  const grade = run ? 100 * (zone.slope.end_level_m - zone.level_m) / run : 0;
  return `${zone.level_m.toFixed(2)} → ${zone.slope.end_level_m.toFixed(2)} m · 수평 ${run.toFixed(2)} m · 경사율 ${grade.toFixed(1)}% · ${zone.slope.heading_deg}°`;
}

export function surfaceName(floor: Floor | undefined, id?: string | null) {
  if (!id) return floor ? `${floor.name} 바닥` : "층 바닥";
  const zones = floor?.floor_zones ?? [];
  const zone = zones.find(z => z.id === id);
  if (!zone) return `기준면 확인 필요 (${id})`;
  const label = zone.kind === "step" ? (zone.survey ? "측량 지형" : zone.slope ? "경사면" : "바닥 단차") : zone.kind;
  const peers = zones.filter(z => z.kind === zone.kind);
  return peers.length > 1 ? `${label} ${peers.indexOf(zone) + 1}` : label;
}

export function footprintLevel(zone: FloorZone, fp: RectFootprint, circular: boolean) {
  if (zone.survey) return surveyFootprintLevel(zone.survey,fp.center,fp.size,fp.rotation_deg ?? 0,circular);
  if (!zone.slope) return zone.level_m;
  const { a, b, c } = surfacePlane(zone);
  const angle = (fp.rotation_deg ?? 0) * Math.PI / 180;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const rise = circular ? fp.size[0] / 2 * Math.hypot(a, b)
    : fp.size[0] / 2 * Math.abs(a*cos + b*sin) + fp.size[1] / 2 * Math.abs(b*cos - a*sin);
  return a * fp.center[0] + b * fp.center[1] + c + rise;
}

/** The centre must be supported and no boundary segment may enter the open footprint. */
export function placementLevel(floor: Floor, fp: RectFootprint, circular: boolean) {
  const [x, y] = fp.center;
  const angle = (fp.rotation_deg ?? 0) * Math.PI / 180;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const local = ([px, py]: Point): Point => [(px - x) * cos + (py - y) * sin, (py - y) * cos - (px - x) * sin];
  const halves = fp.size.map(length => length / 2 - 1e-8);
  const cuts = (a: Point, b: Point) => {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    if (circular) {
      const len2 = dx * dx + dy * dy;
      const t = len2 ? Math.min(1, Math.max(0, -(a[0] * dx + a[1] * dy) / len2)) : 0;
      return Math.hypot(a[0] + t * dx, a[1] + t * dy) < halves[0];
    }
    let enter = 0, leave = 1;
    for (const k of [0, 1]) {
      const d = b[k] - a[k];
      if (Math.abs(d) < 1e-12) {
        if (Math.abs(a[k]) >= halves[k]) return false;
      } else {
        const t1 = (-halves[k] - a[k]) / d, t2 = (halves[k] - a[k]) / d;
        enter = Math.max(enter, Math.min(t1, t2));
        leave = Math.min(leave, Math.max(t1, t2));
      }
    }
    return enter < leave;
  };
  let level = -Infinity;
  for (const zone of floor.floor_zones ?? []) {
    if (!insideRing(zone.boundary, { x, y })) continue;
    const edge = zone.boundary.map(local);
    if (edge.some((a, i) => cuts(a, edge[(i + 1) % edge.length]))) continue;
    level = Math.max(level, footprintLevel(zone, fp, circular));
  }
  return level === -Infinity ? 0 : level;
}
