import type { Point } from "@/lib/api";
import { insideRing, type Vec2 } from "../walkthrough/collision.ts";
import type { Connection, Flight, FlightKind, Level, Placement } from "./connected-types.ts";
import { flightGeometry, flightKeepout, landing, minimumRun, placementFlight } from "./flight-geometry.ts";
import { bounds, outline, spansOf } from "./project-path.ts";
import { projectSurface } from "./project-walk.ts";
import type { WalkMap, WalkPoint } from "./walk-map.ts";

const point = ([x,y]: Point): Vec2 => ({x,y});
const add = ([x,y]: Point, [u,v]: Point, n=1): Point => [x+n*u,y+n*v];
const dot = ([x,y]: Point, [u,v]: Point) => x*u+y*v;
const normal = ([x,y]: Point): Point => [-y,x];

// Both cutouts must be in one flat room. Include hanging furniture, floor
// zones and earlier landings, even if someone could normally walk under/over them.
function siteRings({floor,doc,offset}: Level, adjacent: Flight[], index: number) {
  const rooms = floor.spaces.filter(s=>s.kind!=="outdoor" && s.ceiling_m>=1.7).map(s=>s.boundary);
  const solids = [
    ...[...floor.columns??[],...floor.fixed_objects??[],...floor.overhead_obstructions??[],...doc.objects??[]]
      .map(item=>outline(item.footprint)),
    ...[...floor.no_go_zones??[],...floor.floor_zones??[]].map(z=>z.boundary),
  ];
  for (const f of adjacent) {
    solids.push(...flightKeepout(f,index,offset));
  }
  // Leave a clear approach to each usable door.
  for (const {a,b,passage} of spansOf(floor,doc)) {
    if (!passage) continue;
    const n=normal(add(b,a,-1)), d=.8/Math.hypot(...n);
    solids.push([add(a,n,-d),add(b,n,-d),add(b,n,d),add(a,n,d)]);
  }
  return {rooms,solids};
}

type Lane = { lo:number; hi:number; v:number };
type Rings = ReturnType<typeof siteRings>;

// Project every edge clipped to the *full width* of the flight onto its
// longitudinal axis. Gaps between these intervals cannot cross any boundary.
// This catches even a tiny column enclosed by the strip, or a concave wall.
function corridor(rings:Rings, axis:Point) {
  const side=normal(axis);
  function prepare(vertices:Point[],margin:number) {
    const ring=vertices.map((p):Point=>[dot(p,axis),dot(p,side)]);
    const {minY,depth}=bounds(ring);
    return {ring,minY,maxY:minY+depth,margin};
  }
  const rooms=rings.rooms.map(r=>prepare(r,.12)), solids=rings.solids.map(r=>prepare(r,.05));
  const edges=[...rooms,...solids];
  function lanesAt(v:number,width:number) {
    const intervals:[number,number][]=[];
    for(const {ring,minY,maxY,margin} of edges) {
      const low=v-width/2-margin,high=v+width/2+margin;
      if (maxY<low || minY>high) continue;
      for(let i=0,j=ring.length-1;i<ring.length;j=i++){
        const [x,y]=ring[j],[u,w]=ring[i];
        if(Math.min(y,w)>high || Math.max(y,w)<low)continue;
        const clip=(px:number,py:number)=>py>=low&&py<=high ? px :
          x+(u-x)*((py<low?low:high)-y)/(w-y);
        const a=clip(x,y), b=clip(u,w);
        intervals.push([Math.min(a,b)-margin,Math.max(a,b)+margin]);
      }
    }
    intervals.sort((a,b)=>a[0]-b[0]);
    const free:Lane[]=[];
    let lo=intervals[0]?.[1];
    for(const [hi,end] of intervals) {
      if (hi-lo>1e-8) {
        const mid={x:(hi+lo)/2,y:v};
        if(rooms.some(r=>insideRing(r.ring,mid)) && !solids.some(r=>insideRing(r.ring,mid))) free.push({lo,hi,v});
      }
      lo=Math.max(lo,end);
    }
    return free;
  }
  function scan(lowEdge:number,highEdge:number,visit:(v:number)=>Lane[]){
    const low=Math.min(...rooms.map(r=>r.minY))-lowEdge+.14;
    const high=Math.max(...rooms.map(r=>r.maxY))-highEdge-.14;
    if(high<low)return [];
    const free:Lane[]=[];
    const count=Math.max(1,Math.min(180,Math.ceil((high-low)/.12)));
    for(let i=0;i<=count;i++)free.push(...visit(low+(high-low)*i/count));
    return free;
  }
  return {scan,lanesAt};
}

