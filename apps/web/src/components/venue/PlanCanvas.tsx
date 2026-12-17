"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { SurveyContours } from "./SurveyContours";
import type { Column, DxfPreview, EditorState, FixedObject, Floor, Opening, Point, RectFootprint, Space, VersionOut } from "@/lib/api";
import {
  connectedSpace,
  dist,
  doorFrame,
  edgeOf,
  nearestEdge,
  newId,
  rectCorners,
  rectPoints,
  round3,
  roundPoint,
  underlayScale,
} from "@/lib/plan-geometry";
import type { Selection, Tool } from "@/lib/plan-types";

type View = { scale: number; ox: number; oy: number };
type Drag =
  | { type: "pan"; x: number; y: number; ox: number; oy: number }
  | { type: "vertex"; spaceId: string; index: number }
  | { type: "door"; id: string }
  | { type: "move"; kind: "column" | "fixed" | "safety"; id: string }
  | { type: "rect"; a: Point; b: Point }
  | null;

const GRID_M = 0.05;
const SNAP_PX = 10;
const DOOR_PICK_PX = 16;

function polygonPath(points: Point[], toScreen: (p: Point) => Point): string {
  return `${points.map((p, i) => `${i ? "L" : "M"}${toScreen(p).join(" ")}`).join(" ")} Z`;
}

function footprintRect(column: Column | FixedObject): RectFootprint | null {
  return column.footprint.shape === "rect" ? column.footprint : null;
}

function ConnectionMark({ link, target, toScreen, scale }: {
  link: VersionOut["vertical_links"][number]; target: string; toScreen: (p: Point) => Point; scale: number;
}) {
  if (!link.from_pos || !link.to_pos) return null;
  const [x, y] = toScreen(link.from_pos), [endX, endY] = toScreen(link.to_pos);
  const dx = endX - x, dy = endY - y, length = Math.hypot(dx, dy);
  const halfWidth = link.width_m * scale / 2;
  const count = link.kind === "stairs" ? link.step_count : 0;
  const name = link.kind === "stairs" ? "계단" : "경사로";
  const label = [target, count ? `${count}단` : name, `폭 ${link.width_m.toFixed(2)} m`].join(" · ");
  const lines = count ? Array.from({ length: count - 1 }, (_, i) => {
    const offset = (i + 1) * length / count;
    return `M${offset},${-halfWidth}v${2 * halfWidth}`;
  }).join(" ") : "";
  return <g role="img" aria-label={label} pointerEvents="none">
    <title>{label}</title>
    <g transform={`translate(${x} ${y}) rotate(${Math.atan2(dy, dx) * 180 / Math.PI})`}>
      <rect y={-halfWidth} width={length} height={halfWidth * 2} fill="#e9efdf" stroke="#577052" />
      <path d={lines} fill="none" stroke="#9aac8b" />
      <path d={`M0,0H${length}m-6,-4 6,4 -6,4`} fill="none" stroke="#325c3f" strokeWidth="2" />
    </g>
    <text x={x + dx / 2} y={y + dy / 2 + halfWidth + 16} textAnchor="middle" fontSize="12"
      stroke="#fafbf7" strokeWidth="3" paintOrder="stroke" fill="#304b38">{label}</text>
  </g>;
}

