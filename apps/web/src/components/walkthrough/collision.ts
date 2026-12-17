import { surveyedSurface, surveyLevel, type SurveyMesh } from "../../lib/survey-terrain.ts";

/**
 * 둘러보기 충돌: 보행 다각형(venue 좌표 x·y 미터)에 대한 순수 2D 원-선분 슬라이딩 충돌.
 * 다각형은 API `GET /v1/…/walkthrough`의 `polygons`(또는 정적 번들의 collision.json)입니다.
 *
 * - 원(반경 기본 0.35 m)을 선분까지의 최근접점에서 밀어냅니다. 법선 방향으로만 밀기 때문에 벽을 따라 미끄러지고,
 *   선분 끝점(기둥·문틀 모서리)에서는 둥글게 밀려 모서리를 타고 돕니다.
 * - 이동량을 반경 × 0.5 이하의 서브스텝으로 나눠, 프레임 시간이 길어도 얇은 벽을 건너뛰지 않습니다.
 * - 서브스텝마다 최대 3회 반복해서 오목한 모서리(벽 두 개에 동시에 닿음)를 풉니다.
 * - 3회 안에 풀리지 않고 더 깊이 파고들거나(지름보다 좁은 틈), 밀어낸 뒤에도 보행 영역 밖이면 그 서브스텝을 취소합니다.
 *
 * DOM·Three.js에 의존하지 않습니다(`pnpm --filter web test:walk`로 바로 시험). Three.js 좌표는 (x, 높이, -y)입니다.
 */

export type Ring = [number, number][];
import type { BuildingTour } from "@/lib/api";

export function buildingNavigation(tour: BuildingTour) {
  return new Map(tour.floors.map(floor => {
    const flights = tour.flights.filter(({ link }) => floor.id === link.from_floor || floor.id === link.to_floor);
    return [floor.id, { floor, world: createWorld(floor.walk), flights }] as const;
  }));
}

export type BuildingNavigation = ReturnType<typeof buildingNavigation>;

/** Floor worlds overlap only on the flight. Directly stacked rooms retain separate collision maps. */
export function buildingSurface(navigation: BuildingNavigation, floorId: string, pos: Vec2, previous?: Vec2) {
  const { floor, flights } = navigation.get(floorId)!;
  for (const { link, run_m, rise_from_m, rise_to_m } of flights) {
    const start = link.from_pos, end = link.to_pos;
    if (!start || !end) continue;
    const ux = (end[0] - start[0]) / run_m, uy = (end[1] - start[1]) / run_m;
    const dx = pos.x - start[0], dy = pos.y - start[1];
    const t = (dx * ux + dy * uy) / run_m;
    if (t < 0 || t > 1) {
      // One long frame can traverse an entire short flight. Check where the motion
      // crossed its midpoint, even if the next sample is already on the other landing.
      const destination = t < 0 ? link.from_floor : link.to_floor;
      if (!previous || destination === floorId) continue;
      const before = ((previous.x - start[0]) * ux + (previous.y - start[1]) * uy) / run_m;
      if (before === t) continue;
      const crossing = (.5 - before) / (t - before);
      if (crossing < 0 || crossing > 1) continue;
      const x = previous.x + crossing * (pos.x - previous.x) - start[0];
      const y = previous.y + crossing * (pos.y - previous.y) - start[1];
      if (Math.abs(x * uy - y * ux) > link.width_m / 2) continue;
      const landing = navigation.get(destination)!.floor;
      return { floorId: destination, height: landing.elevation_m + floorLevelAt(landing.walk.walk_levels, pos), passage: null };
    }
    if (Math.abs(dx * uy - dy * ux) > link.width_m / 2) continue;
    return { floorId: t < .5 ? link.from_floor : link.to_floor, height: rise_from_m + t * (rise_to_m - rise_from_m),
      passage: t > 0 && t < 1 ? link.id : null };
  }
  return { floorId, height: floor.elevation_m + floorLevelAt(floor.walk.walk_levels, pos), passage: null };
}

export interface CollisionPolygon {
  outer: Ring;
  holes?: Ring[];
}

export interface CollisionDoc {
  polygons: CollisionPolygon[];
  segment_count?: number;
}

export interface Vec2 {
  x: number;
  y: number;
}

