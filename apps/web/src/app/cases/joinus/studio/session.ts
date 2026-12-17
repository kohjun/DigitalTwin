import { createWorld, isInside, type CollisionDoc } from "../../../../components/walkthrough/collision.ts";
import { catalog, maxAdditions } from "./catalog.ts";
import { modelAt, validateLayout, type Furniture } from "./studioLayout.ts";
import { createWalkSpace } from "./walkMotion.ts";
import { readDesign, serialize, type Design } from "./look.ts";
import stops from "./tourStops.json" with {type:"json"};

export type Conditions = { guests:number; seats:number; interval:number; desks?:number; bar?:number };
export const initial:Conditions={guests:64,seats:64,interval:2};
export function valid(c:Conditions) {
  return !!c && [c.guests,c.seats,c.interval].every(Number.isInteger) &&
    [c.desks??2,c.bar??2].every(n=>Number.isInteger(n)&&n>=1&&n<=3) && c.guests>=1 && c.guests<=200 && c.seats>=0 && c.seats<=c.guests && c.interval>=1 && c.interval<=10;
}
export function pack(design:Design,original:Furniture[],event:Conditions) {
  if(!valid(event)) throw Error("행사 조건을 확인하세요.");
  return JSON.stringify({format:"groundplan/joinus/1",design:JSON.parse(serialize(design,original)),event});
}
export function unpack(raw:string,original:Furniture[]) {
  const p=JSON.parse(raw);
  if(p?.format!=="groundplan/joinus/1" || !valid(p.event)) throw Error("조인어스 프로젝트 파일을 확인하세요.");
  const {guests,seats,interval,desks,bar}=p.event;
  return {design:readDesign(original,p.design),event:{guests,seats,interval,...(desks?{desks}:{}),...(bar?{bar}:{})} as Conditions};
}
export const seatsOf=(items:Furniture[],world:ReturnType<typeof createWorld>)=>items.filter(i=>isInside(world,i) && (i.catalogId??i.sourceId??i.id).includes("chair")).length;
type Point={x:number;y:number};
const step=.25, cols=104, rows=92;
const point=(n:number)=>({x:n%cols*step,y:Math.floor(n/cols)*step});
const destinations=stops.filter(s=>!s.intermediate && s.id!=="entrance");
// The arrival preview and the full event use the same entry and reachable cells.
export function entryGrid(floor:CollisionDoc,items:Furniture[]) {
  const {clear}=createWalkSpace(floor,items);
  const prev=new Int32Array(cols*rows).fill(-1);
  const queue:number[]=[];
  const entry=stops[0];
  for(let i=0;i<prev.length;i++){
    const p=point(i);
    if(Math.hypot(p.x-entry.x,p.y-entry.y)<.48 && clear(p)) {
      queue.push(i);prev[i]=i;break;
    }
  }
  for(let j=0;j<queue.length;j++) {
    const n=queue[j];
    for(const d of [1,-1,cols,-cols]) {
      const k=n+d;
      if(prev[k]!==-1 || Math.abs(n%cols-k%cols)>1)continue;
      const p=point(k);
      if(!clear(p)){prev[k]=-2;continue;}
      prev[k]=n;queue.push(k);
    }
  }
  return {queue, prev, cols, step, point};
}
export function routes(floor:CollisionDoc,items:Furniture[]) {
  const {queue,prev}=entryGrid(floor,items);
  return destinations.map(target=>{
    let end=-1,best=.85;
    for(const i of queue){
      const p=point(i),dist=Math.hypot(target.x-p.x,target.y-p.y);
      if(dist<best){end=i;best=dist;}
    }
    const path:Point[]=[];
    while(end>=0){
      path.push(point(end));
      if(prev[end]===end)break;
      end=prev[end];
    }
    return {label:target.label,path:path.reverse()};
  });
}
export type Paths=ReturnType<typeof routes>;
export function rehearsal(paths:Paths,c:Conditions) {
  const open=paths.filter(p=>p.path.length);
  const trips=open.length?Array.from({length:c.guests},(_,i)=>{
    const {path}=open[i%open.length];
    return {path,start:i*c.interval,end:i*c.interval+(path.length-1)*step/1.2};
  }):[];
  const duration=Math.ceil(Math.max(0,...trips.map(t=>t.end)));
  function at(time:number){
    return trips.flatMap(({path,start,end},visitor)=>{
      if(time<start || time>=end)return [];
      const f=(time-start)*1.2/step,i=Math.min(path.length-2,Math.floor(f)),a=path[i],b=path[i+1];
      return [{x:a.x+(b.x-a.x)*(f-i),y:a.y+(b.y-a.y)*(f-i),visitor,yaw:Math.atan2(b.x-a.x,a.y-b.y)}];
    });
  }
  return {duration,at,trips};
}

// Compare two installation orders. Existing pieces are fixed and never silently replaced.
export function propose(floor:CollisionDoc,items:Furniture[],c:Conditions) {
  const chair=catalog.find(p=>p.id==="cafe_chair_wood");
  if(!chair || !valid(c))return [];
  const world=createWorld(floor);
  const baseline=routes(floor,items);
  const count=Math.min(c.seats-seatsOf(items,world),maxAdditions-items.filter(i=>i.id.startsWith("new_")).length);
  if(count<=0)return [];
  const areas=[{label:"메인 홀",x:8,y:15},{label:"라운지",x:10,y:7}];
  return areas.map(area=>{
    const next=[...items];
    const cells:Point[]=[];
    for(let y=3;y<=20;y+=1.25)for(let x=3;x<=23;x+=.85)cells.push({x:+x.toFixed(2),y});
    const dist=(p:Point)=>Math.abs(p.x-area.x)+2*Math.abs(p.y-area.y);
    for(const p of cells.sort((a,b)=>dist(a)-dist(b))){
      if(next.length-items.length>=count)break;
      // Reserve the shared hall opening, reception, bar and both waiting lanes.
      if((p.x<4 && p.y<7.6) || (Math.abs(p.x-8.793)<1.5 && p.y<8.2) || (p.x>15.8 && p.y<4.6) ||
        (p.x>11.1 && p.x<15 && p.y<7.6))continue;
      if(baseline.some(r=>r.path.some(q=>Math.hypot(q.x-p.x,q.y-p.y)<1.05)))continue;
      const seat=modelAt(chair,{...p,angle:0,id:"new_"+crypto.randomUUID()});
      if(!validateLayout([...next,{...seat,width:seat.width+.17,depth:seat.depth+.34}],next,world).warning)next.push(seat);
    }
    const paths=routes(floor,next);
    const lost=paths.some((r,i)=>!r.path.length && baseline[i].path.length);
    return {label:area.label+" 중심",items:next,paths,lost,added:next.length-items.length};
  }).filter(o=>o.added && !o.lost).sort((a,b)=>b.added-a.added ||
    rehearsal(a.paths,c).duration-rehearsal(b.paths,c).duration);
}
