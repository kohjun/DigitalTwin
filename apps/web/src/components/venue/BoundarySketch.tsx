"use client";

import { useRef, useState, type FormEvent } from "react";
import type { Point } from "@/lib/api";
import { dist, pointAlongBearing, round3, roundPoint } from "@/lib/plan-geometry";
import "./spatial-drawing.css";

export default function BoundarySketch({ points, onPoints, kind, onKind, onFinish, problem }: {
  points: Point[]; onPoints: (points: Point[]) => void;
  kind: string; onKind: (kind: string) => void; onFinish: (points: Point[]) => void; problem: string;
}) {
  const [heading, setHeading] = useState("0");
  const lengthInput = useRef<HTMLInputElement>(null);
  const last = points.at(-1);
  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    if (!last) {
      onPoints([roundPoint([Number(data.get("x")), Number(data.get("y"))])]);
    } else {
      const next = pointAlongBearing(last, Number(data.get("length")), Number(heading));
      if (points.length >= 3 && dist(next, points[0]) < .0005) { onFinish(points); return; }
      onPoints([...points, next]);
    }
    requestAnimationFrame(() => { lengthInput.current?.focus(); lengthInput.current?.select(); });
  }
  return <div className="drawing-fields">
    <h3>치수로 경계 그리기</h3>
    <label>공간 종류<select className="et-select" value={kind} onChange={e => onKind(e.target.value)}>
      <option value="hall">실내 공간</option><option value="outdoor">야외 부지·테라스</option>
    </select></label>
    <form onSubmit={add} aria-label="경계 치수 입력">
      {!last ? <>
        <p>시작점을 도면에서 누르거나 미터 좌표로 지정하세요.</p>
        <div className="drawing-pair">{["x", "y"].map(axis => <label key={axis}>시작 {axis.toUpperCase()} (m)
          <input className="et-input" name={axis} type="number" step=".001" defaultValue="0" required /></label>)}</div>
        <button className="et-btn et-btn--secondary">시작점 지정</button>
      </> : <>
        <p>현재 점 ({last.join(", ")}) m · 동쪽 0°, 북쪽 90°</p>
        <div className="drawing-pair"><label>다음 변 길이 (m)<input ref={lengthInput} className="et-input" name="length" type="number"
          step=".001" min=".001" required /></label>
          <label>방향각 (°)<input className="et-input" name="heading" type="number" step="any" value={heading}
            onChange={e => setHeading(e.target.value)} required /></label></div>
        <button className="et-btn et-btn--secondary">변 추가</button>
      </>}
    </form>
    {points.length > 1 && <p>{points.length - 1}개 변 입력 · 시작점까지 {round3(dist(points[0], last!))} m</p>}
    {!!points.length && <div className="drawing-actions">
      <button type="button" className="et-btn et-btn--secondary" onClick={() => onPoints(points.slice(0, -1))}>마지막 점 되돌리기</button>
      <button type="button" className="et-btn et-btn--primary" onClick={() => onFinish(points)}>경계 닫기</button>
    </div>}
    {problem && <p role="alert">{problem}</p>}
  </div>;
}