function place(lower:Level,from:number,p:Placement) {
  const local=placementFlight(p), start=add(local.start,lower.offset), end=add(local.end,lower.offset);
  return {flight:{...local,start,end,from,to:from+1},offset:add(end,p.top,-1)};
}

// Fit a curved strip as the intersection of the space available to its small
// sections. The arms of a bend can then wrap around a column, but even a tiny
// isolated column inside the cutout or either landing excludes that position.
function fitFlight(scan:ReturnType<typeof corridor>, flight:Flight, index:number) {
  const {sections}=flightGeometry(flight);
  const boxes=[bounds(flightKeepout(flight,index)[1])];
  for(let i=1;i<sections.length;i++){
    const a=sections[i-1], b=sections[i];
    boxes.push(bounds([a.left,a.right,b.left,b.right]));
  }
  boxes.sort((a,b)=>b.width*b.depth-a.width*a.depth);
  function feasible(v:number){
    let free:Lane[]=[{lo:-Infinity,hi:Infinity,v}];
    for(const box of boxes){
      const lanes=scan.lanesAt(v+box.minY+box.depth/2,box.depth);
      const next:Lane[]=[];
      for(const option of free)for(const lane of lanes) {
        const lo=Math.max(option.lo,lane.lo-box.minX);
        const hi=Math.min(option.hi,lane.hi-box.minX-box.width);
        if(hi>=lo-1e-8)next.push({lo,hi,v});
      }
      free=next;
      if(!free.length)break;
    }
    return free;
  }
  return {
    at:(x:number,y:number)=>feasible(y).some(({lo,hi})=>x>=lo-1e-8 && x<=hi+1e-8),
    scan:()=>scan.scan(Math.min(...boxes.map(b=>b.minY)),Math.max(...boxes.map(b=>b.minY+b.depth)),feasible)
  };
}

const defaultRun:Record<FlightKind,number>={straight:3.6,lift:2,ramp:12,turn:3.8,switchback:4.4,spiral:5.2};
function template(kind:FlightKind,width:number,run:number){
  return placementFlight({kind,width,run,bottom:[0,0],top:[0,0],axis:[1,0]});
}