export interface Segment {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface CollisionWorld {
  segments: Segment[];
  rings: Ring[];
}

export interface MoveResult extends Vec2 {
  hit: boolean;
  substeps: number;
}

export const DEFAULT_RADIUS = 0.35;
export const MAX_STEP_RATIO = 0.5;
export const RESOLVE_ITERATIONS = 3;
export const MAX_SUBSTEPS = 256;
export const PENETRATION_TOL = 0.01;
const EPS = 1e-6;

export function createWorld(doc: CollisionDoc): CollisionWorld {
  const rings: Ring[] = [];
  for (const polygon of doc.polygons) {
    rings.push(polygon.outer);
    for (const hole of polygon.holes ?? []) rings.push(hole);
  }
  const segments: Segment[] = [];
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const [ax, ay] = ring[i];
      const [bx, by] = ring[(i + 1) % ring.length];
      if (ax === bx && ay === by) continue;
      segments.push({ ax, ay, bx, by, minX: Math.min(ax, bx), minY: Math.min(ay, by), maxX: Math.max(ax, bx), maxY: Math.max(ay, by) });
    }
  }
  return { segments, rings };
}

export function closestPoint(px: number, py: number, s: Segment): Vec2 {
  const ex = s.bx - s.ax;
  const ey = s.by - s.ay;
  const len2 = ex * ex + ey * ey;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - s.ax) * ex + (py - s.ay) * ey) / len2)) : 0;
  return { x: s.ax + ex * t, y: s.ay + ey * t };
}

