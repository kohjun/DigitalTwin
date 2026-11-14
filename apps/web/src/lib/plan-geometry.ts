import type { Calibration } from "@/lib/plan-types";
import type { Opening, Point, RectFootprint, Space } from "@/lib/api";

export const dist = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const round3 = (v: number) => Math.round(v * 1000) / 1000;
export const roundPoint = (p: Point): Point => [round3(p[0]), round3(p[1])];
export const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().slice(0, 8)}`;

export function signedArea(points: Point[]): number {
  let total = 0;
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length];
    total += p[0] * q[1] - q[0] * p[1];
  });
  return total / 2;
}

/** 서버 규칙에 맞춰 반시계 방향으로 맞춥니다. */
export const ensureCcw = (points: Point[]) => (signedArea(points) < 0 ? [...points].reverse() : points);

export function rectPoints(a: Point, b: Point): Point[] {
  const [x0, x1] = [Math.min(a[0], b[0]), Math.max(a[0], b[0])];
  const [y0, y1] = [Math.min(a[1], b[1]), Math.max(a[1], b[1])];
  return [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
}

export function edgeOf(boundary: Point[], index: number): [Point, Point] {
  return [boundary[index], boundary[(index + 1) % boundary.length]];
}

export type DoorFrame = { start: Point; end: Point; dir: Point; normal: Point; length: number };

/** 문의 양 끝과 공간 바깥쪽 법선. 서버의 door_frame과 같은 계산입니다. */
export function doorFrame(boundary: Point[], opening: Pick<Opening, "edge_index" | "offset_m" | "width_m">): DoorFrame | null {
  if (opening.edge_index < 0 || opening.edge_index >= boundary.length) return null;
  const [a, b] = edgeOf(boundary, opening.edge_index);
  const length = dist(a, b);
  if (length === 0) return null;
  const dir: Point = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
  const start: Point = [a[0] + dir[0] * opening.offset_m, a[1] + dir[1] * opening.offset_m];
  const end: Point = [start[0] + dir[0] * opening.width_m, start[1] + dir[1] * opening.width_m];
  return { start, end, dir, normal: [dir[1], -dir[0]], length };
}

export type EdgeHit = { space: Space; index: number; along: number; length: number; distance: number };

export function nearestEdge(spaces: Space[], p: Point): EdgeHit | null {
  let best: EdgeHit | null = null;
  for (const space of spaces) {
    const boundary = space.boundary as Point[];
    boundary.forEach((_, index) => {
      const [a, b] = edgeOf(boundary, index);
      const length = dist(a, b);
      if (length === 0) return;
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / length ** 2));
      const foot: Point = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      const distance = dist(p, foot);
      if (!best || distance < best.distance) best = { space, index, along: t * length, length, distance };
    });
  }
  return best;
}

function segmentDistance(p: Point, a: Point, b: Point): number {
  const length = dist(a, b);
  if (length === 0) return dist(p, a);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / length ** 2));
  return dist(p, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
}

/** 문 바깥쪽에서 가장 가까운 다른 공간을 찾습니다. 1m 안에 없으면 건물 밖으로 봅니다. */
export function connectedSpace(spaces: Space[], self: Space, frame: DoorFrame): string {
  const mid: Point = [(frame.start[0] + frame.end[0]) / 2, (frame.start[1] + frame.end[1]) / 2];
  let bestId = "outside";
  let bestDistance = 1.0;
  for (const space of spaces) {
    if (space.id === self.id) continue;
    const boundary = space.boundary as Point[];
    boundary.forEach((_, index) => {
      const [a, b] = edgeOf(boundary, index);
      const distance = segmentDistance(mid, a, b);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestId = space.id;
      }
    });
  }
  return bestId;
}

export function rectCorners(footprint: RectFootprint): Point[] {
  const [cx, cy] = footprint.center as Point;
  const [w, d] = footprint.size as Point;
  const angle = ((footprint.rotation_deg ?? 0) * Math.PI) / 180;
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  return (
    [
      [-w / 2, -d / 2],
      [w / 2, -d / 2],
      [w / 2, d / 2],
      [-w / 2, d / 2],
    ] as Point[]
  ).map(([x, y]) => [cx + x * c - y * s, cy + x * s + y * c]);
}

/** 가로·세로 첫 기준선의 미터/픽셀. 서버의 calibration_scales와 같은 규칙입니다. */
export function calibrationScales(calibrations: Calibration[]): { x: number | null; y: number | null } {
  let x: number | null = null;
  let y: number | null = null;
  for (const c of calibrations) {
    const dx = Math.abs(c.p2[0] - c.p1[0]);
    const dy = Math.abs(c.p2[1] - c.p1[1]);
    const scale = c.real_m / (Math.hypot(dx, dy) || 1);
    if (dx >= dy && x === null) x = scale;
    else if (dy > dx && y === null) y = scale;
  }
  return { x, y };
}

export const DEFAULT_METRES_PER_PIXEL = 0.01;

export function underlayScale(calibrations: Calibration[]): Point {
  const { x, y } = calibrationScales(calibrations);
  return [x ?? y ?? DEFAULT_METRES_PER_PIXEL, y ?? x ?? DEFAULT_METRES_PER_PIXEL];
}
