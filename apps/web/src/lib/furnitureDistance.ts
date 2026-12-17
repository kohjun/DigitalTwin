import type { GuideShape, XY } from "./furnitureGuides.ts";

type Gap = { from: XY; to: XY; distance: number; overlap: boolean };
export type FurnitureGap = Gap & { movingId: string; fixedId: string };
const EPS = 1e-9;

export function formatGap(metres: number): string {
  if (metres > 0 && metres < .0005) return "< 1 mm";
  const mm = Math.round(Math.max(0, metres) * 1000 + 1e-8);
  return mm < 1000 ? `${mm / 10} cm` : `${mm / 1000} m`;
}

function bounds(shape: GuideShape) {
  let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity;
  for (const [x, y] of shape.points) {
    left = Math.min(left, x);
    right = Math.max(right, x);
    bottom = Math.min(bottom, y);
    top = Math.max(top, y);
  }
  const r = shape.radius ?? 0;
  return { left: left - r, right: right + r, bottom: bottom - r, top: top + r, shape };
}

function foot(p: XY, a: XY, b: XY): XY {
  const x = b[0] - a[0], y = b[1] - a[1], length2 = x * x + y * y;
  const t = length2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * x + (p[1] - a[1]) * y) / length2)) : 0;
  return [a[0] + x * t, a[1] + y * t];
}

function inside([x, y]: XY, points: XY[]) {
  let inRing = false;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    if ((a[1] > y) !== (b[1] > y) && x < a[0] + (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1])) inRing = !inRing;
  }
  return inRing;
}

const zero = (point: XY, overlap: boolean): Gap => ({ from: point, to: point, distance: 0, overlap });

// The projection of a circle onto a segment is on the radius toward the nearest point.
function circleGap(circle: GuideShape, other: GuideShape): Gap {
  const center = circle.points[0], r = circle.radius!, r2 = other.radius ?? 0;
  let target = other.points[0], nearest = Infinity;
  if (other.radius === undefined) {
    for (let i = 0; i < other.points.length; i++) {
      const p = foot(center, other.points[i], other.points[(i + 1) % other.points.length]);
      const d = (p[0] - center[0]) ** 2 + (p[1] - center[1]) ** 2;
      if (d < nearest) { nearest = d; target = p; }
    }
    if (inside(center, other.points)) return zero(center, true);
  }
  const dx = target[0] - center[0], dy = target[1] - center[1];
  const length = Math.hypot(dx, dy), distance = length - r - r2;
  if (length <= EPS) return zero(center, true);
  const from: XY = [center[0] + dx * r / length, center[1] + dy * r / length];
  const to: XY = [target[0] - dx * r2 / length, target[1] - dy * r2 / length];
  if (distance <= EPS) return zero(length < r ? target : from, distance < -EPS);
  return { from, to, distance, overlap: false };
}

// Only needed for touching boundaries. With proper crossings already ruled out,
// the order of the edges cannot change between two consecutive vertex heights.
function sharedInterior(a: XY[], b: XY[]): XY | undefined {
  const levels = [...new Set([...a, ...b].map(p => p[1]))].sort((x, y) => x - y);
  function spans(points: XY[], y: number) {
    const xs: number[] = [];
    for (let i = 0; i < points.length; i++) {
      const p = points[i], q = points[(i + 1) % points.length];
      if ((p[1] > y) !== (q[1] > y)) xs.push(p[0] + (q[0] - p[0]) * (y - p[1]) / (q[1] - p[1]));
    }
    return xs.sort((x, y) => x - y);
  }
  for (let k = 1; k < levels.length; k++) {
    if (levels[k] - levels[k - 1] <= EPS) continue;
    const y = (levels[k] + levels[k - 1]) / 2;
    const x = spans(a, y), z = spans(b, y);
    for (let i = 0, j = 0; i < x.length && j < z.length;) {
      const lo = Math.max(x[i], z[j]), hi = Math.min(x[i + 1], z[j + 1]);
      if (hi - lo > EPS) return [(hi + lo) / 2, y];
      if (x[i + 1] < z[j + 1]) i += 2;
      else j += 2;
    }
  }
}

