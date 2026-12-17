import { createWorld, isInside, type CollisionDoc, type Vec2, type Segment } from "../../../../components/walkthrough/collision.ts";
import { corners, type Furniture } from "./studioLayout.ts";
import { entryGrid, valid, type Conditions } from "./session.ts";

type Grid = ReturnType<typeof entryGrid>;
type Place = { cell: number; chair?: Furniture };
type Motion = "walking" | "in_service" | "to_seat" | "standing" | "seated" | "circulating" | "talking" | "exiting";
type Chat = { members: number[]; start_s: number; end_s: number; seated: boolean };
export type Visitor = Vec2 & {
  visitor: number; yaw: number; state: Motion; speed: number;
  start_s: number; end_s: number; seatHeight?: number; chat?: Chat; solo?: boolean;
};
type SegmentPose = Omit<Visitor, "visitor"> & { to?: Vec2 };
const distance = (a: Vec2, b: Vec2) => Math.hypot(a.x-b.x, a.y-b.y);
const heading = (a: Vec2, b: Vec2) => Math.atan2(b.x-a.x, a.y-b.y);

// Seat surfaces from Joinus room_props and tools/build_studio_props.py, in metres.
function seatHeight(chair: Furniture) {
  const source=chair.catalogId??chair.sourceId??chair.id;
  if (source==="hotel_upholstered_chair") return .494;
  if (source==="cafe_chair_wood") return .466;
  if (/^prop_chair_1[1-8]$/.test(source)) return .775;
  if (/^prop_chair_5[89]$/.test(source)) return .525;
  if (/^prop_chair_([1-9]|10)$/.test(source)) return .47;
  return .46;
}

// The same connected cells as the arrival preview, rooted at a chair or at check-in.
function pathsFrom({ cols, point, prev }: Grid, start: number) {
  const parent = new Int32Array(prev.length).fill(-1);
  const queue = [start], offsets = [1, -1, cols, -cols];
  parent[start] = start;
  for (const i of queue) {
    for (const d of offsets) {
      const k = i+d;
      if (parent[k] !== -1 || prev[k] < 0 || Math.abs(i%cols-k%cols)>1) continue;
      parent[k] = i;
      queue.push(k);
    }
  }
  return (end: number) => {
    const path = [point(end)];
    for (let i=end; i!==start;) {
      i=parent[i];
      path.push(point(i));
    }
    return path.reverse();
  };
}

// Only the final step onto the chair may cross its footprint. Reject even thin partitions.
function crosses(a: Vec2, b: Vec2, s: Segment) {
  if (Math.max(a.x,b.x)<s.minX || Math.min(a.x,b.x)>s.maxX ||
      Math.max(a.y,b.y)<s.minY || Math.min(a.y,b.y)>s.maxY) return false;
  const x=b.x-a.x, y=b.y-a.y, ax=s.ax-a.x, ay=s.ay-a.y, bx=s.bx-a.x, by=s.by-a.y;
  return (x*ay-y*ax)*(x*by-y*bx)<=0 && (ax*by-ay*bx)*((ax-x)*(by-y)-(ay-y)*(bx-x))<=0;
}

function assignPlaces(floor: CollisionDoc, items: Furniture[], grid: Grid, count: number) {
  const world=createWorld(floor), places: Place[]=[];
  const blocks=items.map(item=>({
    item, edges:createWorld({polygons:[{outer:corners(item).map(p=>[p.x,p.y])}]}).segments,
  }));
  const { queue, point }=grid;
  for (const chair of items) {
    if (places.length===count) break;
    if (!(chair.catalogId??chair.sourceId??chair.id).includes("chair") || !isInside(world,chair)) continue;
    const near=queue.filter(i=>distance(point(i),chair)<1.05)
      .sort((a,b)=>distance(point(a),chair)-distance(point(b),chair));
    const cell=near.find(i=>{
      const blocked=(edge: Segment)=>crosses(point(i),chair,edge);
      return !world.segments.some(blocked) && !blocks.some(b=>b.item!==chair && b.edges.some(blocked));
    });
    if (cell!==undefined) places.push({cell,chair});
  }
  // Standing spaces are distinct and clear of entry. Never duplicate people on the last chair.
  for (const cell of queue.slice().reverse()) {
    if (places.length===count) break;
    if (distance(point(cell),point(queue[0]))<2 ||
        places.some(p=>distance(point(cell),p.chair??point(p.cell))<.75)) continue;
    places.push({cell});
  }
  return places;
}

