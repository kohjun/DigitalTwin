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

/** 짝홀 규칙: 바깥 고리 안이고 구멍(기둥·고정 시설·배치 시설물) 밖이면 true. */
export function isInside(world: CollisionWorld, p: Vec2): boolean {
  let inside = false;
  for (const ring of world.rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (yi > p.y !== yj > p.y && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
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