export function suggestStair(lower:Level,upper:Level,existing:Flight[],from:number,manual?:Placement,kind:FlightKind="straight") {
  const base=siteRings(lower,existing,from), above=siteRings(upper,[],from+1);
  if (!base.rooms.length || !above.rooms.length)return null;
  if(manual) {
    const {bottom,top,axis,run,width,kind="straight"}=manual;
    if(![...bottom,...top,...axis,run,width].every(Number.isFinite)
      || !Object.hasOwn(defaultRun,kind) || Math.abs(Math.hypot(...axis)-1)>1e-6
      || run<minimumRun(kind,width) || run>15 || width<.8 || width>3)return null;
    const shape=template(kind,width,run), side=normal(axis);
    const a=fitFlight(corridor(base,axis),shape,0), b=fitFlight(corridor(above,axis),shape,1);
    return a.at(dot(bottom,axis),dot(bottom,side)) &&
      b.at(dot(top,axis)-shape.end[0],dot(top,side)-shape.end[1]) ? place(lower,from,manual) : null;
  }

  // Compare intervals instead of pairing sampled points. Matching the two
  // local footprints first limits how far the upper plan needs to shift.
  let best:Placement|undefined, score=Infinity;
  const target=defaultRun[kind];
  const linear=kind==="straight" || kind==="lift" || kind==="ramp";
  for(const width of kind==="lift"?[1.6,1,.8]:[1,.8]){
    const runs=linear?[target]:[target,Math.max(target*.8,minimumRun(kind,width)),minimumRun(kind,width)];
    for(const length of new Set(runs)){
      const shape=template(kind,width,length);
      for(const axis of [[0,1],[1,0],[0,-1],[-1,0]] as Point[]){
        const options=(site:Rings,index:number)=>{
          const c=corridor(site,axis);
          return linear ? c.scan(-width/2,width/2,v=>c.lanesAt(v,width))
            : fitFlight(c,shape,index).scan();
        };
        const a=options(base,0), b=options(above,1);
        for(const lower of a)for(const upper of b){
          let run=length;
          if(linear){
            // Shorten a long ramp slightly when that lets both landings fit
            // without shifting one storey away from its matching footprint.
            const available=Math.min(target,Math.min(lower.hi-lower.lo,upper.hi-upper.lo)-landing-.02);
            const common=Math.min(lower.hi,upper.hi-landing)-Math.max(lower.lo+landing,upper.lo)-.02;
            const aligned=common>=Math.max(1.2,available*.75);
            run=Math.floor((aligned?Math.min(available,common):available)*100)/100;
          }
          if(run<1.2)continue;
          const minA=lower.lo+(linear?landing+.005:0), maxA=lower.hi-(linear?run+.005:0);
          const minB=upper.lo+(linear ? .005 : 0), maxB=upper.hi-(linear?run+landing+.005:0);
          // Centre the flight in the shared strip. This leaves space to turn at
          // both ends instead of putting the walker right against a wall.
          const centre=(Math.max(minA,minB)+Math.min(maxA,maxB))/2;
          const u=Math.min(maxA,Math.max(minA,centre)), w=Math.min(maxB,Math.max(minB,centre));
          const clearance=linear?Math.min(u-lower.lo,upper.hi-w-run):2;
          const shift=(u-w)**2+(lower.v-upper.v)**2;
          const cost=4*shift+2*(target-run)**2+.16*Math.max(0,2-clearance)**2;
          if(cost>=score)continue;
          score=cost;
          const side=normal(axis);
          const [dx,dy]=linear?[run,0]:shape.end;
          best={kind,width,run,axis,bottom:add(add([0,0],axis,u),side,lower.v),
            top:add(add([0,0],axis,w+dx),side,upper.v+dy)};
        }
        if(score<1e-8)break;
      }
      if(best)break;
    }
    if(best)break;
  }
  return best ? place(lower,from,best) : null;
}

function passage(flight:Flight,offset:Point,index:number){
  const {sections,axis,exit,kind}=flightGeometry({...flight,
    start:add(flight.start,offset,-1),end:add(flight.end,offset,-1)});
  const followsBend=kind==="turn" || kind==="switchback" || kind==="spiral";
  const guards:Point[][]=[];
  const lower=flight.from===index;
  const {left,right}=lower?sections.at(-1)!:sections[0];
  const direction=lower?exit:axis;
  const reach=lower?-.025:.025;
  guards.push([left,right,add(right,direction,reach),add(left,direction,reach)]);
  for(const rail of ["left","right"] as const) {
    const outer=sections.map(s=>s[rail]);
    const inner=sections.map(s=>add(s[rail],add(s.center,s[rail],-1),.05/flight.width));
    guards.push([...outer,...inner.reverse()]);
  }
  const strips=sections.slice(1).map((b,i)=>{
    const a=sections[i], ring=[a.right,b.right,b.left,a.left];
    // Signed distances to the radial cross sections. At a rail joint these
    // yield the same height on both sides and never cross a neighbouring arm.
    const forward=normal(add(a.right,a.left,-1));
    const backward=normal(add(b.left,b.right,-1));
    return {ring,forward,backward,a,b};
  });
  function position(p:Vec2){
    for(const {ring,forward,backward,a,b} of strips){
      if(!insideRing(ring,p,true))continue;
      const d=Math.max(0,(p.x-a.center[0])*forward[0]+(p.y-a.center[1])*forward[1]);
      const e=Math.max(0,(p.x-b.center[0])*backward[0]+(p.y-b.center[1])*backward[1]);
      const f=d/(d+e||1);
      const heading=followsBend?Math.atan2(forward[1]*(1-f)-backward[1]*f,forward[0]*(1-f)-backward[0]*f):undefined;
      return {t:a.t+(b.t-a.t)*f,heading};
    }
  }
  return {flight,guards,position};
}