export type SceneView = Vec2 & { sideX:number; sideY:number; start:number; end:number; zoom?:number };
type Marker = {label:string; time:number; view?:SceneView};
type Random = () => number;

// A reproducible draw per preview. Scrubbing or changing the camera never rerolls a visitor.
function shuffled<T>(items: T[], random: Random) {
  const result=items.slice();
  for(let i=result.length-1;i>0;i--) {
    const j=Math.floor(random()*(i+1));
    [result[i],result[j]]=[result[j],result[i]];
  }
  return result;
}

function center(points: Vec2[]) {
  return {x:points.reduce((sum,p)=>sum+p.x,0)/points.length,y:points.reduce((sum,p)=>sum+p.y,0)/points.length};
}

function seatYaw(chair: Furniture) {
  return chair.angle*Math.PI/180+(chair.catalogId?0:Math.PI/2);
}

// Cluster occupied seats around their own table. Nearby independent chairs
// also work, provided nobody has to turn around or speak through a partition.
function seatedChats(places: Place[], walls: Segment[], order: number[], random: Random) {
  const groups:number[][]=[];
  const used=new Set<number>();
  const chairs=order.filter(i=>places[i].chair);
  const budget = Math.min(chairs.length, Math.max(2, Math.round(chairs.length*.43)));
  const chair=(i:number)=>places[i].chair!;
  function canTalk(a:Furniture,b:Furniture) {
    const sameTable=a.set && a.set===b.set;
    const range=distance(a,b);
    return (!a.set || !b.set || sameTable) && range>0 && range<=(sameTable?2.3:1.7)
      && Math.cos(seatYaw(a)-heading(a,b))>-.32 && Math.cos(seatYaw(b)-heading(b,a))>-.32
      && !walls.some(edge=>crosses(a,b,edge));
  }
  for (const i of chairs) {
    if (budget-used.size<2) break;
    if (used.has(i)) continue;
    const members=[i];
    const target=Math.min(budget-used.size, 2+Math.floor(random()*3));
    for(const j of chairs) {
      if (i===j || used.has(j)) continue;
      if (members.every(k=>canTalk(chair(k),chair(j)))) members.push(j);
      if (members.length>=target) break;
    }
    if(members.length>=2) {
      members.forEach(k=>used.add(k));
      groups.push(members);
    }
  }
  return groups;
}

// A loose semicircle or ring on connected walkable grid cells. Reserve the
// middle as well so another visitor cannot stop inside a conversation.
const offsets:Record<number, number[][]>={
  2:[[-2,0],[2,0]],
  3:[[-2,-1],[2,-2],[1,2]],
  4:[[-2,-1],[1,-2],[2,2],[-2,2]],
  5:[[-3,0],[-1,-3],[2,-2],[3,1],[0,3]],
};
function destinations(grid:Grid, places:Place[], obstacles:Segment[], random:Random) {
  const {queue,point,cols}=grid;
  const free=new Set<number>(queue.filter(i=>distance(point(i),point(queue[0]))>2));
  const candidates=shuffled([...free],random);
  function reserve(i:number) {
    for(let x=-2;x<=2;x++)for(let y=-2;y<=2;y++)free.delete(i+x+y*cols);
  }
  for(const place of places) if(!place.chair)reserve(place.cell);
  function meeting(members:number[]) {
    const origins=members.map(i=>point(places[i].cell));
    const layout=offsets[members.length];
    const turn=Math.floor(random()*4);
    const pattern=layout.map(([x,y])=>[[x,y],[-y,x],[-x,-y],[y,-x]][turn]);
    for(const i of candidates) {
      if(!free.has(i))continue;
      const cells=pattern.map(([dx,dy])=>i+dx+dy*cols);
      if(cells.some(k=>!free.has(k) || Math.abs(k%cols-i%cols)>3))continue;
      const spots=cells.map(point);
      if(spots.some((p,j)=>distance(p,origins[j])<1.25))continue;
      if(spots.some((a,j)=>spots.slice(j+1).some(b=>obstacles.some(edge=>crosses(a,b,edge)))))continue;
      cells.forEach(reserve);
      reserve(i);
      return cells;
    }
  }
  function solo(from:number) {
    const start=point(from);
    const target=candidates.find(i=>free.has(i) && distance(point(i),start)>2.5);
    if(target!==undefined) reserve(target);
    return target;
  }
  return {meeting,solo};
}

