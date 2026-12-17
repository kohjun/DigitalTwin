import {
  createWorld, DEFAULT_RADIUS, insideRing, isInside, moveCircle, penetration,
  type CollisionDoc, type Ring, type Vec2,
} from "../../../../components/walkthrough/collision.ts";
import { corners, type Furniture } from "./studioLayout.ts";
import stops from "./tourStops.json" with { type: "json" };

/** Venue metres. Yaw increases clockwise from +Y, pitch increases upwards. */
export type WalkPose = { x:number; y:number; yaw:number; pitch:number };

// Ease from each panorama's optical centre to standing height without a jump
// at the nearest-stop boundary. All distances are in metres.
export function walkEyeHeight(x:number,y:number) {
  let eye=1.5;
  for(const stop of stops){
    const t=Math.max(0,1-Math.hypot(x-stop.x,y-stop.y)/1.6);
    eye+=(stop.z-1.5)*t*t*(3-2*t);
  }
  return eye;
}

export function createWalkSpace(floor:CollisionDoc,items:Furniture[]) {
  const world=createWorld(floor);
  const footprints=items.map(item=>({
    outer:corners(item).map(({x,y})=>[x,y]) as Ring,
  }));
  const obstacles=createWorld({polygons:footprints});
  // The room uses even-odd containment. Overlapping chairs and tables must
  // remain solid in their intersection, so only share their boundary segments.
  world.segments.push(...obstacles.segments);
  function clear(p:Vec2){
    return isInside(world,p) && penetration(world,p,DEFAULT_RADIUS)<1e-6 &&
      !obstacles.rings.some(ring=>insideRing(ring,p));
  }
  const cameras=stops.filter(clear);

  function safe(p:WalkPose):WalkPose {
    const orientation={
      yaw:Number.isFinite(p.yaw)?p.yaw:0,
      pitch:Number.isFinite(p.pitch)?p.pitch:0,
    };
    const anchor=Number.isFinite(p.x) && Number.isFinite(p.y) ? p : stops[0];
    if(clear(anchor))return {...orientation,x:anchor.x,y:anchor.y};
    // An edit may have put furniture on top of the saved camera. Look for
    // nearby free space before falling back to a distant tour location.
    for(let i=1;i<=16;i++){
      for(let j=0;j<16;j++){
        const a=j*Math.PI/8;
        const x=anchor.x+.15*i*Math.cos(a), y=anchor.y+.15*i*Math.sin(a);
        if(clear({x,y}))return {...orientation,x,y};
      }
    }
    const distance=(q:Vec2)=>Math.hypot(q.x-anchor.x,q.y-anchor.y);
    if(cameras.length){
      const {x,y}=cameras.reduce((a,b)=>distance(a)<distance(b)?a:b);
      return {...orientation,x,y};
    }
    // All named viewpoints may be occupied in a custom layout.
    for(const {outer} of floor.polygons){
      const xs=outer.map(([x])=>x), ys=outer.map(([,y])=>y);
      const maxX=Math.max(...xs), maxY=Math.max(...ys);
      for(let x=Math.min(...xs)+DEFAULT_RADIUS;x<maxX;x+=DEFAULT_RADIUS)
        for(let y=Math.min(...ys)+DEFAULT_RADIUS;y<maxY;y+=DEFAULT_RADIUS)
          if(clear({x,y}))return {...orientation,x,y};
    }
    throw new Error("이 배치에는 보행 가능한 공간이 없습니다.");
  }

  function move(p:WalkPose,dx:number,dy:number):WalkPose {
    if(!Number.isFinite(dx) || !Number.isFinite(dy))return p;
    const {x,y}=moveCircle(world,p,{x:dx,y:dy});
    return {...p,x,y};
  }

  function nearest(p:WalkPose,enabled:string[]):string|undefined {
    const distance=(q:Vec2)=>Math.hypot(q.x-p.x,q.y-p.y);
    const ordered=cameras.filter(q=>enabled.includes(q.id)).sort((a,b)=>distance(a)-distance(b));
    return ordered.find(q=>{
      // A closer stop beyond a partition must not win over the one in this aisle.
      // Test the sight line directly instead of simulating an entire walk
      // to every candidate each frame. Both endpoints already have clearance.
      const dx=q.x-p.x,dy=q.y-p.y;
      const left=Math.min(q.x,p.x), right=Math.max(q.x,p.x);
      const bottom=Math.min(q.y,p.y), top=Math.max(q.y,p.y);
      return !world.segments.some(s=>{
        if(right<s.minX || left>s.maxX || top<s.minY || bottom>s.maxY)return false;
        const ax=s.ax-p.x, ay=s.ay-p.y, bx=s.bx-p.x, by=s.by-p.y;
        if((dx*ay-dy*ax)*(dx*by-dy*bx)>0)return false;
        const sx=s.bx-s.ax,sy=s.by-s.ay;
        return (sx*ay-sy*ax)*(sx*(ay-dy)-sy*(ax-dx))<=0;
      });
    })?.id;
  }
  return {safe,move,nearest,clear};
}
