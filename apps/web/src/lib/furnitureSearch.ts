import type { Floor, LayoutDoc, LayoutObject, Point } from "./api";
import { doorFrame, rectCorners, roundPoint } from "./plan-geometry.ts";

export type DiningSpot = {
  table: Point;
  chairs: { center: Point; rotation: number }[];
  rotation: number;
  /** Conservative free margin in metres after reserving 45 cm behind both rows. */
  margin: number;
};

function bounds(points: Point[], pad = 0) {
  let left = Infinity, bottom = Infinity, right = -Infinity, top = -Infinity;
  for (const [x, y] of points) {
    left = Math.min(left, x); right = Math.max(right, x);
    bottom = Math.min(bottom, y); top = Math.max(top, y);
  }
  return { left: left - pad, bottom: bottom - pad, right: right + pad, top: top + pad };
}

function footprint({ footprint: fp }: Pick<LayoutObject, "footprint">) {
  if (fp.shape === "rect") return bounds(rectCorners(fp));
  if (fp.shape === "polygon") return bounds(fp.points);
  return bounds([fp.center], fp.radius_m);
}

// Separating axes of an axis-aligned rectangle and a line segment are X, Y
// and the segment normal. A square buffer grows the last projection by
// (|dx|+|dy|) per metre. This also catches narrow notches between corners.
function segmentGap(x: number, y: number, w: number, h: number, a: Point, b: Point) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  return Math.max(
    Math.min(a[0], b[0]) - x - w, x - w - Math.max(a[0], b[0]),
    Math.min(a[1], b[1]) - y - h, y - h - Math.max(a[1], b[1]),
    (Math.abs(dx * (y - a[1]) - dy * (x - a[0])) - Math.abs(dy) * w - Math.abs(dx) * h) /
      (Math.abs(dx) + Math.abs(dy) || 1),
  );
}

function wallGap(x: number, y: number, w: number, h: number, ring: Point[]) {
  let inside = false, gap = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a[1] > y) !== (b[1] > y) && x < a[0] + (b[0]-a[0]) * (y-a[1]) / (b[1]-a[1])) inside = !inside;
    gap = Math.min(gap, segmentGap(x, y, w, h, a, b));
    if (gap <= 0) return 0;
  }
  return inside ? gap : 0;
}

/** Rectangular dining sets on flat ground. Conservatively bound existing
 * objects, reserve paths and door approaches, then rank sampled placements.
 * The editor still validates each proposed revision with the domain service. */
export function findDiningSpots(doc: LayoutDoc, floor: Floor, seats: 2 | 4, tableSize: Point, chairSize: Point): DiningSpot[] {
  if ((doc.floor_id && doc.floor_id !== floor.id) || ![2, 4].includes(seats) ||
    ![...tableSize, ...chairSize].every(v => Number.isFinite(v) && v > 0)) return [];
  const [width, depth] = tableSize;
  const [chairWidth, chairDepth] = chairSize;
  if (width / (seats / 2) < chairWidth + .05) return [];
  const offset = depth / 2 + .08 + chairDepth / 2;
  const halfDepth = offset + chairDepth / 2 + .45;
  const blocked = [
    ...doc.objects.map(footprint), ...(floor.columns ?? []).map(footprint), ...(floor.fixed_objects ?? []).map(footprint),
    ...(floor.no_go_zones ?? []).map(z => bounds(z.boundary)),
    ...(floor.floor_zones ?? []).filter(z => !z.walkable || z.level_m || z.slope || z.survey).map(z => bounds(z.boundary)),
    ...(floor.overhead_obstructions ?? []).filter(o => o.bottom_m < 2.1).map(footprint),
    ...(floor.safety_assets ?? []).map(a => bounds([a.position], Math.max(.45, doc.min_aisle_m / 2))),
    ...(doc.staff ?? []).map(s => bounds([s.position], .3)),
    ...(doc.tour ?? []).map(s => bounds([s.pos], .3)),
  ];
  const rooms = new Map(floor.spaces.map(s => [s.id, s.boundary]));
  for (const opening of floor.openings ?? []) {
    if (opening.kind !== "door" && !opening.passable) continue;
    const frame = doorFrame(rooms.get(opening.space_id) ?? [], opening);
    if (!frame) return [];
    const { start, end, normal: [nx, ny] } = frame;
    const inset = Math.max(opening.width_m, doc.min_aisle_m);
    blocked.push(bounds([start, end].flatMap(([x,y]): Point[] =>
      [[x + nx * inset, y + ny * inset], [x - nx * inset, y - ny * inset]]), .1));
  }
  const paths = (doc.aisle_paths ?? []).flatMap(({ points }) =>
    points.slice(1).map((b, i) => ({ a: points[i], b })));
  const candidates: { spot: DiningSpot; distance: number }[] = [];
  // Limit both sample count and total geometry comparisons on large floors.
  const work = floor.spaces.reduce((n, s) => n + s.boundary.length + blocked.length + paths.length, 0);
  const limit = Math.min(32, Math.floor(Math.sqrt(1_000_000 / Math.max(1, work))));
  for (const ring of rooms.values()) {
    const room = bounds(ring);
    for (const rotation of [0, 90]) {
      const [w, h] = rotation ? [halfDepth, width / 2] : [width / 2, halfDepth];
      const dx = (room.right - room.left) / 2 - w, dy = (room.top - room.bottom) / 2 - h;
      if (dx <= 0 || dy <= 0) continue;
      const cols = Math.min(limit, Math.ceil(dx / .2)), rows = Math.min(limit, Math.ceil(dy / .2));
      for (let i = -cols; i <= cols; i++) for (let j = -rows; j <= rows; j++) {
        const [x, y] = roundPoint([(room.left + room.right) / 2 + dx * i / (cols + 1),
          (room.bottom + room.top) / 2 + dy * j / (rows + 1)]);
        let gap = wallGap(x, y, w, h, ring);
        if (gap <= .001) continue;
        for (const b of blocked) {
          gap = Math.min(gap, Math.max(b.left - x - w, x - w - b.right, b.bottom - y - h, y - h - b.top));
          if (gap <= .001) break;
        }
        if (gap <= .001) continue;
        for (const path of paths) gap = Math.min(gap, segmentGap(x, y, w, h, path.a, path.b) - doc.min_aisle_m / 2);
        if (gap <= .001) continue;
        const chairs = [-1, 1].flatMap(sign => (seats === 2 ? [0] : [-width / 4, width / 4]).map(along => ({
          center: roundPoint(rotation ? [x - sign * offset, y + along] : [x + along, y + sign * offset]),
          rotation: rotation + (sign > 0 ? 0 : 180),
        })));
        const distance = Math.hypot(dx * i / (cols + 1), dy * j / (rows + 1));
        candidates.push({ spot: { table: [x, y], chairs, rotation, margin: Math.floor(gap * 1000) / 1000 }, distance });
      }
    }
  }
  const best: DiningSpot[] = [];
  for (const { spot } of candidates.sort((a,b) => b.spot.margin - a.spot.margin || a.distance - b.distance)) {
    if (best.every(s => s.rotation !== spot.rotation ||
      Math.hypot(s.table[0] - spot.table[0], s.table[1] - spot.table[1]) >= .8)) best.push(spot);
    if (best.length === 4) break;
  }
  return best;
}
