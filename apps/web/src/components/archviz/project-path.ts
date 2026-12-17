import type { Floor, LayoutDoc, LayoutObject, Opening, Point } from "@/lib/api";
import { doorFrame, rectCorners } from "../../lib/plan-geometry.ts";
import { doorIsOpen } from "../../lib/doors.ts";
import { insideRing, floorLevelAt } from "../walkthrough/collision.ts";

type XYZ = [number, number, number];
type Pose = { eye: XYZ; target: XYZ };
export type Span = { a: Point; b: Point; top: number; opening?: Opening; passage: boolean };
export const thickness = .14;

export function outline(fp: LayoutObject["footprint"]): Point[] {
  if (fp.shape === "rect") return rectCorners(fp);
  if (fp.shape === "polygon") return fp.points;
  return Array.from({ length: 32 }, (_, i) => [fp.center[0] + fp.radius_m * Math.cos(i * Math.PI / 16),
    fp.center[1] + fp.radius_m * Math.sin(i * Math.PI / 16)]);
}

export function bounds(points: Point[]) {
  if (!points.length) throw new Error("입체 투어를 만들려면 공간 경계가 필요합니다.");
  let [minX,minY] = points[0], maxX = minX, maxY = minY;
  for (const [x, y] of points) {
    minX = Math.min(minX,x); maxX = Math.max(maxX,x);
    minY = Math.min(minY,y); maxY = Math.max(maxY,y);
  }
  return { minX, minY, width:maxX-minX, depth:maxY-minY };
}

/** A door may belong to either of two adjacent CCW room polygons. Split the
 * union of their shared wall once, even if only one side has an extra vertex. */
export function spansOf(floor: Floor, doc: LayoutDoc) {
  const edges: { a: Point; b: Point; room: string; top: number }[] = [];
  const spans: Span[] = [];
  const apertures = (floor.openings ?? []).flatMap(opening => {
    const room = floor.spaces.find(r => r.id === opening.space_id);
    const frame = room && doorFrame(room.boundary, opening);
    return frame ? [{ opening, frame }] : [];
  });
  for (const room of floor.spaces) {
    if (room.kind === "outdoor") continue;
    room.boundary.forEach((a,i) => {
      const b = room.boundary[(i+1) % room.boundary.length];
      edges.push({ a, b, room: room.id, top: room.ceiling_m });
    });
  }
  for (const [i,{a,b,top,room}] of edges.entries()) {
    const length = Math.hypot(b[0]-a[0], b[1]-a[1]);
    if (length < .001) continue;
    const dx = (b[0]-a[0])/length, dy = (b[1]-a[1])/length;
    const along = ([x,y]: Point) => (x-a[0])*dx + (y-a[1])*dy;
    const aligned = ([x,y]: Point) => Math.abs((x-a[0])*dy - (y-a[1])*dx) < .002;
    const at = (s: number): Point => [a[0] + dx*s, a[1] + dy*s];
    const cuts = [0, length];
    function overlap(p: Point, q: Point) {
      if (!aligned(p) || !aligned(q)) return;
      const x=along(p), y=along(q);
      const lo = Math.max(0, Math.min(x,y)), hi = Math.min(length, Math.max(x,y));
      if (hi-lo < .001) return;
      cuts.push(lo, hi);
      return (s: number) => s >= lo && s <= hi;
    }
    const neighbors = edges.flatMap((other, j) => {
      if (room === other.room) return [];
      const covers = overlap(other.a, other.b);
      return covers ? [{ covers, j, top: other.top }] : [];
    });
    const gaps = apertures.flatMap(({opening,frame}) => {
      const covers = overlap(frame.start, frame.end);
      return covers ? [{ opening, covers }] : [];
    });
    cuts.sort((x,y)=>x-y);
    for (let n=1; n<cuts.length; n++) {
      const lo = cuts[n-1], hi = cuts[n], mid = (hi+lo)/2;
      if (hi-lo < .001) continue;
      const other = neighbors.find(neighbor => neighbor.covers(mid));
      if (other && other.j < i) continue;
      const opening = gaps.find(gap => gap.covers(mid))?.opening;
      const passage = !!opening && opening.kind === "door" && doorIsOpen(opening, doc);
      const height = Math.max(top, other?.top ?? 0);
      const previous = spans.at(-1);
      const start = at(lo);
      // An unrelated vertex on the other side of a door is not a jamb.
      if (opening && previous?.opening === opening && previous.top === height &&
          Math.hypot(previous.b[0]-start[0],previous.b[1]-start[1]) < .001) {
        previous.b = at(hi);
      } else {
        spans.push({a:start,b:at(hi),top:height,opening,passage});
      }
    }
  }
  return spans;
}

