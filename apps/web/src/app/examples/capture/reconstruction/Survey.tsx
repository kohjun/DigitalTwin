"use client";

import { useEffect, useRef, useState } from "react";
import type { Reconstruction } from "@/lib/reconstruction";
import s from "./reconstruction.module.css";

export default function Survey({ model, active, frame }: { model: Reconstruction; active: number; frame?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ id: number; x: number; angle: number } | null>(null);
  const [angle, setAngle] = useState(25);
  useEffect(() => {
    const ctx = canvas.current!.getContext("2d");
    if (!ctx) return;
    const w = ctx.canvas.width, h = ctx.canvas.height;
    const { cloud, stations } = model;
    const ref = stations[Math.floor(stations.length / 2)];
    const r = ref.rotation;
    const a = angle * Math.PI / 180;
    function project(p: number[]) {
      const x = p[0]-ref.center[0], y = p[1]-ref.center[1], z = p[2]-ref.center[2];
      const u = r[0]*x+r[1]*y+r[2]*z, v = r[3]*x+r[4]*y+r[5]*z, d = r[6]*x+r[7]*y+r[8]*z;
      return [u*Math.cos(a) + d*Math.sin(a), v*0.45 + (u*Math.sin(a)-d*Math.cos(a))*0.893];
    }
    const points = cloud.map(project);
    const cameras = stations.flatMap(station => station.path.map(project));
    function range(axis: number) {
      const sorted = points.map(p=>p[axis]).sort((a,b)=>a-b);
      const path = cameras.map(p=>p[axis]);
      return [Math.min(...path,sorted[Math.floor(sorted.length*.03)]), Math.max(...path,sorted[Math.floor(sorted.length*.97)])];
    }
    const [left,right] = range(0), [top,bottom] = range(1);
    const scale = Math.min((w-96)/Math.max(right-left,.0001),(h-96)/Math.max(bottom-top,.0001));
    const screen = ([x,y]:number[]) => [w/2+(x-(left+right)/2)*scale,h/2+(y-(top+bottom)/2)*scale];
    ctx.fillStyle = "#302a24";
    ctx.fillRect(0,0,w,h);
    ctx.globalAlpha = .78;
    points.forEach((p,i) => {
      const [x,y] = screen(p);
      const [, , ,red,green,blue] = cloud[i];
      ctx.fillStyle = `rgb(${red+38},${green+38},${blue+38})`;
      ctx.fillRect(x,y,3.5,3.5);
    });
    ctx.globalAlpha = 1;
    stations.forEach((station,i) => {
      ctx.beginPath();
      station.path.forEach((p,j) => {
        const [x,y] = screen(project(p));
        if (!j) ctx.moveTo(x,y); else ctx.lineTo(x,y);
      });
      ctx.strokeStyle = active === i ? "#e6d4b9" : "#ffffff";
      ctx.lineWidth = active === i ? 7 : 4;
      ctx.stroke();
    });
    const selected = stations[active];
    const [x,y] = screen(project(frame === undefined ? selected.center : selected.path[frame]));
    // Only draw verified links. They describe shared landmarks, never a walkable path.
    ctx.save();
    ctx.setLineDash([6,9]);
    ctx.strokeStyle = "#e6d4b999";
    ctx.lineWidth = 2;
    const neighbors = new Set(model.links.flatMap(l => l.a === selected.id ? [l.b] : l.b === selected.id ? [l.a] : []));
    for (const item of stations) {
      if (!neighbors.has(item.id)) continue;
      const [u,v] = screen(project(item.center));
      ctx.beginPath(); ctx.moveTo(x,y); ctx.lineTo(u,v); ctx.stroke();
    }
    ctx.restore();
    for (const item of stations) {
      if (item === selected) continue;
      const [u,v] = screen(project(item.center));
      if (Math.hypot(x-u,y-v) < 40) continue;
      ctx.fillStyle = "#ffffff";
      ctx.beginPath(); ctx.arc(u,v,17,0,Math.PI*2); ctx.fill();
      ctx.fillStyle = "#302a24"; ctx.font = "bold 23px sans-serif"; ctx.textAlign = "center";
      ctx.fillText(String(item.id),u,v+8);
    }
    ctx.fillStyle = "#e6d4b9";
    ctx.beginPath(); ctx.arc(x,y,21,0,Math.PI*2); ctx.fill();
    ctx.strokeStyle = "#302a24"; ctx.lineWidth = 3; ctx.stroke();
    ctx.fillStyle = "#302a24"; ctx.font = "bold 26px sans-serif"; ctx.textAlign = "center";
    ctx.fillText(String(selected.id),x,y+9);
  }, [model, active, frame, angle]);
  return <div className={s.survey}>
    <canvas width={880} height={640} ref={canvas} aria-label="복원한 공간 특징점과 촬영 경로. 선택한 위치는 연두색으로 표시됩니다."
      onPointerDown={e => {
        if (!e.isPrimary || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { id:e.pointerId, x:e.clientX, angle };
      }}
      onPointerMove={e => {
        const d = drag.current;
        if (d?.id === e.pointerId) setAngle(Math.max(-180,Math.min(180,Math.round(d.angle+(e.clientX-d.x)*.7))));
      }}
      onLostPointerCapture={()=>{drag.current=null}}/>
    <label htmlFor="survey-angle">경로 회전 <span>{angle}°</span></label>
    <input id="survey-angle" type="range" min={-180} max={180} value={angle} onChange={e=>setAngle(e.target.valueAsNumber)}/>
    <p>실선은 카메라가 움직인 경로입니다. 점선은 선택한 구간과 공통 지점이 있는 곳을 이어요. 거리는 실측 전 상대값입니다.</p>
  </div>;
}