// Each floor owns the side rails and the end cap opposite its landing.
// The two maps overlap only on the stair, allowing a bidirectional handoff.
export function connectedWalk({levels,flights}:Connection):WalkMap {
  const maps=levels.map((level,i)=>{
    const stairs=flights.filter(f=>f.from===i||f.to===i).map(f=>passage(f,level.offset,i));
    const guards=stairs.flatMap(s=>s.guards);
    return {...projectSurface(level.floor,level.doc,guards),stairs};
  });
  function step(p:WalkPoint,delta:Vec2):WalkPoint {
    const map=maps[p.level], {offset,elevation}=levels[p.level];
    const local=map.move({...p,x:p.x-offset[0],y:p.y-offset[1],height:p.height-elevation},delta);
    const x=local.x+offset[0],y=local.y+offset[1];
    for(const {flight:f,position} of map.stairs){
      const onFlight=position(local);
      if(!onFlight)continue;
      const {t,heading}=onFlight;
      return {x,y,level:t<.5?f.from:f.to,stairProgress:t,pathHeading:heading,
        height:levels[f.from].elevation*(1-t)+levels[f.to].elevation*t};
    }
    return {x,y,level:p.level,height:elevation+local.height};
  }
  function move(from:WalkPoint,delta:Vec2){
    const count=Math.max(1,Math.ceil(Math.hypot(delta.x,delta.y)/.11));
    const part={x:delta.x/count,y:delta.y/count};
    let p=from;
    for(let i=0;i<count;i++)p=step(p,part);
    return p;
  }

  const spots:WalkMap["spots"]=[];
  for(const flight of flights){
    const {from,to,start,end}=flight;
    const {axis,exit,kind}=flightGeometry(flight);
    const run=flight.run??Math.hypot(end[0]-start[0],end[1]-start[1]);
    const [x,y]=add(start,axis,-.6), [u,v]=add(end,exit,.6);
    const name=kind==="lift"?"엘리베이터":kind==="ramp"?"경사로":"계단";
    spots.push(
      {label:flights.length===1?name+" 앞":levels[from].name+" ↑",
        point:{x,y,height:levels[from].elevation,level:from},heading:Math.atan2(axis[1],axis[0]),
        guide:{distance:run+1.2,targetLevel:to},
        pitch:kind==="lift"?undefined:kind==="ramp"?.04:.23},
      {label:flights.length===1?name+" 위":levels[to].name+" ↓",
        point:{x:u,y:v,height:levels[to].elevation,level:to},heading:Math.atan2(exit[1],exit[0])+Math.PI,
        pitch:kind==="lift"?undefined:kind==="ramp"?-.24:-.52},
    );
  }
  // An open door alone does not imply an outdoor area. Both approaches must
  // be on measured surfaces and actually traversable through the aperture.
  for (const [i,map] of maps.entries()){
    const {floor,offset,elevation,yard}=levels[i];
    const outdoor=floor.spaces.filter(s=>s.kind==="outdoor");
    if(!outdoor.length)continue;
    const global=(p:WalkPoint)=>({x:p.x+offset[0],y:p.y+offset[1],level:i,height:p.height+elevation});
    door: for(const {a,b,passage,opening} of map.spans){
      if(!passage || (yard && yard.door!==opening?.id))continue;
      const mid:Point=[(a[0]+b[0])/2,(a[1]+b[1])/2];
      const heading=Math.atan2(b[1]-a[1],b[0]-a[0])-Math.PI/2;
      const n:Point=[Math.cos(heading),Math.sin(heading)];
      for(const distance of [.9,.6,.35]){
        const inside=map.spawn(point(add(mid,n,-distance))),outside=map.spawn(point(add(mid,n,distance)));
        if(!inside||!outside||!outdoor.some(s=>insideRing(s.boundary,outside)))continue;
        const end=move(global(inside),{x:n[0]*distance*2,y:n[1]*distance*2});
        const target=global(outside);
        if(end.level!==i || Math.hypot(end.x-target.x,end.y-target.y)>.01)continue;
        const prefix=i?levels[i].name+" ":"";
        const area=yard?outdoor.find(s=>s.id==="walk-yard")?.name:"야외";
        spots.push({label:prefix+"출입구",point:global(inside),heading,guide:{distance:2*distance,targetLevel:i}},
          {label:prefix+(area||"야외"),point:target,heading:heading+Math.PI});
        break door;
      }
    }
  }
  return {spots,move};
}