function closeToEdge(points: Point[], x: number, y: number, r: number) {
  for (let i=0, j=points.length-1; i<points.length; j=i++) {
    const [ax,ay]=points[j], dx = points[i][0]-ax, dy = points[i][1]-ay;
    const t = Math.max(0,Math.min(1, ((x-ax)*dx+(y-ay)*dy)/(dx*dx+dy*dy || 1)));
    if ((x-ax-t*dx)**2+(y-ay-t*dy)**2 < r*r) return true;
  }
  return false;
}

/** Find a straight, unobstructed tracking shot. Keep a reserve at the far end
 * for the camera's gaze, rather than driving all the way up to a wall. */
export function projectPath(floor: Floor, doc: LayoutDoc, spans = spansOf(floor,doc)) {
  const {minX,minY,width,depth} = bounds(floor.spaces.flatMap(s=>s.boundary));
  const center: Point = [minX + width/2, -(minY + depth/2)];
  const size: Point = [width,depth];
  const height = Math.max(1, ...floor.spaces.map(s=>s.ceiling_m));
  const eyeHeight = 1.55;
  const walk: Pose[] = [];
  const step = Math.max(.09, Math.max(...size) / 155);
  const cols = Math.ceil(width/step), rows = Math.ceil(depth/step);
  const x0 = minX + (width - step*(cols-1))/2, y0 = minY + (depth - step*(rows-1))/2;
  const free = new Uint8Array(cols * rows);
  const index = (x: number, y: number) => y*cols + x;
  for (let j=0; j<rows; j++) for (let i=0; i<cols; i++) {
    const p = {x:x0+i*step, y:y0+j*step};
    if (floor.spaces.some(s=>(s.kind==="outdoor" || s.ceiling_m>eyeHeight+.12) && insideRing(s.boundary,p,true))) {
      free[index(i,j)] = 1;
    }
  }
  // Inflate obstacles by the eye's near plane and half a grid diagonal.
  // Paint only cells in their expanded bounding box, including narrow partitions.
  function mask(ring: Point[], margin = .24) {
    const {minX:x,minY:y,width:w,depth:d} = bounds(ring);
    const r = margin + .71*step;
    const startX = Math.max(0,Math.floor((x-r-x0)/step)), endX = Math.min(cols-1,Math.ceil((x+w+r-x0)/step));
    const startY = Math.max(0,Math.floor((y-r-y0)/step)), endY = Math.min(rows-1,Math.ceil((y+d+r-y0)/step));
    for (let j=startY; j<=endY; j++) for (let i=startX; i<=endX; i++) {
      if (!free[index(i,j)]) continue;
      const x = x0+i*step, y = y0+j*step;
      if (closeToEdge(ring,x,y,r) || ring.length > 2 && insideRing(ring,{x,y})) free[index(i,j)] = 0;
    }
  }
  for (const s of spans) if (!s.passage || (s.opening?.height_m ?? 0) < eyeHeight+.12) {
    mask([s.a,s.b],.24+(floor.wall_thickness_m ?? thickness)/2);
  }
  for (const obj of [...floor.columns ?? [], ...floor.fixed_objects ?? [], ...floor.overhead_obstructions ?? []]) {
    mask(outline(obj.footprint));
  }
  // Match projectSurface's headroom. Ceiling lights must neither break up
  // a clear tracking shot nor pull its gaze away from the furnishings.
  const atWalkHeight = (doc.objects ?? []).filter(item => item.blocks_walking || (item.mount_offset_m ?? 0) < 1.70);
  for (const item of atWalkHeight) if (item.blocks_walking || item.height_m > .08) mask(outline(item.footprint));
  for (const zone of floor.floor_zones ?? []) if (!zone.walkable) mask(zone.boundary);
  for (const zone of floor.no_go_zones ?? []) mask(zone.boundary);
  const valid = (i: number, j: number) => i>=0 && i<cols && j>=0 && j<rows && free[index(i,j)];
  let best = { length:0, score:-1, dx:0, dy:0, x:0, y:0 };
  // Scan multiple azimuths through an evenly spaced set of interior anchors.
  const stride = Math.max(1,Math.floor(Math.min(cols,rows)/18));
  for (let j=0; j<rows; j+=stride) for (let i=0; i<cols; i+=stride) {
    if (!valid(i,j)) continue;
    for (let k=0; k<12; k++) {
      const dx = Math.cos(k*Math.PI/12), dy = Math.sin(k*Math.PI/12);
      const trace = (sign: number) => {
        let length = 0, wide = 0;
        const side = Math.ceil(.36/step);
        for (let n=.5; n<cols+rows; n+=.5) {
          const x = Math.round(i+sign*n*dx), y = Math.round(j+sign*n*dy);
          if (!valid(x,y)) break;
          if (valid(Math.round(x+side*dy),Math.round(y-side*dx)) &&
              valid(Math.round(x-side*dy),Math.round(y+side*dx))) wide += .5;
          length=n;
        }
        return {length,wide};
      };
      const back=trace(-1), front=trace(1);
      const length = (front.length+back.length)*step;
      const score = length + (back.wide+front.wide)*step*.3;
      if (score <= best.score) continue;
      best = { length, score, dx, dy, x:x0 + (i-dx*back.length)*step, y:y0 + (j-dy*back.length)*step };
    }
  }
  const {x,y,dx,dy,length} = best;
  if (length < .55) {
    const eye: XYZ = [center[0],height+Math.max(1,...size),center[1]+.1];
    const target: XYZ = [center[0],0,center[1]];
    walk.push({eye,target},{eye,target});
    return {walk,eyeHeight,height,center,size,walkable:false};
  }
  const travel = Math.min(9, length*.66);
  const start = (length-travel)*.2;
  const gaze = Math.min(3, length-start-travel);
  const count = Math.max(3,Math.ceil(travel/.24));
  // When the usable aisle runs along a wall, look across the seating instead
  // of filming the wall. Choose a single side for the shot to avoid head snaps.
  const midX=x+dx*(start+travel/2), midY=y+dy*(start+travel/2);
  const room=floor.spaces.find(s=>insideRing(s.boundary,{x:midX,y:midY},true));
  let side=0, weight=0;
  for(const item of atWalkHeight){
    if(item.height_m<.3 || !room)continue;
    const box=bounds(outline(item.footprint));
    const at={x:box.minX+box.width/2,y:box.minY+box.depth/2};
    if(!insideRing(room.boundary,at,true))continue;
    const u=at.x-midX,v=at.y-midY;
    const influence=1/(1+(u*dx+v*dy)**2/16);
    side+=influence*(dx*v-dy*u);
    weight+=influence;
  }
  const pan=weight ? Math.atan2(side/weight,Math.max(1,gaze)) : 0;
  for (let i=0; i<=count; i++) {
    const p = start + travel*i/count;
    const px = x + dx*p, py = y + dy*p;
    const level = floorLevelAt(floor.floor_zones, {x:px,y:py});
    const yaw=pan*(.4+.6*Math.sin(i/count*Math.PI*.64));
    const forward=gaze*Math.cos(yaw), lateral=gaze*Math.sin(yaw);
    walk.push({
      eye:[px,level+eyeHeight,-py],
      target:[px+dx*forward-dy*lateral, level+eyeHeight-.16*gaze, -(py+dy*forward+dx*lateral)],
    });
  }
  return {walk,eyeHeight,height,center,size,walkable:true};
}
