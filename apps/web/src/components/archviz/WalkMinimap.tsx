import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Map as MapIcon } from "lucide-react";
import type { Point } from "@/lib/api";
import type { Source } from "./World";
import type { Walker } from "./walk-map";
import { bounds, outline, spansOf } from "./project-path";
import { houseRings } from "./house-walk";
import { insideRing } from "../walkthrough/collision";
import { PlanFlight } from "./LinkPlan";
import "./walk-minimap.css";

const ring = (points: Point[]) => "M" + points.join("L") + "Z";

function plan(source: Source | undefined, level: number) {
  const story=source?.connection?.levels[level];
  const [ox,oy]=story?.offset??[0,0];
  const flights=source?.connection?.flights.filter(f=>f.from===level||f.to===level);
  if(source && story)source={...source,...story};
  const [outer, ...holes] = source ? [] : houseRings(level);
  const rooms = source ? source.floor.spaces.map(room => room.boundary) : [outer];
  const { minX, minY, width, depth } = bounds(rooms.flat());
  const scale = Math.min(150 / width, 96 / depth);
  const x = 90 - (minX + width / 2) * scale;
  const y = 63 + (minY + depth / 2) * scale;
  const walls = source ? spansOf(source.floor, source.doc)
    .filter(span => !span.passage).map(({ a, b }) => "M" + a + "L" + b).join("") : ring(outer);
  const objects = source ? [...source.floor.columns ?? [], ...source.floor.fixed_objects ?? [],
    ...source.doc.objects ?? []].map(item => outline(item.footprint)) : holes;
  const exclusions = source ? [...source.floor.no_go_zones ?? [],
    ...(source.floor.floor_zones ?? []).filter(zone => !zone.walkable)] : [];
  const outdoor=source?.floor.spaces.filter(s=>s.kind==="outdoor") ?? [];
  return { x:x-ox*scale, y:y+oy*scale, scale,
    outside:(p:Walker["point"])=>{
      const site=outdoor.find(s=>insideRing(s.boundary,{x:p.x-ox,y:p.y-oy}));
      return site ? site.name||"야외" : "";
    }, drawing:
    <g transform={`translate(${x},${y}) scale(${scale},${-scale})`} strokeLinejoin="round">
      <path d={rooms.map(ring).join("")} fill="#fcf8f0" stroke="#cab79f" strokeWidth={1/scale}/>
      {outdoor.map(zone=><path key={zone.id} d={ring(zone.boundary)} fill="#e5ebda"/>)}
      {exclusions.map(zone => <path key={zone.id} d={ring(zone.boundary)} fill="#d5bb9a" opacity=".6"/>)}
      <path d={objects.map(ring).join("")} fill="#d5bb9a" stroke="#a58460" strokeWidth={.8/scale}/>
      <path d={walls} fill="none" stroke="#7a6047" strokeWidth={2/scale}/>
      <g transform={`translate(${-ox},${-oy})`}>
        {flights?.map(f=><PlanFlight key={f.from} flight={f} scale={scale} mini/>)}
      </g>
    </g> };
}

export default function WalkMinimap({source, walker}: {source?: Source; walker: Walker}) {
  const [level, setLevel] = useState(walker.point.level);
  const [outside, setOutside] = useState("");
  const [open, setOpen] = useState(true);
  const pin = useRef<SVGGElement>(null);
  const map = useMemo(() => plan(source, level), [source, level]);
  const label = source ? (source.connection?.levels[level]?.name || source.floor.name || "현재 층") + (outside ? " · "+outside : "") : level ? "2층" : "1층 · 정원";
  useEffect(() => {
    // Only the marker moves each frame. Rebuild the plan when the walker changes floors.
    const refresh = () => {
      const p = walker.point;
      if (p.level !== level) { setLevel(p.level); return; }
      const next=map.outside(p);
      if (next!==outside) setOutside(next);
      pin.current?.setAttribute("transform",
        `translate(${map.x + p.x * map.scale},${map.y - p.y * map.scale}) rotate(${-walker.heading * 180 / Math.PI})`);
    };
    walker.refreshMap = refresh;
    refresh();
    return () => { if (walker.refreshMap === refresh) walker.refreshMap = undefined; };
  }, [walker, level, map, open, outside]);

  return <button type="button" className="av-minimap" aria-expanded={open}
    aria-label={label + " 미니맵 " + (open ? "접기" : "펼치기")} onClick={() => setOpen(!open)}>
    <span><MapIcon size={15}/><span>{label}</span><ChevronDown size={15}/></span>
    {open && <svg viewBox="0 0 180 126" aria-hidden="true">
      {map.drawing}
      <g ref={pin}>
        <path d="M0 0L21 -13A25 25 0 0 1 21 13Z" fill="#ad6226" opacity=".32"/>
        <circle r="7" fill="#fff"/>
        <path d="M13 0L-6 7L-3 0L-6 -7Z" fill="#713d17" stroke="white" strokeWidth="2" strokeLinejoin="round"/>
      </g>
    </svg>}
  </button>;
}
