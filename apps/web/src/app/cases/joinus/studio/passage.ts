import { createWorld, DEFAULT_RADIUS, isInside, type CollisionDoc, type Vec2 } from "../../../../components/walkthrough/collision.ts";
import { corners, type Furniture } from "./studioLayout.ts";
import stops from "./tourStops.json" with { type: "json" };

// Match session.routes' venue grid, four-way moves, entry search and destination radius.
const step = .25, columns = 104, rows = 92, count = columns * rows;
const destinations = stops.filter(s => !s.intermediate && s.id !== "entrance");
const point = (i: number) => ({ x: i % columns * step, y: Math.floor(i / columns) * step });
const diameter = (radius: number) => Math.floor(radius * 200 + 1e-8); // conservative whole cm
const minimum = diameter(DEFAULT_RADIUS);

export type Passage = { label: string; width: number; point: Vec2 | null };

/** A path of width w admits a moving disk of diameter w along its entire centreline.
 * These are geometric lower bounds on the best route, not occupancy or exit ratings. */
export function passages(floor: CollisionDoc, items: Furniture[]): Passage[] {
  const world = createWorld(floor);
  const furniture = items.map(p => {
    const angle = p.angle * Math.PI / 180;
    return { x: p.x, y: p.y, c: Math.cos(angle), s: Math.sin(angle), w: p.width/2, h: p.depth/2 };
  });
  const clearance = new Int32Array(count);
  let start = -1;
  for (let i = 0; i < count; i++) {
    const p = point(i);
    if (!isInside(world, p)) continue;
    let best = Infinity;
    for (const edge of world.segments) {
      const x = p.x - edge.ax, y = p.y - edge.ay;
      const u = edge.bx - edge.ax, v = edge.by - edge.ay;
      const t = Math.min(1, Math.max(0, (x*u + y*v) / (u*u + v*v)));
      const dx = x - t*u, dy = y - t*v;
      best = Math.min(best, dx*dx + dy*dy);
    }
    for (const b of furniture) {
      const x = p.x - b.x, y = p.y - b.y;
      const dx = Math.max(0, Math.abs(x*b.c + y*b.s) - b.w);
      const dy = Math.max(0, Math.abs(y*b.c - x*b.s) - b.h);
      best = Math.min(best, dx*dx + dy*dy);
    }
    clearance[i] = diameter(Math.sqrt(best));
    if (start < 0 && clearance[i] >= minimum && Math.hypot(p.x-stops[0].x, p.y-stops[0].y) < .48) start = i;
  }
  if (start < 0) return destinations.map(({ label }) => ({ label, width: 0, point: null }));

  // A step is shorter than the minimum radius, so admissible endpoints cannot cross
  // a wall. The only remaining smaller separation is a corner projected onto the step.
  const horizontal = new Int32Array(count).fill(clearance[start]);
  const vertical = horizontal.slice();
  const vertices = [...world.segments.map(e => ({ x: e.ax, y: e.ay })), ...items.flatMap(corners)];
  const hCorner = new Float64Array(count), vCorner = new Float64Array(count);
  for (const { x, y } of vertices) {
    const col = Math.floor(x / step), row = Math.floor(y / step);
    if (col >= 0 && col < columns - 1) for (let k = 0; k < rows; k++) {
      const i = k * columns + col, width = diameter(Math.abs(k*step - y));
      if (width < horizontal[i]) { horizontal[i] = width; hCorner[i] = x; }
    }
    if (row >= 0 && row < rows - 1) for (let k = 0; k < columns; k++) {
      const i = row * columns + k, width = diameter(Math.abs(k*step - x));
      if (width < vertical[i]) { vertical[i] = width; vCorner[i] = y; }
    }
  }

  // Widest-path Dijkstra with centimetre buckets. One traversal serves all five rooms.
  const widths = new Int32Array(count);
  const bottleneck: Vec2[] = [];
  const queues = new Map<number, number[]>();
  widths[start] = clearance[start];
  bottleneck[start] = point(start);
  queues.set(widths[start], [start]);
  const directions = [1, -1, columns, -columns];
  for (let width = widths[start]; width >= minimum; width--) {
    const queue = queues.get(width);
    if (!queue) continue;
    for (const i of queue) {
      if (widths[i] !== width) continue;
      for (const delta of directions) {
        const k = i + delta;
        if (k < 0 || k >= count || Math.abs(i % columns - k % columns) > 1 || widths[k] >= width) continue;
        const j = Math.min(i, k), across = Math.abs(delta) === 1;
        const edge = across ? horizontal[j] : vertical[j];
        const next = Math.min(width, clearance[k], edge);
        if (next < minimum || next <= widths[k]) continue;
        widths[k] = next;
        if (next === width) bottleneck[k] = bottleneck[i];
        else if (next === clearance[k]) bottleneck[k] = point(k);
        else bottleneck[k] = across ? { ...point(j), x: hCorner[j] } : { ...point(j), y: vCorner[j] };
        if (!queues.has(next)) queues.set(next, []);
        queues.get(next)!.push(k);
      }
    }
  }

  return destinations.map(target => {
    let end = -1, best = .85;
    for (let i = 0; i < count; i++) {
      if (!widths[i]) continue;
      const p = point(i), distance = Math.hypot(p.x-target.x, p.y-target.y);
      if (distance < best) { best = distance; end = i; }
    }
    return { label: target.label, width: end < 0 ? 0 : widths[end]/100, point: bottleneck[end] ?? null };
  });
}
