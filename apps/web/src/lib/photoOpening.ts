import type { Point, SizedProjectInput } from "./api";
import { viewRay, type Shot } from "./floorCapture.ts";
import { round3 } from "./plan-geometry.ts";

type Opening = NonNullable<SizedProjectInput["openings"]>[number];
type Hit = { edge: number; offset: number; height: number; distance: number; length: number };

// Keep both incident walls when the ray lands exactly on a corner. In a
// concave room, intersections beyond the nearest wall cannot be observed.
function visibleWalls(shot: Shot, ring: Point[], origin: Point, scale: number, uv: Point): Hit[] {
  const ray = viewRay(uv, shot);
  if (!ray) return [];
  const [x,y,down] = ray;
  const horizontal = Math.hypot(x,y);
  if (horizontal < 1e-8) return [];
  const hits: Hit[] = [];
  let nearest = Infinity;
  ring.forEach(([ax,ay],edge) => {
    const [bx,by] = ring[(edge+1)%ring.length];
    const dx=bx-ax, dy=by-ay, u=ax-origin[0], v=ay-origin[1];
    const det=x*dy-y*dx;
    if (Math.abs(det)<1e-10) return;
    const t=(u*dy-v*dx)/det, length=Math.hypot(dx,dy);
    const offset=(u*y-v*x)/det*length;
    const distance=t*horizontal;
    if (distance<=1e-6 || offset<-.001 || offset>length+.001) return;
    nearest=Math.min(nearest,distance);
    hits.push({edge,length,offset:Math.max(0,Math.min(length,offset)),distance,height:shot.height*scale-t*down});
  });
  return hits.filter(hit=>hit.distance<=nearest+.001);
}

export function photoOpening(shot:Shot,boundary:Point[],origin:Point,scale:number,
  uv:[Point,Point],kind:"door"|"window"):Opening|undefined {
  if (boundary.length<3 || scale<=0 || ![scale,...origin,...boundary.flat()].every(Number.isFinite)) return;
  const [first,second] = uv.map(p=>visibleWalls(shot,boundary,origin,scale,p));
  for (const a of first) {
    const b=second.find(hit=>hit.edge===a.edge);
    if (!b) continue;
    const bottom=Math.min(a.height,b.height), top=Math.max(a.height,b.height);
    // Allow for tapping uncertainty at the threshold, but reject a floating door.
    if (bottom<-.15 || (kind==="door" && bottom>.15) || top>100) return;
    const sill=kind==="door"?0:round3(Math.max(0,bottom));
    const height=round3(top-sill);
    const offset=round3(Math.min(a.offset,b.offset));
    const end=Math.min(round3(Math.max(a.offset,b.offset)), Math.floor(a.length*1000+1e-7)/1000);
    const width=round3(end-offset);
    if (width<.05 || height<.05 || top-bottom<.05) return;
    return {kind,edge_index:a.edge,offset_m:offset,width_m:width,height_m:height,sill_m:sill};
  }
}
