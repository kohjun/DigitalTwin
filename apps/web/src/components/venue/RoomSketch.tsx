import { useId } from "react";

// A cutaway of the measured envelope. The two near walls are open for visibility.
export default function RoomSketch({ width, depth, height }: { width: number; depth: number; height: number }) {
  const uid = useId().replace(/:/g, "");
  const scale = Math.min(332 / (width + depth), 191 / ((width + depth) * .43 + height));
  const w = width * scale, d = depth * scale, h = height * scale;
  const left = 200 - (w + d) / 2;
  const top = (262 - (w + d) * .43 - h) / 2;
  const point = (x: number, y: number, z = 0) => [left + d + x - y, top + h + (x + y) * .43 - z].join(",");
  const a = point(0,0), b = point(w,0), c = point(w,d), e = point(0,d);
  const up = point(0,0,h), right = point(w,0,h), far = point(0,d,h);
  const grid = scale * Math.max(1, Math.ceil(15 / scale));
  return <svg className="room-sketch" viewBox="0 0 400 270" aria-hidden="true">
    <defs>
      <pattern id={uid+"tiles"} width={grid} height={grid} patternUnits="userSpaceOnUse"
        patternTransform={`matrix(1 .43 -1 .43 ${left+d} ${top+h})`}>
        <path d={`M ${grid} 0 H 0 V ${grid}`} stroke="var(--ui-muted, #475569)" opacity=".32" fill="none"/>
      </pattern>
    </defs>
    <polygon points={[e,c,b,point(w,0,-7),point(w,d,-7),point(0,d,-7)].join(" ")} fill="var(--ui-muted, #475569)"/>
    <polygon points={[a,b,c,e].join(" ")} fill="var(--ui-paper)" stroke="var(--ui-muted)" />
    <polygon points={[a,b,c,e].join(" ")} fill={`url(#${uid}tiles)`} />
    {h > 0 && <g strokeLinejoin="round" strokeWidth="1.3">
      <polygon points={[e,a,up,far].join(" ")} fill="var(--ui-paper, #FFFFFF)" stroke="var(--ui-muted, #475569)"/>
      <polygon points={[a,b,right,up].join(" ")} fill="var(--ui-line, #E2E8F0)" stroke="var(--ui-muted, #475569)"/>
      <polyline points={[far,up,right].join(" ")} fill="none" stroke="var(--ui-muted, #475569)" strokeWidth="3"/>
      <polyline points={[e,a,b].join(" ")} fill="none" stroke="var(--ui-muted, #475569)" strokeWidth="3"/>
      <polygon points={[a,b,point(w,Math.min(d,h*.68)),point(0,Math.min(d,h*.68))].join(" ")} fill="var(--ui-ink, #111111)" opacity=".14"/>
    </g>}
    <g fill="var(--ui-ink, #111111)" fontSize="13" fontWeight="600" textAnchor="middle">
      <text transform={`translate(${point(w/2,d,-24)}) rotate(23.27)`}>{width} m</text>
      <text transform={`translate(${point(w,d/2,-24)}) rotate(-23.27)`}>{depth} m</text>
    </g>
  </svg>;
}
