import type { Floor, LayoutDoc, Point, Space } from "@/lib/api";
import { createWorld, floorLevelAt, insideRing, moveCircle, penetration, type Vec2 } from "../walkthrough/collision.ts";
import { bounds, outline, spansOf, thickness } from "./project-path.ts";
import type { Site } from "./direction.ts";
import type { WalkMap, WalkPoint } from "./walk-map.ts";

// Match the clearance used by the guided camera in projectPath.
const radius = .24;
const headroom = 1.70;

export function projectSurface(floor: Floor, doc: LayoutDoc, guards: Point[][] = []) {
  const levels = floor.floor_zones?.filter(zone => zone.walkable);
  const spans = spansOf(floor, doc);
  const obstacles: Point[][] = [...guards];
  for (const { a, b, passage, opening } of spans) {
    if (passage && opening && opening.height_m >= headroom && (opening.sill_m ?? 0) <= .08) continue;
    const dx = b[0]-a[0], dy = b[1]-a[1];
    const k = (floor.wall_thickness_m ?? thickness) / (2*Math.hypot(dx,dy));
    obstacles.push([[a[0]-dy*k,a[1]+dx*k], [b[0]-dy*k,b[1]+dx*k],
      [b[0]+dy*k,b[1]-dx*k], [a[0]+dy*k,a[1]-dx*k]]);
  }
  for (const obj of [...floor.columns ?? [], ...floor.fixed_objects ?? []]) obstacles.push(outline(obj.footprint));
  for (const obj of floor.overhead_obstructions ?? []) {
    if (obj.bottom_m < headroom) obstacles.push(outline(obj.footprint));
  }
  for (const item of doc.objects ?? []) {
    if (item.blocks_walking || (item.height_m > .08 && (item.mount_offset_m ?? 0) < headroom)) {
      obstacles.push(outline(item.footprint));
    }
  }
  for (const zone of floor.floor_zones ?? []) if (!zone.walkable) obstacles.push(zone.boundary);
  for (const zone of floor.no_go_zones ?? []) obstacles.push(zone.boundary);

  // Only solid surfaces should push the player. The room polygons keep the
  // player on the floor without reintroducing an invisible wall across a door.
  const world = createWorld({ polygons: obstacles.map(outer => ({ outer })) });
  world.rings = floor.spaces.map(room => room.boundary);

  function standing({x,y}: Vec2): WalkPoint | null {
    const p = { x, y };
    const height = floorLevelAt(levels,p);
    if (!floor.spaces.some(room => (room.kind==="outdoor" || room.ceiling_m-height >= headroom)
      && insideRing(room.boundary,p,true))) return null;
    // Test the interiors independently. Two overlapping excluded areas should
    // never cancel one another under the collision engine's even-odd fill rule.
    if (obstacles.some(ring => insideRing(ring,p,true))) return null;
    return { x, y, height, level:0 };
  }

  function move(from: WalkPoint, delta: Vec2) {
    return standing(moveCircle(world,from,delta,radius)) ?? from;
  }

  function spawn(p: Vec2) {
    return penetration(world,p,radius) > 1e-6 ? null : standing(p);
  }
  return { spans, move, spawn };
}

export function projectWalk(floor: Floor, doc: LayoutDoc, site: Site): WalkMap {
  const { spans, move, spawn } = projectSurface(floor,doc);
  const spots: WalkMap["spots"] = [];
  function offer(label: string, p: Vec2, heading: number) {
    if (spots.length >= 3 || spots.some(({point}) => Math.hypot(point.x-p.x,point.y-p.y)<1)) return false;
    const point = spawn(p);
    if (!point) return false;
    spots.push({ label, point, heading });
    return true;
  }

  // Start looking down the usable aisle. Preview poses that are overhead
  // fallbacks are never used as eye-level spawn points.
  if (site.walkable) {
    for (const {eye,target} of site.walk) {
      if (offer("시작 지점",{x:eye[0],y:-eye[2]},Math.atan2(eye[2]-target[2],target[0]-eye[0]))) break;
    }
  }
  for (const {a,b,opening,passage} of spans) {
    if (!passage || !opening || opening.height_m < headroom || opening.connects_to !== "outside") continue;
    const angle = Math.atan2(b[1]-a[1],b[0]-a[0]) + Math.PI/2;
    const p = { x:(a[0]+b[0])/2+.65*Math.cos(angle), y:(a[1]+b[1])/2+.65*Math.sin(angle) };
    if (offer("입구",p,angle)) break;
  }

  function addRoom(room: Space, index: number) {
    if (spots.some(({point}) => insideRing(room.boundary,point,true))) return;
    const { minX,minY,width,depth } = bounds(room.boundary);
    const label = floor.spaces.length === 1 ? "시작 지점" : room.name || "공간 "+(index+1);
    const cx = minX+width/2, cy = minY+depth/2;
    // A person can stand in a smaller space than a tracking shot requires.
    // Check opposite corners first for a view of the room, then its centre.
    for (const [u,v] of [[-.6,-.6],[.6,.6],[.6,-.6],[-.6,.6],[0,0]]) {
      const p = {x:cx+u*width/2,y:cy+v*depth/2};
      if (insideRing(room.boundary,p) && offer(label,p,Math.atan2(cy-p.y,cx-p.x))) return;
    }
    const cols = Math.min(64,Math.ceil(width/.12)), rows = Math.min(64,Math.ceil(depth/.12));
    for (let j=0;j<rows;j++) for (let i=0;i<cols;i++) {
      const p = { x:minX+(i+.5)*width/cols, y:minY+(j+.5)*depth/rows };
      if (insideRing(room.boundary,p) && offer(label,p,Math.atan2(cy-p.y,cx-p.x))) return;
    }
  }
  for (const [i,room] of floor.spaces.entries()) {
    if (spots.length===3) break;
    addRoom(room,i);
  }
  if (site.walkable && spots.length && spots.length<3) {
    const {x,y} = spots[0].point;
    for (let i=site.walk.length-1;i>0;i--) {
      const [px,,z] = site.walk[i].eye;
      if (offer("반대편",{x:px,y:-z},Math.atan2(y+z,x-px))) break;
    }
  }
  return { spots, move };
}