// Prefer an open sight line and a broadside view. A corner table can be
// viewed from either side, and wide groups benefit from a little more space.
function closeUp(points:Vec2[], walls:Segment[], start:number, end:number) {
  const c=center(points);
  let score=-Infinity, sideX=1, sideY=0;
  for(let n=0;n<16;n++) {
    const angle=Math.PI*n/8,x=Math.cos(angle),y=Math.sin(angle);
    const lateral=points.map(p=>p.y*x-p.x*y).sort((a,b)=>a-b);
    let quality=0;
    for(let j=1;j<lateral.length;j++) quality+=Math.min(.65,lateral[j]-lateral[j-1]);
    for(const p of points) {
      const eye={x:p.x+3*x, y:p.y+3*y};
      if(walls.some(s=>crosses(p,eye,s)))quality-=1;
    }
    if(quality>score){score=quality;sideX=x;sideY=y;}
  }
  return {view:{...c,sideX,sideY,start,end},score:score/points.length};
}

function track(start: number, speed: number) {
  const segments: SegmentPose[]=[];
  let time=start;
  function walk(path: Vec2[], state: Motion, solo=false) {
    for (let i=1;i<path.length;i++) {
      const a=path[i-1], b=path[i], end=time+distance(a,b)/speed;
      segments.push({x:a.x,y:a.y,to:b,state,start_s:time,end_s:end,speed,yaw:heading(a,b),solo});
      time=end;
    }
  }
  function stay(end: number, at: Vec2, state: Motion, yaw: number, seatHeight?:number, solo=false) {
    if (end<=time) return;
    segments.push({x:at.x,y:at.y,state,start_s:time,end_s:end,speed:0,yaw,seatHeight,solo});
    time=end;
  }
  function pose(t: number, visitor: number, chat?:Chat): Visitor[] {
    if (t<start || t>=time) return [];
    let lo=0, hi=segments.length-1;
    while (lo<hi) {
      const mid=(lo+hi)>>1;
      if (segments[mid].end_s<=t) lo=mid+1;
      else hi=mid;
    }
    const {to,...p}=segments[lo];
    if (to) {
      const f=(t-p.start_s)/(p.end_s-p.start_s);
      p.x+=(to.x-p.x)*f;
      p.y+=(to.y-p.y)*f;
    }
    if(chat && t>=chat.start_s && t<chat.end_s)p.chat=chat;
    return [{...p,visitor}];
  }
  return {walk,stay,pose,get end(){return time;}};
}