function polygonGap(a: XY[], b: XY[]): Gap {
  let from = a[0], to = b[0], best = Infinity, widest = 0;
  function consider(p: XY, q: XY, span = 0) {
    const d = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2;
    const tolerance = Math.max(EPS ** 2, Number.EPSILON * Math.max(d, best) * 32);
    if (!Number.isFinite(best) || d < best - tolerance || (Math.abs(d - best) <= tolerance && span > widest)) {
      from = p; to = q; best = d; widest = span;
    }
  }
  for (let i = 0; i < a.length; i++) {
    const p = a[i], q = a[(i + 1) % a.length];
    const dx = q[0] - p[0], dy = q[1] - p[1];
    for (let j = 0; j < b.length; j++) {
      const s = b[j], t = b[(j + 1) % b.length];
      const u = t[0] - s[0], v = t[1] - s[1], det = dx * v - dy * u;
      const x = s[0] - p[0], y = s[1] - p[1];
      if (Math.abs(det) > 1e-12 * Math.sqrt((dx * dx + dy * dy) * (u * u + v * v))) {
        const h = (x * v - y * u) / det, k = (x * dy - y * dx) / det;
        if (h > EPS && h < 1 - EPS && k > EPS && k < 1 - EPS) {
          return zero([p[0] + h * dx, p[1] + h * dy], true);
        }
      } else {
        // Prefer a dimension line centred on two parallel faces to one on a corner.
        const length2 = dx * dx + dy * dy;
        if (length2 > 0) {
          const start = (x * dx + y * dy) / length2, end = start + (dx * u + dy * v) / length2;
          const lo = Math.max(0, Math.min(start, end)), hi = Math.min(1, Math.max(start, end));
          if (hi > lo) {
            const mid = (lo + hi) / 2, point: XY = [p[0] + mid * dx, p[1] + mid * dy];
            consider(point, foot(point, s, t), (hi - lo) * Math.sqrt(length2));
          }
        }
      }
      consider(p, foot(p, s, t));
      consider(foot(s, p, q), s);
    }
  }
  if (best <= EPS ** 2) {
    const shared = sharedInterior(a, b);
    return zero(shared ?? from, !!shared);
  }
  if (inside(a[0], b)) return zero(a[0], true);
  if (inside(b[0], a)) return zero(b[0], true);
  return { from, to, distance: Math.sqrt(best), overlap: false };
}

/** Shortest clear gap between the selected footprints and the rest of the plan, in metres. */
export function closestGap(moving: GuideShape[], fixed: GuideShape[]): FurnitureGap | undefined {
  if (!moving.length || !fixed.length) return;
  const ids = new Set(moving.map(p => p.id));
  const targets = fixed.filter(p => !ids.has(p.id) && p.points.length).map(bounds);
  let best: FurnitureGap | undefined;
  for (const a of moving) {
    if (!a.points.length) continue;
    const source = bounds(a);
    for (const box of targets) {
      const dx = Math.max(0, box.left - source.right, source.left - box.right);
      const dy = Math.max(0, box.bottom - source.top, source.bottom - box.top);
      if (best && dx * dx + dy * dy > (best.distance + EPS) ** 2) continue;
      const b = box.shape;
      let gap: Gap;
      if (a.radius !== undefined) gap = circleGap(a, b);
      else if (b.radius !== undefined) {
        const reverse = circleGap(b, a);
        gap = { ...reverse, from: reverse.to, to: reverse.from };
      } else gap = polygonGap(a.points, b.points);
      if (gap.overlap || !best || gap.distance < best.distance) {
        best = { ...gap, movingId: a.id, fixedId: b.id };
        if (best.overlap) return best;
      }
    }
  }
  return best;
}
