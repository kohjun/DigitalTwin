import { useId, useMemo, type ReactNode } from "react";
import type { LayoutObject, Point } from "@/lib/api";
import { modelBounds, rectCorners, signedArea } from "@/lib/plan-geometry";
import type { CollectionItem } from "@/lib/collections";

type Footprint = LayoutObject["footprint"];
type Piece = { footprint: Footprint; height_m: number; model_preset?: string | null; color?: string | null; mount_offset_m?: number };
type Outline = Point[];

const round = (n: number) => Math.round(n * 1000) / 1000;
const ink = "#533b23";
const tint = (c: string, ratio: number) => {
  const value = parseInt(c.slice(1), 16);
  const cast = (v: number) => Math.round(v * (1 - Math.abs(ratio)) + (ratio > 0 ? 255 * ratio : 0));
  return `rgb(${cast(value >> 16)},${cast(value >> 8 & 255)},${cast(value & 255)})`;
};

function outline(fp: Footprint): Outline {
  if (fp.shape === "polygon") return fp.points as Outline;
  if (fp.shape === "rect") return rectCorners(fp);
  return Array.from({length: 24}, (_, i) => {
    const a = i * Math.PI / 12;
    return [fp.center[0] + Math.cos(a) * fp.radius_m, fp.center[1] + Math.sin(a) * fp.radius_m];
  });
}

