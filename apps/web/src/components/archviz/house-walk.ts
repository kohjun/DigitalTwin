import { createWorld, moveCircle, type Ring, type Vec2 } from "../walkthrough/collision.ts";
import type { WalkMap, WalkPoint, WalkSpot } from "./walk-map.ts";

// Match the X/Z dimensions of villa.ts and garden.ts, converting to venue XY once.
const ring = (...points: Ring): Ring => points.map(([x,z])=>[x,-z]);
const rect = (left:number, back:number, right:number, front:number) =>
  ring([left,back],[right,back],[right,front],[left,front]);
const disc = (x:number, z:number, r:number):Ring => Array.from({length:16},(_,i)=>
  [x+r*Math.cos(i*Math.PI/8),-z+r*Math.sin(i*Math.PI/8)]);

const rise=3.25, foot=.89, landing=-3.07, left=-1.02, right=.18;
const radius=.25;
const rails=[
  rect(left-.04,landing,left+.02,foot),
  rect(right-.02,landing,right+.04,foot),
];

function grounds(){
  // Keep the pool, planted borders and the small path lights outside the route.
  const outer=ring([-7.5,-6.18],[7.6,-6.18],[7.6,5.55],[.81,5.55],[.81,8.36],
    [-3.66,8.36],[-3.66,6.55],[-7.5,6.55]);
  const holes=[
    rect(-.32,5.52,.49,8.22),
    ...[-3.34,-.66].flatMap(x=>[5.77,7.78].map(z=>disc(x,z,.08))),
    ...[-3,3].map(x=>disc(x,-5.99,.08)),
    // Both doors on the south facade open directly onto the teak deck.
    rect(-6,-4.12,6,-3.82),rect(-6,-3.82,-5.8,4.1),rect(5.8,-3.82,6,4.1),
    rect(-5.8,3.79,-3.08,4.1),rect(-.9,3.77,1.1,4.11),rect(2.9,3.79,5.8,4.1),
    // Enclosed storage, oak feature wall and sofa.
    rect(-5.8,-3.82,-1.06,-2.34),rect(-5.8,-2.34,-2.07,-1.95),
    rect(-5.47,-1.87,-2.07,-.72),disc(-3.31,.18,.66),disc(-3.9,1.26,.42),
    disc(-4.99,1.12,.45),disc(-5.43,2.43,.25),
    // Island, stools, dining table and chairs.
    rect(.46,-3.82,5.8,-3.06),rect(2.11,-1.81,5.35,-.73),
    ...[2.647,3.73,4.81].map(x=>disc(x,-.36,.224)),
    disc(4.39,1.95,.762),
    ...[-.665,.665].flatMap(dx=>[-.665,.665].map(dz=>disc(4.39+dx,1.95+dz,.29))),
    ...rails,rect(left,landing-.04,right,landing),
  ];
  return {outer,holes};
}

function suite(){
  const outer=ring([-5.74,-3.72],[5.73,-3.72],[5.73,3.6],[.27,3.6],[.27,2.4],[-5.74,2.4]);
  const holes=[
    // The back of the stair opening is the only access on this floor.
    ...rails,rect(left,foot,right,foot+.03),rect(.12,foot,.25,2.4),
    rect(-5.65,-3.52,-1.69,-2.69),rect(-4.87,-2.69,-2.47,-.85),
    rect(.22,-2.13,.95,1.76),rect(.65,1.15,4.04,2.33),
    disc(2.38,.286,.64),disc(4.82,2.71,.43),
  ];
  return {outer,holes};
}

const worlds=[grounds(),suite()].map(plan=>createWorld({polygons:[plan]}));

/** Shared with the walking minimap. First ring is the boundary, rest are obstacles. */
export function houseRings(level:number): Ring[] {
  return worlds[level].rings;
}

function surface(x:number, y:number, level:number):WalkPoint {
  const z=-y;
  if(x>left && x<right && z>=landing && z<=foot){
    // Interpolate the tread heights for a steady eye line. The two collision
    // maps coincide on the flight only, so switch at its midpoint.
    const t=(foot-z)/(foot-landing);
    return {x,y,level:t>=.5?1:0,height:rise*t};
  }
  if(level===1)return {x,y,level,height:rise};
  let height=-.25;
  if(Math.abs(x)<6 && Math.abs(z)<4)height=0;
  else if(x>=-6.25 && x<=7.55 && z>=3.97 && z<=5.55)height=-.028;
  else if(Math.abs(x+2)<1.175 && z>5.55)height=-.052-.055*Math.min(3,(z-5.55)/.588);
  return {x,y,level,height};
}

function spot(label:string,x:number,z:number,lookX:number,lookZ:number,level=0):WalkSpot {
  return {label,point:surface(x,-z,level),heading:Math.atan2(z-lookZ,lookX-x)};
}

export function houseWalk():WalkMap {
  return {
    spots:[
      spot("거실",-2,2.75,-3.1,-1.35),
      spot("주방",1.42,1.43,3.74,-1.49),
      spot("2층",4.86,-2.73,1.73,1.34,1),
      {...spot("정원",-2,7.76,-2,0),pitch:.08},
    ],
    move(from:WalkPoint,delta:Vec2) {
      // Re-evaluate the floor between short moves, including on long frames.
      const count=Math.max(1,Math.ceil(Math.hypot(delta.x,delta.y)/.12));
      const step={x:delta.x/count,y:delta.y/count};
      let point=from;
      for(let i=0;i<count;i++){
        const {x,y}=moveCircle(worlds[point.level],point,step,radius);
        point=surface(x,y,point.level);
      }
      return point;
    },
  };
}
