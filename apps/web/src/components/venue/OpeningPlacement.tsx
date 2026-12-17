"use client";

import { useState, type FormEvent } from "react";
import type { Floor, Opening, Point, Space } from "@/lib/api";
import { connectedSpace, dist, doorFrame, edgeOf, newId, round3 } from "@/lib/plan-geometry";
import "./spatial-drawing.css";

function WallPreview({ boundary, edge, offset, width, end }: { boundary: Point[]; edge: number; offset: number; width: number; end: boolean }) {
  const xs = boundary.map(p => p[0]), ys = boundary.map(p => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const scale = Math.min(196 / (maxX - minX || 1), 94 / (maxY - minY || 1));
  const x = (p: Point) => 120 + (p[0] - (minX + maxX) / 2) * scale;
  const y = (p: Point) => 64 - (p[1] - (minY + maxY) / 2) * scale;
  const [a, b] = edgeOf(boundary, edge), corner = end ? b : a;
  const span = width > 0 && offset >= 0 && offset + width <= dist(a, b) + 1e-9 ? doorFrame(boundary, { edge_index: edge, offset_m: offset, width_m: width }) : null;
  return <svg className="wall-preview" viewBox="0 0 240 128" role="img" aria-label={`${edge + 1}번 변과 ${end ? "끝점" : "시작점"} 기준 개구부 위치`}>
    <polygon points={boundary.map(p => x(p) + "," + y(p)).join(" ")} fill="#eee7db" stroke="#83907f" />
    <line x1={x(a)} y1={y(a)} x2={x(b)} y2={y(b)} stroke="#314e3d" strokeWidth="3" />
    {span && <line x1={x(span.start)} y1={y(span.start)} x2={x(span.end)} y2={y(span.end)} stroke="#b05a28" strokeWidth="7" />}
    <circle cx={x(corner)} cy={y(corner)} r="4" fill="#314e3d" stroke="white" />
    <text x={x(corner)} y={y(corner) - 7} textAnchor="middle" fontSize="10" fill="#274232">{end ? "끝점" : "시작점"}</text>
  </svg>;
}

export default function OpeningPlacement({ floor, space, opening, initialEdge = 0, readOnly, onSave }: {
  floor: Floor; space: Space; opening?: Opening; initialEdge?: number; readOnly: boolean; onSave: (opening: Opening) => void;
}) {
  const boundary = space.boundary as Point[];
  const [edge, setEdge] = useState(opening?.edge_index ?? initialEdge);
  const [kind, setKind] = useState<Opening["kind"]>(opening?.kind ?? "door");
  const [width, setWidth] = useState(String(opening?.width_m ?? .9));
  const [gap, setGap] = useState(String(opening?.offset_m ?? 0));
  const [fromEnd, setFromEnd] = useState(false);
  const [main, setMain] = useState(false);
  const [problem, setProblem] = useState("");
  const validEdge = edge >= 0 && edge < boundary.length;
  const ends = validEdge ? edgeOf(boundary, edge) : null;
  const length = ends ? dist(...ends) : 0;
  const enteredWidth = width === "" ? NaN : Number(width);
  const distance = gap === "" ? NaN : Number(gap);
  const enteredOffset = fromEnd ? length - enteredWidth - distance : distance;
  if (readOnly && !opening || boundary.length < 2) return null;
  function changeReference(end: boolean) {
    if (gap !== "" && width !== "") setGap(String(round3(length - Number(width) - Number(gap))));
    setFromEnd(end); setProblem("");
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (readOnly) return;
    const w = enteredWidth;
    if (!validEdge || !Number.isFinite(w + distance) || w <= 0 || distance < 0 || distance + w > length + 1e-9) {
      setProblem(`거리와 폭의 합이 벽 길이 ${round3(length)} m 안에 들어와야 합니다.`); return;
    }
    const offset = Math.max(0, enteredOffset);
    const frame = doorFrame(boundary, { edge_index: edge, offset_m: offset, width_m: w });
    if (!frame) { setProblem("길이가 있는 벽을 선택하세요."); return; }
    const oldFrame = opening && doorFrame(boundary, opening);
    const keepConnection = opening && opening.edge_index === edge && oldFrame && opening.connects_to &&
      opening.connects_to !== connectedSpace(floor.spaces, space, oldFrame);
    const target = keepConnection ? opening.connects_to : connectedSpace(floor.spaces, space, frame);
    if (!opening && main && kind === "door" && target !== "outside") {
      setProblem("주 출입구는 시설 외부로 이어지는 벽에 배치하세요."); return;
    }
    const placement = { edge_index: edge, offset_m: offset, width_m: w };
    let next: Opening;
    if (opening) {
      next = { ...opening, ...placement, connects_to: kind === "door" ? target : opening.connects_to };
    } else {
      next = { ...placement, id: newId(kind === "door" ? "op" : "win"), kind, space_id: space.id,
        height_m: kind === "door" ? 2.1 : 1.2, sill_m: kind === "window" ? .9 : null,
        connects_to: kind === "door" ? target : null, passable: kind === "door",
        roles: kind === "door" && main ? ["main_entrance", "entrance", "exit"] : [], source: "estimated" };
    }
    const sill = next.sill_m ?? 0;
    const conflict = floor.openings?.find(o => o.id !== next.id && o.space_id === space.id && o.edge_index === edge &&
      o.offset_m < offset + w - 1e-9 && o.offset_m + o.width_m > offset + 1e-9 &&
      (o.sill_m ?? 0) < sill + next.height_m && (o.sill_m ?? 0) + o.height_m > sill);
    if (conflict) { setProblem(`같은 벽의 기존 ${conflict.kind === "door" ? "문" : "창문"}과 위치가 겹칩니다.`); return; }
    setProblem(""); onSave(next);
  }
  const controls = <form aria-label="개구부 위치와 폭" onSubmit={submit} onChange={() => setProblem("")}>
    {!opening && <label>추가할 종류<select className="et-select" value={kind} onChange={e => setKind(e.target.value as Opening["kind"])}>
      <option value="door">문</option><option value="window">창문</option></select></label>}
    <label>기준 벽<select className="et-select" value={edge} disabled={readOnly} onChange={e => setEdge(Number(e.target.value))}>
      {!validEdge && <option value={edge}>기준 벽 확인 필요</option>}
      {boundary.map((_, i) => <option key={i} value={i}>{i + 1}번 변 · {round3(dist(...edgeOf(boundary, i)))} m</option>)}</select></label>
    {ends && <p>시작 ({ends[0].join(", ")}) → 끝 ({ends[1].join(", ")}) m</p>}
    {ends && <WallPreview boundary={boundary} edge={edge} offset={enteredOffset} width={enteredWidth} end={fromEnd} />}
    <label>거리를 잰 모서리<select className="et-select" value={fromEnd ? "end" : "start"} onChange={e => changeReference(e.target.value === "end")}>
      <option value="start">변의 시작점</option><option value="end">변의 끝점</option></select></label>
    <div className="drawing-pair"><label>가장자리까지 (m)<input className="et-input" type="number" name="distance" required value={gap}
      step="any" min="0" disabled={readOnly} onChange={e => setGap(e.target.value)} /></label>
      <label>개구부 폭 (m)<input className="et-input" type="number" name="width" required value={width}
        step="any" min=".001" disabled={readOnly} onChange={e => setWidth(e.target.value)} /></label></div>
    {!opening && kind === "door" && <label className="check"><input type="checkbox" checked={main}
      onChange={e => setMain(e.target.checked)} />주 출입구로 사용</label>}
    {problem && <p role="alert">{problem}</p>}
    {!readOnly && <button className="et-btn et-btn--secondary">{opening ? "위치·폭 적용" : kind === "door" ? "문 추가" : "창문 추가"}</button>}
  </form>;
  return opening ? <div className="opening-placement">{controls}</div> :
    <details className="opening-placement"><summary>문·창문 치수로 추가</summary>{controls}</details>;
}
