import type { Floor, LayoutDoc, Point } from "../../lib/api";
import { doorFrame } from "../../lib/plan-geometry.ts";
import { roomLighting } from "../../lib/roomLighting.ts";
import { bounds } from "../archviz/project-path.ts";
import { lampWhite, roomDesigns } from "./roomDesign.ts";

// A window is an aperture; a closed door or a guessed wall is not a light source.
// Use one sun for the whole building rather than a shadow map per window.
export function keyDirection(floor:Floor):[number,number] {
  let area=0, direction:[number,number]=[-.79,.54];
  const rooms=new Map(floor.spaces.map(room=>[room.id,room]));
  for(const opening of floor.openings??[]){
    if(opening.kind!=="window" || opening.passable || (opening.connects_to && rooms.has(opening.connects_to)))continue;
    const room=rooms.get(opening.space_id);
    if(!room || room.kind==="outdoor" || opening.width_m*opening.height_m<=area)continue;
    const frame=doorFrame(room.boundary,opening);
    if(!frame || opening.offset_m<0 || opening.offset_m+opening.width_m>frame.length+.001)continue;
    area=opening.width_m*opening.height_m;
    // A slight grazing angle gives the reveal and mullions depth.
    const [nx,ny]=frame.normal;
    direction=[nx+.28*ny,-ny+.28*nx];
  }
  return direction;
}

export function levelLighting({floor,doc,offset=[0,0],elevation=0}:{
  floor:Floor;doc:LayoutDoc;offset?:Point;elevation?:number;
}){
  const indoor=floor.spaces.filter(r=>r.kind!=="outdoor");
  const box=bounds((indoor.length?indoor:floor.spaces).flatMap(r=>r.boundary));
  const h=Math.max(2,...indoor.map(r=>r.ceiling_m));
  const x=box.minX+box.width/2+offset[0], z=-box.minY-box.depth/2-offset[1];
  const [dx,dz]=keyDirection(floor);
  const light=roomLighting(doc.appearance);
  // The existing broad fill can follow one room. In a multi-room plan
  // only the individual fixtures should take on their owner's tint.
  const room=indoor.length===1 ? roomDesigns(floor,doc)[indoor[0].id] : undefined;
  return {x,z,h,dx,dz,elevation,span:Math.max(6,Math.hypot(box.width,box.depth,h)),inside:!!indoor.length,
    fillColor:room ? lampWhite(room) : undefined,fillGain:room ? room.brightness_pct/100 : 1,
    light,exposure:doc.appearance?.exposure??1,evening:doc.appearance?.light==="evening"};
}
