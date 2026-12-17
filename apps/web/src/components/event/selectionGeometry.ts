import type { LayoutCommand, LayoutObject, Point } from "@/lib/api";

export type Movable = LayoutObject & {
  footprint: Exclude<LayoutObject["footprint"], { shape: "polygon" }>;
};
export const movable = (item: LayoutObject): item is Movable => item.footprint.shape !== "polygon";
const precise = (value: number) => Math.round(value * 1e6) / 1e6;
export const translated = ([x, y]: Point, [dx, dy]: Point): Point => [precise(x + dx), precise(y + dy)];

export function moveSelection(items: Movable[], delta: Point): LayoutCommand[] {
  if (!delta[0] && !delta[1]) return [];
  return items.map(({ id, footprint }) => ({ op: "move_object", id, center: translated(footprint.center, delta) }));
}

type Box = [number, number, number, number];
function bounds(item: LayoutObject): Box {
  const f = item.footprint;
  if (f.shape === "polygon") {
    const x = f.points.map(p => p[0]), y = f.points.map(p => p[1]);
    return [Math.min(...x), Math.min(...y), Math.max(...x), Math.max(...y)];
  }
  const [x, y] = f.center;
  const angle = f.shape === "circle" ? 0 : (f.rotation_deg ?? 0) * Math.PI / 180;
  const c = Math.abs(Math.cos(angle)), s = Math.abs(Math.sin(angle));
  const w = f.shape === "circle" ? f.radius_m : (c * f.size[0] + s * f.size[1]) / 2;
  const h = f.shape === "circle" ? f.radius_m : (s * f.size[0] + c * f.size[1]) / 2;
  return [x - w, y - h, x + w, y + h];
}

function enclosing(items: Movable[]): Box {
  const boxes = items.map(bounds);
  return [Math.min(...boxes.map(b => b[0])), Math.min(...boxes.map(b => b[1])),
    Math.max(...boxes.map(b => b[2])), Math.max(...boxes.map(b => b[3]))];
}

export function quarterTurn(items: Movable[], clockwise = true): LayoutCommand[] {
  if (!items.length) return [];
  const [left, bottom, right, top] = enclosing(items);
  const cx = (left + right) / 2, cy = (bottom + top) / 2;
  const commands: LayoutCommand[] = [];
  const sign = clockwise ? 1 : -1;
  for (const { id, footprint: f } of items) {
    const [x, y] = f.center;
    if (items.length > 1) {
      const center: Point = [precise(cx + sign * (y - cy)), precise(cy - sign * (x - cx))];
      if (center[0] !== x || center[1] !== y) commands.push({ op: "move_object", id, center });
    }
    if (f.shape === "rect") {
      commands.push({ op: "rotate_object", id, rotation_deg: ((f.rotation_deg ?? 0) - sign * 90 + 720) % 360 });
    }
  }
  return commands;
}

// Search the adjacent strips first. Never place a new copy right on top of an original.
export function copyOffset(items: Movable[], existing: LayoutObject[], contains: (point: Point) => boolean): Point | null {
  if (!items.length) return null;
  const [x0, y0, x1, y1] = enclosing(items);
  const width = Math.ceil((x1 - x0) * 10 - 1e-6) / 10 + .2;
  const depth = Math.ceil((y1 - y0) * 10 - 1e-6) / 10 + .2;
  const boxes = existing.map(bounds), source = items.map(bounds);
  const directions = [[1, 0], [-1, 0], [0, -1], [0, 1], [1, -1], [-1, -1], [1, 1], [-1, 1]];
  for (const extra of [0, .5, 1, 2, 3]) {
    for (const [a, b] of directions) {
      const dx = a * (width + extra), dy = b * (depth + extra);
      if (source.every(([l, d, r, u]) => {
        const x = l + dx, y = d + dy, right = r + dx, top = u + dy;
        return contains([x, y]) && contains([right, y]) && contains([right, top]) && contains([x, top]) &&
          !boxes.some(([p, q, s, t]) => x < s && right > p && y < t && top > q);
      })) return [dx, dy];
    }
  }
  return null;
}
