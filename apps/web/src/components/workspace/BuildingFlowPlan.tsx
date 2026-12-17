"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { components } from "@edt/api-types";
import type { Point } from "@/lib/api";
import "./building-flow-plan.css";

type FullReport = components["schemas"]["BuildingFlowResponse"];
type Report = Pick<FullReport, "plans" | "result"> & {
  floors: { floor_id: string; floor_name: string; revision?: number }[];
};
type Plan = Report["plans"][number];
type Leg = Report["result"]["groups"][number]["legs"][number];
const meters = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 2 });
const walkColor = "#225d51";
const flightColor = "#98522e";

function drawFloor(canvas: HTMLCanvasElement, plan: Plan, legs: Leg[]) {
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (!width || !height) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.scale(canvas.width / width, canvas.height / height);
  const floorLegs = legs.filter(leg => leg.from_floor === plan.floor_id || leg.to_floor === plan.floor_id);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  function include([x,y]: Point) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  for (const polygon of plan.polygons) polygon.outer.forEach(include);
  for (const leg of floorLegs) leg.points.forEach(include);
  if (!Number.isFinite(minX)) return;
  const spanX = maxX-minX, spanY = maxY-minY;
  const scale = Math.min((width-42)/Math.max(.1, spanX), (height-64)/Math.max(.1, spanY));
  const left = (width-spanX*scale)/2, top = (height-20-spanY*scale)/2;
  const project = ([x,y]: Point): Point => [left+(x-minX)*scale, top+(maxY-y)*scale];
  function trace(points: Point[]) {
    points.forEach((point, i) => {
      const [x,y] = project(point);
      if (i === 0) ctx!.moveTo(x,y);
      else ctx!.lineTo(x,y);
    });
  }
  ctx.lineJoin = "round"; ctx.lineCap = "round";
  for (const polygon of plan.polygons) {
    ctx.beginPath();
    for (const ring of [polygon.outer, ...polygon.holes]) { trace(ring); ctx.closePath(); }
    ctx.fillStyle = "#e0e8da"; ctx.fill("evenodd");
    ctx.strokeStyle = "#82947f"; ctx.lineWidth = 1.2; ctx.stroke();
  }
  for (const leg of floorLegs) {
    ctx.beginPath(); trace(leg.points);
    ctx.setLineDash([]); ctx.strokeStyle = "#fffef8"; ctx.lineWidth = 6; ctx.stroke();
    const crossing = leg.from_floor !== leg.to_floor;
    ctx.strokeStyle = crossing ? flightColor : walkColor;
    ctx.lineWidth = 3; ctx.setLineDash(crossing ? [6,4] : []); ctx.stroke(); ctx.setLineDash([]);
    if (crossing && leg.points.length) {
      const point = leg.from_floor === plan.floor_id ? leg.points[0] : leg.points[leg.points.length-1];
      const [x,y] = project(point);
      ctx.strokeStyle = flightColor; ctx.lineWidth = 2;
      ctx.fillStyle = "#fff6e8"; ctx.fillRect(x-4,y-4,8,8); ctx.strokeRect(x-4,y-4,8,8);
    }
  }
  const first = legs[0], last = legs.at(-1);
  for (const [point, filled] of [
    [first?.from_floor === plan.floor_id ? first.points[0] : undefined, true],
    [last?.to_floor === plan.floor_id ? last.points.at(-1) : undefined, false],
  ] as const) {
    if (!point) continue;
    const [x,y] = project(point);
    ctx.beginPath(); ctx.arc(x,y,5,0,Math.PI*2);
    ctx.fillStyle = filled ? walkColor : "#fffef8"; ctx.fill();
    ctx.strokeStyle = filled ? "#fffef8" : walkColor; ctx.lineWidth = 2; ctx.stroke();
  }
  const target = Math.min(80, width/3)/scale, power = 10**Math.floor(Math.log10(target));
  const unit = ([5,2,1].find(step => power*step <= target) ?? 1)*power;
  const length = scale*unit;
  ctx.strokeStyle = "#37463d"; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(15,height-16); ctx.lineTo(15,height-11);
  ctx.lineTo(15+length,height-11); ctx.lineTo(15+length,height-16); ctx.stroke();
  ctx.fillStyle = "#37463d"; ctx.font = '12px system-ui'; ctx.fillText(meters.format(unit)+" m", 15,height-20);
}

export default function BuildingFlowPlan({ report }: { report: Report }) {
  const [groupIndex,setGroupIndex] = useState(0);
  const [floorId,setFloorId] = useState("");
  const ref = useRef<HTMLCanvasElement>(null);
  const caption = useId();
  const group = report.result.groups[groupIndex] ?? report.result.groups[0];
  const legs = group?.legs;
  const pathFloors = new Set(legs?.flatMap(leg => [leg.from_floor,leg.to_floor]));
  const floors = report.floors.filter(floor => pathFloors.has(floor.floor_id));
  const floor = floors.find(f => f.floor_id === floorId) ?? floors.find(f => f.floor_id === group?.from_floor) ?? floors[0];
  const plan = report.plans.find(p => p.floor_id === floor?.floor_id);
  const name = (id: string) => report.floors.find(f => f.floor_id === id)?.floor_name ?? id;
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !plan || !legs) return;
    const draw = () => drawFloor(canvas, plan, legs);
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [plan,legs]);
  if (!group) return null;
  const walks = (legs ?? []).filter(leg => leg.from_floor === floor?.floor_id && leg.to_floor === floor.floor_id);
  const walkMeters = walks.reduce((sum,leg) => sum + leg.length_m, 0);
  return <section className="flow-plan" aria-label="계산된 이동 경로">
    <header><h3>층별 이동 경로</h3>
      <div>{report.result.groups.length > 1 && <label>이동 그룹<select aria-label="지도에 표시할 이동 그룹" value={report.result.groups.indexOf(group)} onChange={e => {
        setGroupIndex(Number(e.target.value)); setFloorId("");
      }}>{report.result.groups.map((row,i) => <option key={row.index} value={i}>{i+1} · {name(row.from_floor)} → {name(row.to_floor)}</option>)}</select></label>}
      {floor && <label>표시할 층<select value={floor.floor_id} onChange={e => setFloorId(e.target.value)}>
        {floors.map(f => <option key={f.floor_id} value={f.floor_id}>{f.floor_name}{f.revision != null ? " · r" + f.revision : ""}</option>)}
      </select></label>}</div>
    </header>
    {plan && legs?.length ? <figure>
      <canvas ref={ref} role="img" aria-labelledby={caption} />
      <figcaption id={caption}><strong>{floor.floor_name} · 수평 이동 {meters.format(walkMeters)} m</strong>
        <span>{name(group.from_floor)} → {name(group.to_floor)} · 전체 {meters.format(group.route_m ?? 0)} m</span>
      </figcaption>
      <div className="flow-plan-key" aria-label="도면 범례"><span>층 내 보행</span><span>층간 연결</span>
        {floor.floor_id === group.from_floor && <span>출발점</span>}{floor.floor_id === group.to_floor && <span className="flow-plan-end">도착점</span>}
      </div>
    </figure> : <p>{group.reason || "연결된 보행 경로를 찾지 못했습니다."}</p>}
  </section>;
}