// Orthographic projections of one shared plan. The nearer wall is cut away to show seating.
function miniature({geometry, layout}: Pick<CollectionItem, "geometry" | "layout">, turn: number, plan: boolean, pattern: string, selected?: string) {
  const floor = geometry.floors.find(f => f.id === layout.floor_id) ?? geometry.floors[0];
  if (!floor?.spaces.length) return null;
  const angle = turn * Math.PI / 2 + (plan ? 0 : .56);
  const slope = plan ? 1 : .54, rise = plan ? 0 : .84;
  const c = Math.cos(angle), s = Math.sin(angle);
  const depth = ([x, y]: Point) => (x * s - y * c) * slope;
  const at = (p: Point, z=0): Point => [round(p[0]*c + p[1]*s), round(depth(p) - z*rise)];
  const path = (ring: Outline, z=0) => "M" + ring.map(p => at(p, z).join(",")).join("L") + "Z";
  const line = (a: Point, b: Point, bottom: number, top: number) =>
    `M${at(a,bottom)}L${at(b,bottom)}L${at(b,top)}L${at(a,top)}Z`;
  const footprint = (ring: Outline, bottom: number, top: number, color: string) => {
    let dark = "", shade = "";
    if (!plan) {
      const wind = Math.sign(signedArea(ring));
      for (let i=0; i<ring.length; i++) {
        const a = ring[i], b = ring[(i + 1) % ring.length];
        if ((at(b)[0] - at(a)[0]) * wind <= 0) continue;
        if (depth(b) > depth(a)) shade += line(a,b,bottom,top);
        else dark += line(a,b,bottom,top);
      }
    }
    return <>
      {dark && <path d={dark} fill={tint(color, -.28)} stroke="none"/>}
      {shade && <path d={shade} fill={tint(color, -.14)} stroke="none"/>}
      <path d={path(ring, top)} fill={color}/>
    </>;
  };
  const spaces = floor.spaces.map(space => ({space, ring: space.boundary as Outline}));
  const points = spaces.flatMap(({ring}) => ring.map(p => at(p)));
  let left = Infinity, right = -Infinity, front = -Infinity, back = Infinity;
  for (const [x,y] of points) {
    left = Math.min(left, x); right = Math.max(right, x);
    back = Math.min(back, y); front = Math.max(front, y);
  }
  const width = right-left, height = front-back;
  const wallH = Math.min(2.45, width * .18);
  const pad = Math.max(.2, width * .046);
  const view = [left-pad, back-pad-wallH*rise, width+pad*2, height+pad*2+(wallH+.35)*rise];
  const wall = layout.appearance?.wall_color ?? "#f9f3e7";
  const finish = layout.appearance?.floor_color ?? "#e9d6bd";
  const walls: ReactNode[] = [];
  for (const {space, ring} of spaces) {
    if (space.kind === "outdoor") continue;
    ring.forEach((a,i) => {
      const b = ring[(i+1)%ring.length];
      const len = Math.hypot(b[0]-a[0], b[1]-a[1]);
      if (!len) return;
      const dx = (b[0]-a[0])/len, dy = (b[1]-a[1])/len;
      const near = (at(b)[0]-at(a)[0]) * Math.sign(signedArea(ring)) > 0;
      const high = plan || near ? .1 : Math.min(wallH, space.ceiling_m);
      const start = (offset: number, side=0): Point => [a[0]+dx*offset-dy*side, a[1]+dy*offset+dx*side];
      const segment = (from:number, to:number, z=0, h=high) => {
        if (to <= from || h <= z) return;
        const cap = [start(from,-.06), start(to,-.06), start(to,.06), start(from,.06)];
        walls.push(<g key={walls.length}>
          {!plan && <path d={line(start(from),start(to),z,h)} fill={tint(wall, depth(a)>depth(b) ? -.07 : -.16)}/>}
          <path d={path(cap,h)} fill={plan ? "#876e4e" : tint(wall,.2)}/>
        </g>);
      };
      const holes = (floor.openings ?? []).filter(o=>o.space_id===space.id && o.edge_index===i)
        .sort((a,b)=>a.offset_m-b.offset_m);
      let cursor = 0;
      for (const hole of holes) {
        const end = Math.min(len, hole.offset_m+hole.width_m);
        segment(cursor, hole.offset_m);
        const sill = Math.min(high, hole.sill_m ?? 0);
        segment(hole.offset_m, end, 0, sill);
        segment(hole.offset_m, end, sill+hole.height_m);
        if (!plan && hole.kind==="window" && sill < high) {
          walls.push(<path key={walls.length} d={line(start(hole.offset_m),start(end),sill,Math.min(high,sill+hole.height_m))}
            fill="#fffcf2" strokeWidth=".025"/>);
        }
        cursor = end;
      }
      segment(cursor,len);
    });
  }

  function piece(p: Piece) {
    const fp = p.footprint, z = p.mount_offset_m ?? 0;
    const h = Math.max(.03,p.height_m);
    const color = p.color && /^#[\da-f]{6}$/i.test(p.color) ? p.color : "#c9ad8d";
    const ring = outline(fp);
    if (fp.shape === "polygon" || plan) return footprint(ring,z,z+h,color);
    const {center, size, rotation_deg=0} = modelBounds(fp);
    const [w,d] = size;
    const r = rotation_deg*Math.PI/180;
    const local = (u:number,v:number): Point =>
      [center[0] + u*w*Math.cos(r) - v*d*Math.sin(r), center[1] + u*w*Math.sin(r) + v*d*Math.cos(r)];
    const box = (x0:number,y0:number,x1:number,y1:number,base:number,top:number,fill:string) =>
      footprint([local(x0,y0),local(x1,y0),local(x1,y1),local(x0,y1)],z+base,z+top,fill);
    const legs = (top:number,rear=top) => [-.4,.4].flatMap(x=>[-.39,.39].map(y=>{
      const base = local(x,y);
      return `M${at(base,z)}L${at(base,z+(y>0?rear:top))}`;
    })).join("");
    const kind = p.model_preset ?? "";
    if (/plant/.test(kind)) {
      const [x,y] = at(local(0,0),z+h*.48), radius = Math.min(w,d)*.48;
      return <>
        {box(-.27,-.27,.27,.27,0,h*.37,"#ceaa82")}
        <path d={`M${x},${y+h*.13}v-${h*.37}`} stroke="#64563e" strokeOpacity="1" strokeWidth=".04"/>
        {Array.from({length: 8},(_,i)=><ellipse key={i} cx={x} cy={y-i*h*.037} rx={radius*.34} ry={radius}
          transform={`rotate(${(i%2 ? -1 : 1)*(70-i*6)} ${x} ${y-i*h*.037})`}
          fill={["#6d7756","#88916c","#abb086"][i%3]}/>)}
      </>;
    }
    if (/chair|stool/.test(kind)) {
      const seat = /stool/.test(kind) ? h : h*.53;
      return <>
        <path d={legs(seat,h)} stroke={tint(color,-.38)} strokeWidth=".049" strokeOpacity="1" fill="none"/>
        {footprint(ring,z+seat-.07,z+seat,color)}
        {seat < h && box(-.46,.355,.46,.46,/banquet/.test(kind)?seat:h*.75,h,color)}
      </>;
    }
    if (/sofa|bench/.test(kind)) return <>
      {box(-.48,-.47,.48,.47,.06,h*.48,color)}
      {[-.45,-.15,.15].map(start=><g key={start}>{box(start,-.48,start+.3,.29,h*.46,h*.56,color)}</g>)}
      {box(-.5,.28,.5,.5,h*.38,h,color)}
      {box(-.5,-.47,-.42,.34,h*.34,h*.74,color)}
      {box(.42,-.47,.5,.34,h*.34,h*.74,color)}
    </>;
    if (/table|banquet_round|desk/.test(kind)) {
      const stem = fp.shape === "circle";
      return <>
        <path d={stem ? `M${at(local(0,0),z)}v-${rise*h}` : legs(h)} fill="none" strokeOpacity="1"
          stroke={tint(color,-.32)} strokeWidth={stem ? ".135" : ".082"}/>
        {footprint(ring,z+h-.09,z+h,color)}
      </>;
    }
    if (/pendant|floor_lamp/.test(kind)) {
      const pendant = kind==="pendant_lamp";
      const radius = Math.min(w,d)/2;
      const shade = Math.min(h*.4, radius*1.15);
      const [x,y] = at(local(0,0),pendant?z:z+h-shade);
      const [cx,cy] = at(local(0,0),pendant?z+h:z);
      return <>
        <path d={`M${cx},${cy}V${y-shade}`} strokeOpacity=".84" strokeWidth={pendant?".023":".04"}/>
        <ellipse cx={cx} cy={cy} rx={radius*(pendant ? .32 : .84)} ry={radius*(pendant ? .14 : .4)} fill="#826343"/>
        <path d={`M${x-radius},${y} Q${x-radius*.87},${y-shade} ${x},${y-shade}
          Q${x+radius*.87},${y-shade} ${x+radius},${y} Q${x},${y+radius*.44} ${x-radius},${y}Z`}
          fill={color} strokeOpacity=".6"/>
        <ellipse cx={x} cy={y} rx={radius} ry={radius*.28} fill="#fff0ba"/>
        <circle cx={x} cy={y} r={radius*.25} fill="#fffcef" stroke="none"/>
      </>;
    }
    if (kind==="photo_zone" || kind==="screen") {
      const frame=kind==="screen";
      return <>
        {box(-.5,-.5,.5,.5,0,.09,color)}
        {box(-.5,.21,.5,.4,.08,h,color)}
        {box(-.465,.2,.465,.41,.2,h-.1,frame?"#fffdf6":"#efd9bf")}
        {!frame && [-.49,.43].map(edge=><g key={edge}>
          {box(edge,-.23,edge+.06,.25,.08,h,color)}
        </g>)}
      </>;
    }
    if (kind==="bookcase") {
      const side = depth(local(0,.5))>depth(local(0,-.5)) ? .5 : -.5;
      const cover = (from:number,to:number,base:number,top:number) =>
        line(local(from,side),local(to,side),z+base*h/5,z+top*h/5);
      return <>
        {footprint(ring,z,z+h,color)}
        {[0,1,2,3,4].map(i=><g key={i} stroke="none">
          <path d={cover(-.47,.47,i+.08,i+.92)} fill="#604735"/>
          {Array.from({length:10},(_,j)=><path key={j} d={cover(-.45+j*.09,-.37+j*.09,i+.08,i+.6+(i+j)%4*.085)}
            fill={["#ab9974","#ddcbb4","#b78161","#898664"][(i+j)%4]}/>)}
        </g>)}
      </>;
    }
    if (/counter/.test(kind)) return <>
      {box(-.47,-.46,.47,.46,0,h-.08,color)}
      {footprint(ring,z+h-.08,z+h,"#fbf2df")}
    </>;
    return footprint(ring,z,z+h,color);
  }

  const objects: Piece[] = [
    ...(floor.columns ?? []).map(o=>({footprint:o.footprint,height_m:wallH,color:"#f0e5d6"})),
    ...(floor.fixed_objects ?? []), ...(layout.objects ?? []),
  ];
  const ordered = objects.map(p=>{
    const ring = outline(p.footprint);
    return {p,ring,order:ring.reduce((a,x)=>a+depth(x),0)/ring.length+(p.mount_offset_m??0)};
  }).sort((a,b)=>a.order-b.order);
  const highlight = layout.objects?.find(o=>o.id===selected);
  const stone = layout.appearance?.floor_finish==="stone";
  return <svg viewBox={view.join(" ")} role="img" aria-label={plan?"배치 평면도":"공개 배치 입체 모형"}
    stroke={ink} strokeOpacity=".28" strokeLinejoin="round" strokeWidth={Math.max(.01,width*.001)}>
    <defs>
      <pattern id={pattern} patternUnits="userSpaceOnUse" width={stone ? .9 : 2.6} height={stone ? .9 : .68}
        patternTransform={`matrix(${c} ${s*slope} ${s} ${-c*slope} 0 0)`}>
        <path d={stone?"M0 .9V0H.9":"M0 0H2.6M0 .34H2.6M0 0V.34M1.3 .34V.68"}
          fill="none" strokeOpacity=".15" strokeWidth=".012"/>
      </pattern>
    </defs>
    {!plan && <path d={spaces.map(({ring})=>path(ring,-.36)).join("")} fill={ink} stroke="none" opacity=".09"/>}
    {spaces.map(({ring,space})=><g key={space.id}>
      {footprint(ring,-.23,0,finish)}
      {!plan && <path d={path(ring)} fill={`url(#${pattern})`}/>}
    </g>)}
    {walls}
    {!plan && <path d={ordered.map(({ring})=>path(ring)).join("")} fill={ink} opacity=".13" stroke="none"
      transform="translate(.07 .06)"/>}
    {ordered.map(({p},i)=><g key={i}>{piece(p)}</g>)}
    {highlight && <path d={path(outline(highlight.footprint),highlight.height_m+(highlight.mount_offset_m??0))}
      strokeWidth={width*.006} fill="#ffd791" fillOpacity=".6" strokeOpacity="1"/>}
  </svg>;
}

export function Miniature({item, turn=0, plan=false, selected}: {
  item: Pick<CollectionItem, "geometry" | "layout">; turn?:number; plan?:boolean; selected?:string;
}) {
  const pattern = useId();
  const {geometry,layout} = item;
  return useMemo(()=>miniature({geometry,layout},turn,plan,pattern,selected),
    [geometry, layout, turn, plan, pattern, selected]);
}