export function insideRing(ring: ReadonlyArray<readonly number[]>, p: Vec2, includeBoundary = false): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (includeBoundary && p.x >= Math.min(xi, xj) && p.x <= Math.max(xi, xj) &&
        p.y >= Math.min(yi, yj) && p.y <= Math.max(yi, yj)) {
      const dx = xj - xi, dy = yj - yi;
      if (Math.abs(dx * (p.y - yi) - dy * (p.x - xi)) <= 1e-9 * (Math.abs(dx) + Math.abs(dy))) return true;
    }
    if (yi > p.y !== yj > p.y && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** 짝홀 규칙: 바깥 고리 안이고 구멍(기둥·고정 시설·배치 시설물) 밖이면 true. */
export function isInside(world: CollisionWorld, p: Vec2): boolean {
  let inside = false;
  for (const ring of world.rings) if (insideRing(ring, p)) inside = !inside;
  return inside;
}

export interface FloorSurface {
  boundary: number[][];
  level_m: number;
  slope?: { heading_deg: number; end_level_m: number } | null;
  survey?: SurveyMesh | null;
}

type Plane = { a: number; b: number; c: number; run: number };
const surfacePlanes = new WeakMap<FloorSurface, Plane>();

export function surfacePlane(zone: FloorSurface): Plane {
  const cached = surfacePlanes.get(zone);
  if (cached) return cached;
  const heading = ((zone.slope?.heading_deg ?? 0) % 360) * Math.PI / 180;
  const ux = Math.cos(heading), uy = Math.sin(heading);
  let start = Infinity, end = -Infinity;
  for (const [x, y] of zone.boundary) {
    const along = ux*x + uy*y;
    start = Math.min(start, along);
    end = Math.max(end, along);
  }
  const run = end - start;
  const grade = zone.slope && run > 1e-9 ? (zone.slope.end_level_m - zone.level_m) / run : 0;
  const plane = { a: ux*grade, b: uy*grade, c: zone.level_m - start*grade, run };
  surfacePlanes.set(zone, plane);
  return plane;
}

/** Nearest visible top surface under an editor pointer. Three.js uses (x, height, -planY). */
export function pickFloorSurface(levels: ReadonlyArray<FloorSurface> | undefined, ray: {
  origin: {x: number; y: number; z: number}; direction: {x: number; y: number; z: number};
}): Vec2 | null {
  const { origin, direction } = ray;
  const at = (t: number) => ({ x: origin.x + t * direction.x, y: -(origin.z + t * direction.z) });
  const groundT = -origin.y / direction.y;
  const ground = Number.isFinite(groundT) && groundT >= 0 ? at(groundT) : null;
  const cut = ground && levels?.some(z => (z.slope || z.survey || z.level_m < 0) && insideRing(z.boundary, ground, true));
  let nearest = ground && !cut ? groundT : Infinity;
  let hit = ground && !cut ? ground : null;
  for (const zone of levels ?? []) {
    const patches = zone.survey ? surveyedSurface(zone.survey).facets : [{ boundary:zone.boundary, ...surfacePlane(zone) }];
    for (const {boundary, a, b, c} of patches) {
      const denominator = direction.y - a * direction.x + b * direction.z;
      if (denominator >= -1e-9) continue;
      const t = (a * origin.x - b * origin.z + c - origin.y) / denominator;
      if (t < 0 || t >= nearest) continue;
      const point = at(t);
      if (insideRing(boundary, point, true)) {
        hit = point;
        nearest = t;
      }
    }
  }
  return hit;
}

export function floorLevelAt(levels: ReadonlyArray<FloorSurface> | undefined, p: Vec2) {
  if (!levels) return 0;
  let highest = -Infinity;
  for (const level of levels) {
    if (level.survey) {
      highest = Math.max(highest,surveyLevel(level.survey,p));
      continue;
    }
    if (!insideRing(level.boundary, p, Boolean(level.slope))) continue;
    if (!level.slope) highest = Math.max(highest, level.level_m);
    else {
      const { a, b, c } = surfacePlane(level);
      highest = Math.max(highest, a*p.x + b*p.y + c);
    }
  }
  return highest === -Infinity ? 0 : highest;
}

/** 가장 깊이 파고든 깊이(반경 - 선분까지 거리). 겹치지 않으면 0. */
export function penetration(world: CollisionWorld, p: Vec2, radius: number): number {
  let worst = 0;
  for (const s of world.segments) {
    if (p.x + radius < s.minX || p.x - radius > s.maxX || p.y + radius < s.minY || p.y - radius > s.maxY) continue;
    const c = closestPoint(p.x, p.y, s);
    worst = Math.max(worst, radius - Math.hypot(p.x - c.x, p.y - c.y));
  }
  return worst;
}

export function nearestWallDistance(world: CollisionWorld, p: Vec2): number {
  let best = Infinity;
  for (const s of world.segments) {
    const c = closestPoint(p.x, p.y, s);
    best = Math.min(best, Math.hypot(p.x - c.x, p.y - c.y));
  }
  return best;
}

/** 겹친 선분에서 원을 밀어냅니다. prev는 법선 방향이 모호할 때(중심이 선분 위) 원래 있던 쪽을 고르는 데 씁니다. */
export function resolve(world: CollisionWorld, p: Vec2, radius: number, prev: Vec2 = p, iterations = RESOLVE_ITERATIONS): Vec2 & { hit: boolean } {
  let { x, y } = p;
  let hit = false;
  const r2 = radius * radius;
  for (let iter = 0; iter < iterations; iter++) {
    let moved = false;
    for (const s of world.segments) {
      if (x + radius < s.minX || x - radius > s.maxX || y + radius < s.minY || y - radius > s.maxY) continue;
      const c = closestPoint(x, y, s);
      const dx = x - c.x;
      const dy = y - c.y;
      const d2 = dx * dx + dy * dy;
      if (d2 >= r2) continue;
      const d = Math.sqrt(d2);
      let nx: number;
      let ny: number;
      if (d > 1e-9) {
        nx = dx / d;
        ny = dy / d;
      } else {
        const ex = s.bx - s.ax;
        const ey = s.by - s.ay;
        const el = Math.hypot(ex, ey) || 1;
        nx = -ey / el;
        ny = ex / el;
        if ((prev.x - s.ax) * nx + (prev.y - s.ay) * ny < 0) {
          nx = -nx;
          ny = -ny;
        }
      }
      const push = radius - d + EPS;
      x += nx * push;
      y += ny * push;
      moved = true;
      hit = true;
    }
    if (!moved) break;
  }
  return { x, y, hit };
}

/**
 * from에서 delta만큼 원을 옮깁니다. 서브스텝 길이는 radius × MAX_STEP_RATIO 이하이고,
 * 서브스텝이 MAX_SUBSTEPS를 넘을 만큼 큰 이동은 길이를 잘라 냅니다(순간 이동은 teleport()를 쓰세요).
 */
export function moveCircle(world: CollisionWorld, from: Vec2, delta: Vec2, radius = DEFAULT_RADIUS): MoveResult {
  const maxStep = radius * MAX_STEP_RATIO;
  let dx = delta.x;
  let dy = delta.y;
  let len = Math.hypot(dx, dy);
  const maxLen = maxStep * MAX_SUBSTEPS;
  if (len > maxLen) {
    dx *= maxLen / len;
    dy *= maxLen / len;
    len = maxLen;
  }
  const substeps = Math.max(1, Math.ceil(len / maxStep - 1e-9));
  const sx = dx / substeps;
  const sy = dy / substeps;
  let x = from.x;
  let y = from.y;
  let hit = false;
  const startInside = isInside(world, from);
  let depth = penetration(world, from, radius);
  for (let i = 0; i < substeps; i++) {
    const prev = { x, y };
    const next = resolve(world, { x: x + sx, y: y + sy }, radius, prev);
    if (startInside && !isInside(world, next)) {
      hit = true;
      continue; // 안전장치: 영역 밖으로 밀려나면 이 서브스텝은 버립니다
    }
    const nextDepth = penetration(world, next, radius);
    if (nextDepth > PENETRATION_TOL && nextDepth > depth + EPS) {
      hit = true;
      continue; // 좁은 틈(양쪽 벽이 서로 반대로 미는 경우)처럼 3회 안에 풀리지 않으면 더 파고들지 않게 취소합니다
    }
    x = next.x;
    y = next.y;
    depth = nextDepth;
    hit ||= next.hit;
  }
  return { x, y, hit, substeps };
}

/** 순간 이동(시점 북마크·스폰): 목표점을 넉넉히 밀어내고, 영역 밖이면 null. */
export function teleport(world: CollisionWorld, target: Vec2, radius = DEFAULT_RADIUS): Vec2 | null {
  if (!isInside(world, target)) return null;
  const p = resolve(world, target, radius, target, 12);
  return isInside(world, p) ? { x: p.x, y: p.y } : null;
}

/** 스크린 정면을 우선하고, 벽이나 기둥에 가장자리가 가려지면 좌우로 비켜 선다. */
export function screenViewpoint(world: CollisionWorld, center: number[], angle: number,
  width: number, depth: number, ideal: number) {
  const sin = Math.sin(angle), cos = Math.cos(angle);
  const at = (distance: number, offset: number) => ({
    x: center[0] + sin * distance + cos * offset,
    y: center[1] - cos * distance + sin * offset,
  });
  const edge = depth / 2 + 0.04;
  const targets = [-0.5, 0, 0.5].map(k => at(edge, width * k));
  for (const ratio of [1, 1.15, 0.85, 0.65, 0.5]) {
    const distance = ideal * ratio;
    for (const offset of [0, 0.22, -0.22, 0.45, -0.45, 0.65, -0.65]) {
      const pos = at(distance, distance * offset);
      if (!isInside(world, pos) || nearestWallDistance(world, pos) < DEFAULT_RADIUS) continue;
      const steps = Math.min(128, Math.ceil(distance / 0.08));
      if (!targets.every(target => {
        for (let i = 1; i <= steps; i++) {
          const x = pos.x + (target.x - pos.x) * i / steps;
          const y = pos.y + (target.y - pos.y) * i / steps;
          if (!isInside(world, { x, y })) return false;
        }
        return true;
      })) continue;
      const dx = center[0] - pos.x, dy = center[1] - pos.y;
      return { pos, heading: Math.atan2(dy, dx), distance: Math.hypot(dx, dy) };
    }
  }
  return undefined;
}

/** An editor preview without an entrance or guided route needs room to see the furniture. */
export function previewStart(world: CollisionWorld, bounds: { center: [number, number]; size: [number, number] },
  target: Vec2, centers: [number, number][] = []) {
  const [cx, cy] = bounds.center, [w, d] = bounds.size;
  let best: { pos: [number, number]; heading_deg: number; pitch_deg: number; label: string } | undefined;
  let score = 0;
  for (const [u,v] of [[-1,-.45],[1,-.45],[-.45,-1],[.45,1],[-1,0],[1,0],[0,-1],[0,1]]) {
    const x = cx + u * (w/2 - .65), y = cy + v * (d/2 - .65);
    const dx = target.x - x, dy = target.y - y;
    const distance = Math.hypot(dx,dy);
    if (distance < 1.5 || !isInside(world,{x,y}) || nearestWallDistance(world,{x,y}) < .5) continue;
    // Reject candidates facing an obstruction directly in front of the camera.
    const ahead = {x:x + dx/distance, y:y + dy/distance};
    if (!isInside(world,ahead) || nearestWallDistance(world,ahead) < DEFAULT_RADIUS) continue;
    // Prefer a view across a row of chairs, rather than through its first chair.
    const spread = centers.reduce((sum,[px,py]) =>
      sum + Math.abs((px-target.x)*dy - (py-target.y)*dx)/distance, 0) / Math.max(1, centers.length);
    const rank = 1 / (1 + Math.abs(distance - 3.8)) + Math.min(.8, 2.5*spread);
    if (rank <= score) continue;
    score = rank;
    best = {pos:[x,y], heading_deg:Math.atan2(dy,dx)*180/Math.PI,
      pitch_deg:-Math.atan2(1.08,distance)*180/Math.PI, label:"배치 미리보기"};
  }
  return best;
}
