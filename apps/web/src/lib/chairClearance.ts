import type { Floor, LayoutDoc, LayoutObject, Point } from "./api";
import { rectCorners } from "./plan-geometry.ts";

export type ChairClearance = {
  objectId: string;
  status: "clear" | "blocked" | "unknown";
  /** Travel up to the requested distance, not the entire free distance behind the seat. */
  availableM: number | null;
  blockerId: string | null;
  reason: string;
};

const EPS = 1e-8;
type Shape = Point[] | Extract<LayoutObject["footprint"], { shape: "circle" }>;

function shapeOf({ footprint: fp }: Pick<LayoutObject, "footprint">): Shape {
  return fp.shape === "rect" ? rectCorners(fp) : fp.shape === "polygon" ? fp.points : fp;
}

function bounds(shape: Shape) {
  if (!Array.isArray(shape)) {
    const { center: [x,y], radius_m: r } = shape;
    return { left: x-r, right: x+r, bottom: y-r, top: y+r };
  }
  let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity;
  for (const [x,y] of shape) {
    left = Math.min(left,x);
    right = Math.max(right,x);
    bottom = Math.min(bottom,y);
    top = Math.max(top,y);
  }
  return { left, right, bottom, top };
}

function contains(ring: Point[], [x, y]: Point) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[j], [bx, by] = ring[i];
    if ((ay > y) !== (by > y) && x < ax + (bx - ax) * (y - ay) / (by - ay)) inside = !inside;
  }
  return inside;
}

// Work in the chair's local coordinates. Clip each boundary segment to the
// full-width strip travelled by the seat. This includes corners that a single
// ray through the centre would miss and works with concave room boundaries.
function firstContact(shape: Shape, toLocal: (p: Point) => Point, halfW: number, halfD: number) {
  if (!Array.isArray(shape)) {
    const [x, y] = toLocal(shape.center);
    const dx = Math.max(0, Math.abs(x) - halfW);
    if (dx >= shape.radius_m - EPS) return Infinity;
    const dy = Math.sqrt(shape.radius_m ** 2 - dx ** 2);
    return y + dy <= -halfD + EPS ? Infinity : Math.max(0, y - dy - halfD);
  }
  let distance = Infinity;
  let [x, y] = toLocal(shape[shape.length - 1]);
  for (const point of shape) {
    const [u, v] = toLocal(point);
    if (Math.min(x, u) < halfW - EPS && Math.max(x, u) > -halfW + EPS) {
      const dx = u - x;
      const yAt = (edge: number) => y + (v - y) * Math.max(0, Math.min(1, (edge - x) / dx));
      const a = Math.abs(dx) < EPS ? y : yAt(-halfW);
      const b = Math.abs(dx) < EPS ? v : yAt(halfW);
      if (Math.max(a, b) > -halfD + EPS) distance = Math.min(distance, Math.max(0, Math.min(a, b) - halfD));
    }
    x = u;
    y = v;
  }
  return distance;
}

/** Flat plan only. A doorway is still a room limit, as pulling a chair into
 * another room is outside this check. Door swing and seat access are separate. */
export function chairClearance(doc: LayoutDoc, floor: Floor | null | undefined, requestedM = 0.45): ChairClearance[] {
  const obstacles = [
    ...(floor?.no_go_zones ?? []).map(o => ({ id: null, name: "사용 제한 구역", shape: o.boundary, base: 0 })),
    ...(floor?.columns ?? []).map(o => ({ id: null, name: "기둥", shape: shapeOf(o), base: 0 })),
    ...(floor?.fixed_objects ?? []).map(o => ({ id: null, name: "고정물", shape: shapeOf(o), base: 0 })),
    ...doc.objects.filter(o => o.blocks_walking).map(o => ({
      id: o.id, name: o.label, shape: shapeOf(o), base: o.mount_offset_m ?? 0,
    })),
  ].map(o => ({ ...o, ...bounds(o.shape) }));
  return doc.objects.filter(o => o.type === "chair_row").map((chair): ChairClearance => {
    const objectId = chair.id;
    const unknown = (reason: string): ChairClearance => ({
      objectId, status: "unknown", availableM: null, blockerId: null, reason,
    });
    const fp = chair.footprint;
    // Same rear edge (2) as edt_domain.seat_access.CATALOG_EDGE. An approach
    // edge on a custom seat does not establish the direction of its backrest.
    if (fp.shape !== "rect" || chair.model_asset_id || (chair.seat_count ?? 1) > 1 ||
      !["chair_wood", "banquet_chair"].includes(chair.model_preset ?? "")) {
      return unknown("등받이 방향이 정해진 다이닝·연회 의자만 계산합니다.");
    }
    if (!Number.isFinite(requestedM) || requestedM <= 0) return unknown("뺄 거리를 확인하세요.");
    const room = floor?.spaces.find(space => contains(space.boundary, fp.center));
    if (!floor || !room || (doc.floor_id && floor.id !== doc.floor_id)) return unknown("해당 층의 공간 경계를 확인하세요.");
    if (chair.support_zone_id || chair.mount_offset_m) return unknown("단차 위 의자는 직접 확인하세요.");
    const angle = (fp.rotation_deg ?? 0) * Math.PI / 180;
    const c = Math.cos(angle), s = Math.sin(angle);
    const toLocal = ([x, y]: Point): Point => {
      const dx = x - fp.center[0], dy = y - fp.center[1];
      return [dx * c + dy * s, dy * c - dx * s];
    };
    const contact = (shape: Shape) => firstContact(shape, toLocal, fp.size[0] / 2, fp.size[1] / 2);
    const sweep = bounds(rectCorners({
      ...fp, center: [fp.center[0] - s*requestedM/2, fp.center[1] + c*requestedM/2],
      size: [fp.size[0], fp.size[1] + requestedM],
    }));
    let available = contact(room.boundary);
    let name = "공간 경계", blockerId: string | null = null;
    for (const obstacle of obstacles) {
      if (obstacle.id === objectId || obstacle.base >= chair.height_m) continue;
      if (obstacle.left > sweep.right || obstacle.right < sweep.left ||
        obstacle.bottom > sweep.top || obstacle.top < sweep.bottom) continue;
      const shape = obstacle.shape;
      const gap = Array.isArray(shape) && contains(shape, fp.center) ? 0 : contact(shape);
      if (gap < available) {
        available = gap;
        name = obstacle.name;
        blockerId = obstacle.id;
      }
    }
    for (const zone of floor.floor_zones ?? []) {
      if (zone.walkable && !zone.level_m && !zone.slope && !zone.survey) continue;
      if (contains(zone.boundary, fp.center) || contact(zone.boundary) < Math.min(available, requestedM) - EPS) {
        return unknown("바닥 높이와 사용 가능 범위를 직접 확인하세요.");
      }
    }
    if (available < requestedM - EPS) return {
      objectId, status: "blocked", availableM: available, blockerId,
      reason: name + "까지 뒤로 " + Math.floor((available + EPS) * 100) + "cm 여유",
    };
    return { objectId, status: "clear", availableM: requestedM, blockerId: null, reason: "요청 거리만큼 뺄 수 있습니다." };
  });
}
