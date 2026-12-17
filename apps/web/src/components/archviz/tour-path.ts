import {advance,goToSpot,startWalking,type Walker,type WalkMap} from "./walk-map.ts";

export type View = Pick<Walker,"point"|"heading"|"pitch">;
type Frame = View & {time:number; cut?:boolean; mark?:boolean};
export type TourPath = {frames: Frame[]; duration:number};
export const maxSeconds=120;
const round=(n:number)=>Math.round(n*10000)/10000;
const clamp=(v:number)=>Math.min(1,Math.max(0,v));

function frame({point,heading,pitch}:View,time:number,cut=false,mark=false):Frame {
  const {x,y,level,height,stairProgress,pathHeading}=point;
  return {time:round(time),heading:round(heading),pitch:round(pitch),point:{x:round(x),y:round(y),height:round(height),
    level,stairProgress,pathHeading},...(cut?{cut:true}:{}),...(mark?{mark:true}:{})};
}

/** The trail records the collision-adjusted camera after a walk step. A shortcut
 * is a hard cut, never an interpolated line through a wall or a closed door. */
export function trace(initial:View){
  const frames=[frame(initial,0)];
  function sample(view:View,elapsed:number,action?:"cut"|"mark"|"end"){
    const t=Math.max(0,Math.min(maxSeconds,elapsed)), last=frames.at(-1)!;
    if(t<last.time || frames.length>=4000)return;
    if(!action && t-last.time<.04)return;
    // Demand rendering produces no frames while standing still.
    if(t-last.time>.13)frames.push({...last,time:round(t-.05),cut:false,mark:false});
    const key=frame(view,t,action==="cut",action==="mark");
    if(last.time===key.time){
      key.cut ||= last.cut;
      key.mark ||= last.mark;
      frames[frames.length-1]=key;
    }else frames.push(key);
  }
  return {sample,finish(view:View,elapsed:number):TourPath {
    sample(view,elapsed,"end");
    const last=frames.at(-1)!;
    if(last.time<1)frames.push({...last,time:1,cut:false,mark:false});
    return {frames,duration:frames.at(-1)!.time};
  }};
}

/** Build short takes filmed using exactly the same doors, curved stair rails,
 * slopes, lift and collision checks as a human visitor. Cut between the takes. */
export function guidedPath(map:WalkMap):TourPath|undefined {
  const visitor=startWalking(map);
  if(!visitor)return;
  const frames:Frame[]=[];
  let t=0;
  const stops=map.spots.filter(s=>s.guide).sort((a,b)=>a.point.level-b.point.level ||
    a.guide!.targetLevel-b.guide!.targetLevel);
  for(const stop of stops){
    const {distance,targetLevel}=stop.guide!;
    goToSpot(visitor,stop);
    const stairs=targetLevel>stop.point.level;
    // A little room before the entrance provides a wider establishing view.
    const dx=Math.cos(stop.heading),dy=Math.sin(stop.heading);
    let back=0;
    for(let j=1;j<=12;j++){
      const next=map.move(visitor.point,{x:-.1*dx,y:-.1*dy});
      if(next.level!==stop.point.level || next.stairProgress!==undefined ||
        Math.hypot(stop.point.x-.1*j*dx-next.x,stop.point.y-.1*j*dy-next.y)>.001)break;
      visitor.point=next;
      back=j*.1;
    }
    const take=[frame(visitor,t,frames.length>0,true)];
    let at=t+.45;
    take.push(frame(visitor,at));
    const steps=Math.ceil((distance+back)/.055);
    for(let j=0;j<steps;j++){
      const step=(distance+back)/steps;
      advance(visitor,step/1.65,1,0,0);
      at+=step/(stairs?1.1:.9);
      take.push(frame(visitor,at));
    }
    // Skip a blocked exit rather than passing through a newly placed obstacle.
    if(visitor.point.level!==targetLevel || visitor.point.stairProgress!==undefined ||
      (!stairs && Math.hypot(visitor.point.x-stop.point.x-distance*dx,visitor.point.y-stop.point.y-distance*dy)>.05))continue;
    const heading=visitor.heading,pitch=visitor.pitch;
    for(let j=1;j<=36;j++){
      const u=j/36,f=u*u*(3-2*u);
      visitor.heading=heading+f*(stairs?.95:Math.PI*.93);
      visitor.pitch=pitch+f*(-.17-pitch);
      take.push(frame(visitor,at+u*2));
    }
    t=at+2.5;
    take.push(frame(visitor,t));
    t+=.25;
    frames.push(...take);
  }
  if(!frames.length)return;
  return {frames,duration:frames.at(-1)!.time};
}

export function poseAt(path:TourPath,progress:number):View {
  const {frames,duration}=path, t=clamp(progress)*duration;
  let left=0,right=frames.length;
  while(left+1<right){
    const mid=(left+right)>>1;
    if(frames[mid].time<=t)left=mid;else right=mid;
  }
  const a=frames[left], b=frames[left+1];
  if(!b || b.cut || t===a.time)return a;
  const u=(t-a.time)/(b.time-a.time);
  const lerp=(from:number,to:number)=>from+(to-from)*u;
  const heading=b.heading-a.heading;
  const p=a.point,q=b.point;
  return {heading:a.heading+u*Math.atan2(Math.sin(heading),Math.cos(heading)),pitch:lerp(a.pitch,b.pitch),
    point:{...(u<.5?p:q),x:lerp(p.x,q.x),y:lerp(p.y,q.y),height:lerp(p.height,q.height),
      level:p.level===q.level?p.level:((lerp(p.stairProgress??0,q.stairProgress??1)<.5)?
        Math.min(p.level,q.level):Math.max(p.level,q.level))}};
}

export function pathChapters(path:TourPath) {
  const result:{time:number;level:number;number:number}[]=[];
  for(const f of path.frames){
    const last=result.at(-1);
    if(!last || f.cut || f.mark || f.point.level!==last.level)
      result.push({time:f.time,level:f.point.level,number:result.length+1});
  }
  return result;
}

export function pathStorageKey(scene:unknown) {
  // Persist camera coordinates only, never the source document. Sort object
  // keys because server reads may reorder the stored JSON properties.
  const json=JSON.stringify(scene,(_,v)=>v && typeof v==="object" && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v);
  let a=2166136261,b=5381;
  for(let i=0;i<json.length;i++){
    a=Math.imul(a^json.charCodeAt(i),16777619);
    b=Math.imul(b,33)^json.charCodeAt(i);
  }
  return "dreyfusslab:walk:1:"+a.toString(36)+"."+b.toString(36);
}

export function readPath(raw:string|null,levels:number):TourPath|undefined {
  if(!raw || raw.length>1_500_000)return;
  try{
    const {frames,duration}=JSON.parse(raw) as TourPath;
    if(!Array.isArray(frames) || frames.length<2 || frames.length>4002 || frames[0].time!==0 ||
      duration!==frames.at(-1)!.time || !(duration>=1 && duration<=maxSeconds))return;
    let at=-1;
    for(const f of frames) {
      const p=f.point;
      if(![f.time,f.heading,f.pitch,p.x,p.y,p.height,p.level].every(Number.isFinite) ||
        Math.abs(f.pitch)>1.35 || f.time<=at || !Number.isInteger(p.level) || p.level<0 || p.level>=levels ||
        (p.stairProgress!==undefined && (!Number.isFinite(p.stairProgress) || p.stairProgress<0 || p.stairProgress>1)) ||
        (p.pathHeading!==undefined && !Number.isFinite(p.pathHeading)))return;
      at=f.time;
    }
    return {duration,frames};
  }catch{return;}
}