export default function PlanCanvas({
  floor,
  version,
  editor,
  dxf,
  imageUrl,
  tool,
  draft, setDraft, closeDraft,
  selection,
  readOnly,
  measuredRefs,
  spans,
  onSelect,
  onFloor,
  onCalibrate,
  onSpan,
}: {
  floor: Floor;
  version: VersionOut;
  editor: EditorState;
  dxf: DxfPreview | null;
  imageUrl: string | null;
  tool: Tool;
  draft: Point[]; setDraft: (points: Point[]) => void; closeDraft: (points: Point[]) => void;
  selection: Selection;
  readOnly: boolean;
  measuredRefs: Set<string>;
  spans: [Point, Point][];
  onSelect: (selection: Selection) => void;
  onFloor: (next: Floor, commit: boolean) => void;
  onCalibrate: (p1: Point, p2: Point) => void;
  onSpan: (a: Point, b: Point) => void;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ width: 800, height: 600 });
  const [view, setView] = useState<View | null>(null);
  const dragOrigin = useRef<Point | null>(null);
  const hasDragged = useRef(false);
  const [first, setFirst] = useState<Point | null>(null);
  const [cursor, setCursor] = useState<Point | null>(null);
  const [drag, setDrag] = useState<Drag>(null);
  const [snapped, setSnapped] = useState(false);

  const spaces = floor.spaces as Space[];
  const connections = useMemo(() => version.vertical_links.filter(link => link.from_pos && link.to_pos &&
    (link.from_floor === floor.id || link.to_floor === floor.id)), [version.vertical_links, floor.id]);
  const underlay = editor.underlay ?? null;
  const [scaleX, scaleY] = underlayScale(editor.calibrations ?? []);
  const imageSize = underlay && underlay.image_size[0] > 0 ? (underlay.image_size as Point) : null;

  const toScreen = useCallback((p: Point): Point => (view ? [view.ox + p[0] * view.scale, view.oy - p[1] * view.scale] : [0, 0]), [view]);
  const toWorld = useCallback(
    (x: number, y: number): Point => (view ? [(x - view.ox) / view.scale, (view.oy - y) / view.scale] : [0, 0]),
    [view],
  );

  const contentBounds = useMemo((): [number, number, number, number] => {
    const points: Point[] = spaces.flatMap((s) => s.boundary as Point[]);
    points.push(...draft);
    for (const link of connections) points.push(link.from_pos!, link.to_pos!);
    if (imageSize) points.push([0, 0], [imageSize[0] * scaleX, imageSize[1] * scaleY]);
    if (dxf) for (const polygon of dxf.polygons) points.push(...(polygon as Point[]));
    if (dxf) for (const l of dxf.lines) points.push([l[0], l[1]], [l[2], l[3]]);
    if (points.length === 0) return [0, 0, 30, 20];
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }, [spaces, imageSize, scaleX, scaleY, dxf, draft, connections]);

  const fit = useCallback(() => {
    const [x0, y0, x1, y1] = contentBounds;
    const margin = 56;
    const scale = Math.min(Math.max(1, size.width - margin * 2) / Math.max(x1 - x0, 1), Math.max(1, size.height - margin * 2) / Math.max(y1 - y0, 1));
    setView({
      scale,
      ox: (size.width - (x1 - x0) * scale) / 2 - x0 * scale,
      oy: (size.height + (y1 - y0) * scale) / 2 + y0 * scale,
    });
  }, [contentBounds, size]);

  useLayoutEffect(() => {
    if (!svg.current) return;
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(svg.current);
    return () => observer.disconnect();
  }, []);

  const hasContent = spaces.length > 0 || imageSize !== null || dxf !== null;
  const fittedFor = useRef("");
  useEffect(() => {
    // 처음 내용이 생기거나 도면이 바뀔 때만 화면에 맞춥니다. 편집 중에는 시점을 유지합니다.
    const key = `${hasContent}|${underlay?.asset_id ?? ""}|${scaleX}|${scaleY}|${size.width > 0}`;
    if (fittedFor.current === key) return;
    fittedFor.current = key;
    fit();
  }, [hasContent, underlay?.asset_id, scaleX, scaleY, size, fit]);

  const lastDraft = useRef<Point | undefined>(undefined);
  useEffect(() => {
    const last = draft.at(-1);
    if (last === lastDraft.current || !view) return;
    lastDraft.current = last;
    if (!last) return;
    const [x, y] = toScreen(last);
    if (x < 16 || x > size.width - 16 || y < 16 || y > size.height - 16) fit();
  }, [draft, view, toScreen, size, fit]);

  useEffect(() => {
    const element = svg.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const factor = Math.exp(-event.deltaY * 0.0012);
      setView((v) => {
        if (!v) return v;
        const scale = Math.min(800, Math.max(4, v.scale * factor));
        const ratio = scale / v.scale;
        return { scale, ox: x - (x - v.ox) * ratio, oy: y - (y - v.oy) * ratio };
      });
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, []);

  const resetDraft = useCallback(() => {
    setDraft([]);
    setFirst(null);
    setDrag(null);
  }, [setDraft]);

  useEffect(() => resetDraft(), [tool, resetDraft]);

  const source = imageSize || dxf ? ("drawing" as const) : ("estimated" as const);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.target instanceof HTMLElement && event.target.closest("input,select,textarea,button,form,summary,a")) return;
      if (event.key === "Escape") resetDraft();
      if (event.key === "Enter" && draft.length >= 3) closeDraft(draft);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [draft, closeDraft, resetDraft]);

  const snap = useCallback(
    (raw: Point, from?: Point | null): { point: Point; hit: boolean } => {
      if (!view) return { point: raw, hit: false };
      const radius = SNAP_PX / view.scale;
      for (const vertex of [...spaces.flatMap((s) => s.boundary as Point[]), ...draft]) {
        if (dist(vertex, raw) <= radius) return { point: vertex, hit: true };
      }
      const point: Point = [round3(Math.round(raw[0] / GRID_M) * GRID_M), round3(Math.round(raw[1] / GRID_M) * GRID_M)];
      if (from) {
        const dx = Math.abs(point[0] - from[0]);
        const dy = Math.abs(point[1] - from[1]);
        if (dy < dx * 0.12) point[1] = from[1];
        else if (dx < dy * 0.12) point[0] = from[0];
      }
      return { point, hit: false };
    },
    [view, spaces, draft],
  );

  function pointerXY(event: ReactPointerEvent): [number, number] {
    const rect = svg.current!.getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top];
  }

  function placeOpening(kind: "door" | "window", world: Point) {
    if (!view) return;
    const hit = nearestEdge(spaces, world);
    if (!hit || hit.distance > DOOR_PICK_PX / view.scale) return;
    const width = kind === "door" ? 0.9 : 1.5;
    const offset_m = round3(Math.max(0, Math.min(hit.length - width, hit.along - width / 2)));
    if (hit.length < width) return;
    const frame = doorFrame(hit.space.boundary as Point[], { edge_index: hit.index, offset_m, width_m: width });
    const id = newId(kind === "door" ? "op" : "win");
    const opening: Opening =
      kind === "door"
        ? {
            id,
            kind,
            space_id: hit.space.id,
            edge_index: hit.index,
            offset_m,
            width_m: width,
            height_m: 2.1,
            connects_to: frame ? connectedSpace(spaces, hit.space, frame) : "outside",
            roles: [],
            passable: true,
            swing: { hinge: "start", direction: "into_space", leaves: 1 },
            source,
          }
        : { id, kind, space_id: hit.space.id, edge_index: hit.index, offset_m, width_m: width, height_m: 1.2, sill_m: 0.9, roles: [], passable: false, source };
    onFloor({ ...floor, openings: [...(floor.openings ?? []), opening] }, true);
    onSelect({ kind: "opening", id });
  }

  function finishRect(a: Point, b: Point) {
    if (dist(a, b) < 0.1) return;
    const corners = rectPoints(a, b).map(roundPoint);
    if (tool === "rect") {
      closeDraft(corners);
    } else if (tool === "nogo") {
      const id = newId("ng");
      onFloor({ ...floor, no_go_zones: [...(floor.no_go_zones ?? []), { id, boundary: corners, reason: "통행 금지" }] }, true);
      onSelect({ kind: "nogo", id });
    } else if (tool === "zone") {
      const id = newId("fz");
      onFloor(
        { ...floor, floor_zones: [...(floor.floor_zones ?? []), { id, kind: "step", boundary: corners, level_m: 0.3, walkable: false, source }] },
        true,
      );
      onSelect({ kind: "zone", id });
    } else if (tool === "fixed") {
      const id = newId("fx");
      const [p, , q] = corners;
      const footprint: RectFootprint = {
        shape: "rect",
        center: [round3((p[0] + q[0]) / 2), round3((p[1] + q[1]) / 2)],
        size: [round3(q[0] - p[0]), round3(q[1] - p[1])],
        rotation_deg: 0,
      };
      onFloor(
        { ...floor, fixed_objects: [...(floor.fixed_objects ?? []), { id, kind: "counter", footprint, height_m: 1.1, mobility: "fixed", source }] },
        true,
      );
      onSelect({ kind: "fixed", id });
    }
  }

  function worldToImage(p: Point): Point {
    return [round3(p[0] / scaleX), round3((imageSize ? imageSize[1] : 0) - p[1] / scaleY)];
  }

  function handleDown(event: ReactPointerEvent<SVGSVGElement>) {
    if (!view) return;
    const [x, y] = pointerXY(event);
    const raw = toWorld(x, y);
    svg.current?.setPointerCapture(event.pointerId);
    if (event.button === 1 || tool === "select" || readOnly) {
      if (event.button === 0) onSelect(null);
      setDrag({ type: "pan", x, y, ox: view.ox, oy: view.oy });
      return;
    }
    const { point } = snap(raw, draft[draft.length - 1]);
    switch (tool) {
      case "space":
        if (draft.length >= 3 && dist(point, draft[0]) <= SNAP_PX / view.scale) closeDraft(draft);
        else setDraft([...draft, point]);
        break;
      case "rect":
      case "nogo":
      case "zone":
      case "fixed":
        setDrag({ type: "rect", a: point, b: point });
        break;
      case "door":
      case "window":
        placeOpening(tool, raw);
        break;
      case "column": {
        const id = newId("col");
        const footprint: RectFootprint = { shape: "rect", center: point, size: [0.5, 0.5], rotation_deg: 0 };
        onFloor({ ...floor, columns: [...(floor.columns ?? []), { id, footprint, source }] }, true);
        onSelect({ kind: "column", id });
        break;
      }
      case "safety": {
        const id = newId("sa");
        onFloor({ ...floor, safety_assets: [...(floor.safety_assets ?? []), { id, kind: "extinguisher", position: point }] }, true);
        onSelect({ kind: "safety", id });
        break;
      }
      case "calibrate":
        if (!imageSize) break;
        if (!first) setFirst(raw);
        else {
          onCalibrate(worldToImage(first), worldToImage(raw));
          setFirst(null);
        }
        break;
      case "span":
        if (!first) setFirst(point);
        else {
          onSpan(first, point);
          setFirst(null);
        }
        break;
      default:
        break;
    }
  }

  function applyDrag(world: Point, commit: boolean) {
    if (!drag) return;
    if (drag.type === "vertex") {
      const { point } = snap(world);
      const next = spaces.map((s) =>
        s.id === drag.spaceId ? { ...s, boundary: (s.boundary as Point[]).map((p, i) => (i === drag.index ? roundPoint(point) : p)) } : s,
      );
      onFloor({ ...floor, spaces: next }, commit);
    } else if (drag.type === "door") {
      const openings = (floor.openings ?? []).map((o) => {
        if (o.id !== drag.id) return o;
        const space = spaces.find((s) => s.id === o.space_id);
        if (!space) return o;
        const [a, b] = edgeOf(space.boundary as Point[], o.edge_index);
        const length = dist(a, b);
        const along = ((world[0] - a[0]) * (b[0] - a[0]) + (world[1] - a[1]) * (b[1] - a[1])) / length;
        return { ...o, offset_m: round3(Math.max(0, Math.min(length - o.width_m, along - o.width_m / 2))) };
      });
      onFloor({ ...floor, openings }, commit);
    } else if (drag.type === "move") {
      const { point } = snap(world);
      if (drag.kind === "safety") {
        onFloor({ ...floor, safety_assets: (floor.safety_assets ?? []).map((a) => (a.id === drag.id ? { ...a, position: point } : a)) }, commit);
      } else if (drag.kind === "column") {
        onFloor(
          { ...floor, columns: (floor.columns ?? []).map((c) => (c.id === drag.id ? { ...c, footprint: { ...c.footprint, center: point } as Column["footprint"] } : c)) },
          commit,
        );
      } else {
        onFloor(
          {
            ...floor,
            fixed_objects: (floor.fixed_objects ?? []).map((f) => (f.id === drag.id ? { ...f, footprint: { ...f.footprint, center: point } as FixedObject["footprint"] } : f)),
          },
          commit,
        );
      }
    }
  }

  function handleMove(event: ReactPointerEvent<SVGSVGElement>) {
    const [x, y] = pointerXY(event);
    const raw = toWorld(x, y);
    const { point, hit } = snap(raw, tool === "space" ? draft[draft.length - 1] : tool === "span" ? first : null);
    setCursor(tool === "calibrate" ? raw : point);
    setSnapped(hit);
    if (!drag) return;
    if (drag.type === "pan") {
      setView((v) => (v ? { ...v, ox: drag.ox + x - drag.x, oy: drag.oy + y - drag.y } : v));
    } else if (drag.type === "rect") {
      setDrag({ ...drag, b: point });
    } else if (dragOrigin.current && (hasDragged.current || dist(dragOrigin.current, [x, y]) >= 3)) {
      hasDragged.current = true;
      applyDrag(raw, false);
    }
  }

  function handleUp(event: ReactPointerEvent<SVGSVGElement>) {
    if (drag?.type === "rect") {
      finishRect(drag.a, drag.b);
    } else if (drag && drag.type !== "pan") {
      const [x, y] = pointerXY(event);
      if (hasDragged.current || dragOrigin.current && dist(dragOrigin.current, [x, y]) >= 3) applyDrag(toWorld(x, y), true);
    }
    dragOrigin.current = null;
    hasDragged.current = false;
    setDrag(null);
  }

  function startDrag(event: ReactPointerEvent, nextDrag: Drag, nextSelection: Selection) {
    if (tool !== "select" || event.button !== 0) return;
    event.stopPropagation();
    onSelect(nextSelection);
    if (!readOnly && nextDrag) {
      dragOrigin.current = pointerXY(event);
      hasDragged.current = false;
      svg.current?.setPointerCapture(event.pointerId);
      setDrag(nextDrag);
    }
  }

  const isSelected = (kind: string, id: string) => selection !== null && selection.kind === kind && selection.id === id;
  const selectedSpaceId = selection && (selection.kind === "space" || selection.kind === "edge") ? selection.id : null;

  const grid = useMemo((): ReactNode => {
    if (!view) return null;
    const step = view.scale < 1 ? 10 ** Math.ceil(Math.log10(12 / view.scale)) : view.scale < 8 ? 10 : view.scale < 20 ? 5 : 1;
    const [x0, y1] = [(0 - view.ox) / view.scale, view.oy / view.scale];
    const [x1, y0] = [(size.width - view.ox) / view.scale, (view.oy - size.height) / view.scale];
    const lines: ReactNode[] = [];
    for (let x = Math.ceil(x0 / step) * step; x <= x1; x += step) {
      const sx = view.ox + x * view.scale;
      lines.push(<line key={`x${x}`} x1={sx} x2={sx} y1={0} y2={size.height} className={x % (step * 5) === 0 ? "grid major" : "grid"} />);
    }
    for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) {
      const sy = view.oy - y * view.scale;
      lines.push(<line key={`y${y}`} y1={sy} y2={sy} x1={0} x2={size.width} className={y % (step * 5) === 0 ? "grid major" : "grid"} />);
    }
    return lines;
  }, [view, size]);

  const hint =
    tool === "space"
      ? "클릭으로 꼭짓점을 찍고 첫 점을 누르거나 Enter로 닫습니다. Esc는 취소입니다."
      : tool === "calibrate"
        ? imageSize
          ? "도면에서 치수를 아는 구간의 양 끝을 클릭하세요."
          : "먼저 이미지나 PDF 도면을 올리세요."
        : tool === "door" || tool === "window"
          ? "공간의 경계선을 클릭해 놓습니다."
          : tool === "span"
            ? "통로의 양쪽 벽을 차례로 클릭합니다."
            : tool === "select"
              ? "도형을 눌러 선택하고, 빈 곳을 끌어 화면을 옮기고, 휠로 확대합니다."
              : tool === "column" || tool === "safety"
                ? "클릭한 위치에 놓습니다."
                : "끌어서 영역을 그립니다.";

  const previewFrom = tool === "space" ? draft[draft.length - 1] : first;

  return (
    <div className="plan">
      <svg
        ref={svg}
        className={`plan-svg tool-${tool}`}
        onPointerDown={handleDown}
        onPointerMove={handleMove}
        onPointerLeave={() => setCursor(null)}
        onPointerUp={handleUp}
        onDoubleClick={() => {
          if (tool !== "space" || draft.length < 3) return;
          const duplicate = dist(draft[draft.length - 1], draft[draft.length - 2]) < .0005;
          closeDraft(duplicate ? draft.slice(0, -1) : draft);
        }}
      >
        {view && (
          <>
            {grid}
            {imageUrl && imageSize && (
              <image
                href={imageUrl}
                x={view.ox}
                y={view.oy - imageSize[1] * scaleY * view.scale}
                width={imageSize[0] * scaleX * view.scale}
                height={imageSize[1] * scaleY * view.scale}
                opacity={underlay?.opacity ?? 0.6}
                preserveAspectRatio="none"
              />
            )}
            {dxf?.lines.map((l, i) => (
              <line key={i} x1={toScreen([l[0], l[1]])[0]} y1={toScreen([l[0], l[1]])[1]} x2={toScreen([l[2], l[3]])[0]} y2={toScreen([l[2], l[3]])[1]} className="dxf-line" />
            ))}
            {dxf?.polygons.map((polygon, i) => (
              <path key={i} d={polygonPath(polygon as Point[], toScreen)} className="dxf-polygon" />
            ))}

            {spaces.map((space) => {
              const boundary = space.boundary as Point[];
              return (
                <g key={space.id}>
                  <path
                    d={polygonPath(boundary, toScreen)}
                    className={selectedSpaceId === space.id ? "space selected" : "space"}
                    onPointerDown={(e) => startDrag(e, null, { kind: "space", id: space.id })}
                  />
                  {boundary.map((_, index) => {
                    const [a, b] = edgeOf(boundary, index);
                    const [sa, sb] = [toScreen(a), toScreen(b)];
                    const measured = measuredRefs.has(`space/${space.id}/edge/${index}`);
                    const edgeSelected = selection?.kind === "edge" && selection.id === space.id && selection.index === index;
                    const midX = (sa[0] + sb[0]) / 2;
                    const midY = (sa[1] + sb[1]) / 2;
                    return (
                      <g key={index}>
                        <line x1={sa[0]} y1={sa[1]} x2={sb[0]} y2={sb[1]} className={edgeSelected ? "edge selected" : measured ? "edge measured" : "edge"} />
                        <line
                          x1={sa[0]}
                          y1={sa[1]}
                          x2={sb[0]}
                          y2={sb[1]}
                          className="edge-hit"
                          onPointerDown={(e) => startDrag(e, null, { kind: "edge", id: space.id, index })}
                        />
                        {view.scale > 12 && (
                          <text x={midX} y={midY - 6} className={measured ? "dim measured" : "dim"}>
                            {dist(a, b).toFixed(2)}
                          </text>
                        )}
                      </g>
                    );
                  })}
                  {selectedSpaceId === space.id &&
                    !readOnly &&
                    boundary.map((p, index) => (
                      <circle
                        key={index}
                        cx={toScreen(p)[0]}
                        cy={toScreen(p)[1]}
                        r={5}
                        className="vertex"
                        onPointerDown={(e) => startDrag(e, { type: "vertex", spaceId: space.id, index }, { kind: "space", id: space.id })}
                      />
                    ))}
                  <text x={toScreen(boundary[0])[0] + 8} y={toScreen(boundary[0])[1] - 8} className="space-name">
                    {space.name}
                  </text>
                </g>
              );
            })}

            {(floor.floor_zones ?? []).map((zone) => <g key={zone.id}>
              <path
                key={zone.id}
                d={polygonPath(zone.boundary as Point[], toScreen)}
                className={isSelected("zone", zone.id) ? "zone selected" : "zone"}
                onPointerDown={(e) => startDrag(e, null, { kind: "zone", id: zone.id })}
              />
              {zone.survey && <SurveyContours survey={zone.survey} project={toScreen}/>}
            </g>)}
            {(floor.no_go_zones ?? []).map((zone) => (
              <path
                key={zone.id}
                d={polygonPath(zone.boundary as Point[], toScreen)}
                className={isSelected("nogo", zone.id) ? "nogo selected" : "nogo"}
                onPointerDown={(e) => startDrag(e, null, { kind: "nogo", id: zone.id })}
              />
            ))}
            {(floor.fixed_objects ?? []).map((item) => {
              const rect = footprintRect(item);
              if (!rect) return null;
              return (
                <path
                  key={item.id}
                  d={polygonPath(rectCorners(rect), toScreen)}
                  className={isSelected("fixed", item.id) ? "fixed selected" : "fixed"}
                  onPointerDown={(e) => startDrag(e, { type: "move", kind: "fixed", id: item.id }, { kind: "fixed", id: item.id })}
                />
              );
            })}
            {(floor.columns ?? []).map((column) => {
              const rect = footprintRect(column);
              if (!rect) return null;
              return (
                <path
                  key={column.id}
                  d={polygonPath(rectCorners(rect), toScreen)}
                  className={isSelected("column", column.id) ? "column selected" : "column"}
                  onPointerDown={(e) => startDrag(e, { type: "move", kind: "column", id: column.id }, { kind: "column", id: column.id })}
                />
              );
            })}
            {(floor.openings ?? []).map((opening) => {
              const space = spaces.find((s) => s.id === opening.space_id);
              const frame = space ? doorFrame(space.boundary as Point[], opening) : null;
              if (!frame) return null;
              const [a, b] = [toScreen(frame.start), toScreen(frame.end)];
              const selected = isSelected("opening", opening.id);
              const swing = opening.swing;
              const arcs: string[] = [];
              if (opening.kind === "door" && swing) {
                const side = swing.direction === "into_space" ? -1 : 1;
                const leaves = swing.leaves ?? 1;
                const radius = opening.width_m / leaves;
                const hinges: { at: Point; sign: number }[] =
                  leaves === 2
                    ? [
                        { at: frame.start, sign: 1 },
                        { at: frame.end, sign: -1 },
                      ]
                    : swing.hinge === "start"
                      ? [{ at: frame.start, sign: 1 }]
                      : [{ at: frame.end, sign: -1 }];
                for (const { at, sign } of hinges) {
                  const samples: string[] = [];
                  for (let i = 0; i <= 12; i += 1) {
                    const t = (i / 12) * (Math.PI / 2);
                    const p: Point = [
                      at[0] + radius * (Math.cos(t) * sign * frame.dir[0] + Math.sin(t) * side * frame.normal[0]),
                      at[1] + radius * (Math.cos(t) * sign * frame.dir[1] + Math.sin(t) * side * frame.normal[1]),
                    ];
                    samples.push(toScreen(p).join(" "));
                  }
                  arcs.push(`M${toScreen(at).join(" ")} L${samples.reverse().join(" L")}`);
                }
              }
              return (
                <g key={opening.id}>
                  {arcs.map((d, i) => (
                    <path key={i} d={d} className="door-arc" />
                  ))}
                  <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} className={`opening ${opening.kind}${selected ? " selected" : ""}`} />
                  <line
                    x1={a[0]}
                    y1={a[1]}
                    x2={b[0]}
                    y2={b[1]}
                    className="edge-hit"
                    onPointerDown={(e) => startDrag(e, { type: "door", id: opening.id }, { kind: "opening", id: opening.id })}
                  />
                </g>
              );
            })}
            {(floor.safety_assets ?? []).map((asset) => (
              <circle
                key={asset.id}
                cx={toScreen(asset.position as Point)[0]}
                cy={toScreen(asset.position as Point)[1]}
                r={6}
                className={isSelected("safety", asset.id) ? "safety selected" : "safety"}
                onPointerDown={(e) => startDrag(e, { type: "move", kind: "safety", id: asset.id }, { kind: "safety", id: asset.id })}
              />
            ))}
            {spans.map(([a, b], i) => (
              <line key={i} x1={toScreen(a)[0]} y1={toScreen(a)[1]} x2={toScreen(b)[0]} y2={toScreen(b)[1]} className="span" />
            ))}

            {connections.map(link => {
              const from = version.floors.find(f => f.id === link.from_floor)?.name;
              const to = version.floors.find(f => f.id === link.to_floor)?.name;
              return <ConnectionMark key={link.id} link={link} target={`${from} → ${to}`} toScreen={toScreen} scale={view.scale} />;
            })}
            {draft.length > 0 && <g pointerEvents="none">
              {draft.length > 2 && <line x1={toScreen(draft[0])[0]} y1={toScreen(draft[0])[1]}
                x2={toScreen(draft[draft.length - 1])[0]} y2={toScreen(draft[draft.length - 1])[1]} stroke="#758678" strokeDasharray="4 5" />}
              <path d={draft.map((p, i) => `${i ? "L" : "M"}${toScreen(p).join(" ")}`).join(" ")} className="draft" />
              {draft.map((p, i) => <circle key={i} cx={toScreen(p)[0]} cy={toScreen(p)[1]} r={i ? 3 : 5} fill="#355f4a" />)}
            </g>}
            {drag?.type === "rect" && <path d={polygonPath(rectPoints(drag.a, drag.b), toScreen)} className="draft" />}
            {previewFrom && cursor && (
              <>
                <line x1={toScreen(previewFrom)[0]} y1={toScreen(previewFrom)[1]} x2={toScreen(cursor)[0]} y2={toScreen(cursor)[1]} className="draft" />
                <text x={toScreen(cursor)[0] + 12} y={toScreen(cursor)[1] - 10} className="dim live">
                  {dist(previewFrom, cursor).toFixed(2)}m
                </text>
              </>
            )}
            {cursor && tool !== "select" && <circle cx={toScreen(cursor)[0]} cy={toScreen(cursor)[1]} r={snapped ? 6 : 3} className={snapped ? "cursor hit" : "cursor"} />}
          </>
        )}
      </svg>
      <p className="plan-hint">{hint}</p>
      <button type="button" className="plan-fit" onClick={fit}>
        화면 맞춤
      </button>
    </div>
  );
}