/** Deterministic, seekable local preview. The server crowd model owns queue and density metrics. */
export function eventPreview(floor: CollisionDoc, items: Furniture[], c: Conditions) {
  const grid=entryGrid(floor,items), { queue,point }=grid;
  if (!queue.length || !valid(c)) return {error:"입구와 행사 조건을 확인하세요."} as const;
  const places=assignPlaces(floor,items,grid,c.guests);
  if (places.length<c.guests) return {error:`좌석과 입석을 합쳐 ${places.length}명까지 배치할 수 있습니다. 인원을 줄이거나 공간을 확보하세요.`} as const;
  const counter={x:17.9,y:2.55};
  const desk=queue.reduce((a,b)=>distance(point(a),counter)<distance(point(b),counter)?a:b);
  const fromDesk=pathsFrom(grid,desk), fromDoor=pathsFrom(grid,queue[0]);
  let seed=0x64285ed;
  const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  const indices=places.map((_,i)=>i);
  const entryOrder=shuffled(indices,random);
  const tracks=places.map(({cell,chair},i)=>{
    const t=track(entryOrder[i]*c.interval,.96+.4*random());
    t.walk(fromDoor(desk),"walking");
    t.stay(t.end+1,point(desk),"in_service",Math.PI);
    const step=chair ? [point(cell),chair] : [point(cell)];
    t.walk(fromDesk(cell),"to_seat");
    t.walk(step,"to_seat");
    function rest(end:number) {
      if (!chair) return t.stay(end,point(cell),"standing",heading(point(cell),counter));
      t.stay(end,chair,"seated",seatYaw(chair),seatHeight(chair));
    }
    return {t,rest,step,cell};
  });
  const latest=()=>Math.max(...tracks.map(x=>x.t.end));
  const settled=Math.ceil(latest()), seats=places.filter(p=>p.chair).length;
  const markers:Marker[]=[{label:"입장",time:0},{label:seats?"착석":"입석",time:settled+2}];
  const walls=createWorld(floor).segments;
  const obstacles=items.flatMap(item=>createWorld({polygons:[{outer:corners(item).map(p=>[p.x,p.y])}]}).segments);
  const furnitureWalls=items.filter(item=>!/chair|table|stool|bench|sofa/.test(item.catalogId??item.sourceId??item.id))
    .flatMap(item=>createWorld({polygons:[{outer:corners(item).map(p=>[p.x,p.y])}]}).segments);
  const partitions=walls.concat(furnitureWalls);
  const order=shuffled(indices,random);
  const chats=new Map<number, Chat>();
  const scenes:{chat:Chat; time:number; score:number; view:SceneView}[]=[];
  function recordChat(members:number[],points:Vec2[],start:number,end:number,seated:boolean) {
    const chat={members,start_s:start,end_s:end,seated};
    members.forEach(i=>chats.set(i,chat));
    const view=closeUp(points,partitions,start,end);
    scenes.push({chat,time:start+Math.min(5,(end-start)*.36),...view});
  }

  // A conversation is an overlay on the same chair interval, not a new seat.
  for(const members of seatedChats(places,partitions,order,random)) {
    const start=settled+5+random()*35;
    recordChat(members,members.map(i=>places[i].chair!),start,start+22+random()*34,true);
  }

  const available=order.filter(i=>!chats.has(i));
  const soloCount=Math.min(available.length,Math.max(1,Math.round(c.guests*.16)));
  const walkers=available.splice(0,soloCount);
  // Keep some people in place throughout. They do not need an itinerary just
  // because there is space for them in a standing group.
  if(available.length>4)available.splice(0,Math.round(available.length*.22));
  const free=destinations(grid,places,walls.concat(obstacles),random);
  const outings:{visitor:number;out:number;back:number;arrival:number;solo:boolean}[]=[];
  function leave(i:number,departure:number,path:Vec2[],solo:boolean) {
    const {rest,t,step}=tracks[i];
    rest(departure);
    t.walk(step.slice().reverse(),"circulating",solo);
    t.walk(path,"circulating",solo);
    return {visitor:i,out:departure,arrival:t.end,solo};
  }
  function comeBack(i:number,path:Vec2[],outing:Omit<(typeof outings)[number],"back">) {
    const {t,step}=tracks[i];
    outings.push({...outing,back:t.end});
    t.walk(path,"to_seat");
    t.walk(step,"to_seat");
  }
  while(available.length>=2) {
    const count=Math.min(available.length,3+Math.floor(random()*3));
    const members=available.splice(0,count);
    const cells=free.meeting(members);
    if(!cells)continue;
    const points=cells.map(point), middle=center(points);
    const depart=settled+7+random()*40;
    const arrivals=members.map((i,j)=>{
      const path=pathsFrom(grid,tracks[i].cell)(cells[j]);
      const trip=leave(i,depart+random()*9,path,false);
      return {trip,path};
    });
    const start=Math.max(...arrivals.map(a=>a.trip.arrival))+.5;
    const end=start+13+random()*16;
    recordChat(members,points,start,end,false);
    members.forEach((i,j)=>{
      const {t}=tracks[i], spot=points[j], yaw=heading(spot,middle);
      t.stay(start,spot,"standing",yaw);
      t.stay(end,spot,"talking",yaw);
      t.stay(end+random()*4,spot,"standing",yaw);
      comeBack(i,arrivals[j].path.reverse(),arrivals[j].trip);
    });
  }

  // A solo guest visits one or two independent points with a short pause,
  // then walks back by the shortest connected path from the final stop.
  for(const i of walkers) {
    const {cell,t}=tracks[i];
    const first=free.solo(cell);
    if(first===undefined)continue;
    const trip=leave(i,settled+6+random()*45,pathsFrom(grid,cell)(first),true);
    const next=free.solo(first);
    t.stay(t.end+2+random()*6,point(first),"standing",random()*2*Math.PI,undefined,true);
    if(next!==undefined) {
      t.walk(pathsFrom(grid,first)(next),"circulating",true);
      t.stay(t.end+2+random()*6,point(next),"standing",random()*2*Math.PI,undefined,true);
    }
    comeBack(i,pathsFrom(grid,next??first)(cell),trip);
  }

  const exit=Math.ceil(Math.max(latest(),...scenes.map(s=>s.chat.end_s)))+13;
  const exitOrder=shuffled(indices,random);
  tracks.forEach(({t,rest,step,cell},i)=>{
    rest(exit+exitOrder[i]*.54+random()*.46);
    t.walk(step.slice().reverse(),"exiting");
    t.walk(fromDoor(cell).reverse(),"exiting");
  });
  const solo=outings.filter(o=>o.solo);
  if(outings.length) {
    const first=Math.min(...outings.map(o=>o.out)), last=Math.max(...outings.map(o=>o.back));
    markers.push({label:"이동",time:first+.5},{label:"복귀",time:last+.5});
  }
  for(const seated of [true,false]) {
    const candidates=scenes.filter(s=>s.chat.seated===seated);
    candidates.sort((a,b)=>b.score-a.score || b.chat.members.length-a.chat.members.length);
    const best=seated ? candidates[0] : candidates.find(s=>s.chat.members.length>=3)??candidates[0];
    if(best)markers.push({label:seated?"착석 대화":best.chat.members.length>=3?"그룹 대화":"대화",time:best.time,view:best.view});
  }
  if(solo.length) {
    // Prefer a walker in the open. A wider shot leaves room for the next few strides.
    const options=solo.map(({out,arrival,visitor})=>{
      const time=(out+arrival)/2;
      const p=tracks[visitor].t.pose(time,visitor)[0];
      const others=tracks.flatMap(({t},i)=>i===visitor?[]:t.pose(time,i));
      const clearance=Math.min(4,...others.map(q=>distance(p,q)));
      const {view,score}=closeUp([p],partitions,Math.max(out,time-2),Math.min(arrival,time+2));
      return {time,view:{...view,zoom:4.8},score:score+clearance};
    });
    const {time,view}=options.sort((a,b)=>b.score-a.score)[0];
    markers.push({label:"혼자 걷기",time,view});
  }
  markers.push({label:"퇴장",time:exit+1});
  markers.sort((a,b)=>a.time-b.time);
  return {duration:Math.ceil(latest()),markers,seats,solo:solo.length,
    seatedChats:scenes.filter(s=>s.chat.seated).length,groups:scenes.filter(s=>s.chat.members.length>=3).length,
    conversations:scenes.length,trips:tracks.map(({t})=>({end:t.end})),desk:point(desk),
    at:(time:number)=>tracks.flatMap(({t},i)=>t.pose(time,i,chats.get(i)))};
}
