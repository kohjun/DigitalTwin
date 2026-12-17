import * as THREE from "three";
import type { Point } from "@/lib/api";
import { surfaceMaps } from "../three/interiorSurface";
import { batch, material, prism } from "./project";
import type { Flight } from "./connected-types";
import type { WalkPoint } from "./walk-map";
import { flightGeometry, type FlightSection } from "./flight-geometry";

// All connectors share world XY positions. Vertical coordinates are relative
// to their supporting floor so they can separate with that floor in the overview.
export function frame(start: Point, end: Point, height=0) {
  const dx=end[0]-start[0], dy=end[1]-start[1];
  const length=Math.hypot(dx,dy), yaw=Math.atan2(dy,dx);
  function place(g:THREE.BufferGeometry, x:number, y:number, side:number) {
    return g.rotateY(yaw).translate(start[0]+(dx*x-dy*side)/length,height+y,-start[1]-(dy*x+dx*side)/length);
  }
  return {length,place};
}

export function finishes() {
  return {
    oak:material("#b99169",surfaceMaps("oak")),
    plaster:material("#dfcfb9"),
    bronze:material("#523d30",{metalness:.4}),
    glow:material("#ffe3aa",{emissive:"#ffba65",emissiveIntensity:1.1}),
    joints:material("#aa9982"),
    leaves:material("#647849"),
    white:material("#fff8e8"),
    glass:material("#abc9c6",{transparent:true,opacity:.28,depthWrite:false}),
  };
}

export type Finishes=ReturnType<typeof finishes>;
export type Parts=ReturnType<typeof batch>;
type Move=(point:WalkPoint)=>void;
const lerp=([x,y]:Point,[u,v]:Point,k:number):Point=>[x+(u-x)*k,y+(v-y)*k];
const height=.95;

export function guard(parts:Parts,paint:Finishes,a:Point,b:Point,za=0,zb=0,upper=true) {
  const {length,place}=frame(a,b);
  if(length<.00001)return;
  const posts=Math.ceil(length/.16);
  for(let i=0;i<posts;i++){
    const t=(i+.5)/posts;
    parts.add(paint.bronze,place(new THREE.BoxGeometry(.022,height+(upper?0:.17),.022),t*length,za+(zb-za)*t+height/2-(upper?0:.085),0));
  }
  const cap=new THREE.BoxGeometry(Math.hypot(length,zb-za)+.012,.05,.05).rotateZ(Math.atan2(zb-za,length));
  parts.add(upper ? paint.oak : paint.bronze,place(cap,length/2,(za+zb)/2+height,0));
}

function straight(parts:Parts,paint:Finishes,flight:Flight,rise:number,ramp:boolean) {
  const {start,end,width}=flight;
  const {length:run,place}=frame(start,end);
  const count=Math.ceil(rise/.18), step=rise/count, tread=run/count;
  const half=width/2, thickness=.042;
  function box(surface:THREE.Material,x:number,y:number,side:number,w:number,h:number,d:number,roll=0) {
    parts.add(surface,place(new THREE.BoxGeometry(w,h,d).rotateZ(roll),x,y,side));
  }

  // One solid profile for the whole flight with no internal riser faces.
  const profile=[new THREE.Vector2(0,0),new THREE.Vector2(run,0)];
  if(ramp){
    profile.push(new THREE.Vector2(run,rise));
    const slope=Math.atan2(rise,run);
    const length=Math.hypot(run,rise);
    box(paint.oak,run/2,rise/2,0,length,.014,width,slope);
    for(const side of [half-.04,.04-half])box(paint.glow,run/2,rise/2+.015,side,length,.016,.025,slope);
  }else for(let i=count-1;i>=0;i--){
    const x=i*tread, top=(i+1)*step;
    profile.push(new THREE.Vector2(x+tread,top-thickness),new THREE.Vector2(x,top-thickness));
    box(paint.oak,x+tread/2-.01,top-thickness/2,0,tread+.02,thickness,width);
    if(i%3===0)box(paint.glow,x-.009,top-thickness-.005,0,.012,.01,width*.82);
  }
  const closed=new THREE.ExtrudeGeometry(new THREE.Shape(profile),{depth:width-.04,bevelEnabled:false});
  parts.add(paint.plaster,place(closed,0,0,half-.02));
}

// Sample the two actual rails. Preserve intermediate points on each tread,
// including the transition between a straight run and a bend.
function sample(sections:FlightSection[],t:number) {
  const index=sections.findIndex(s=>s.t>=t);
  if(index<=0)return index===0?sections[0]:sections[sections.length-1];
  const p=sections[index-1],q=sections[index],f=(t-p.t)/(q.t-p.t);
  return {t,left:lerp(p.left,q.left,f),right:lerp(p.right,q.right,f)};
}

function curved(parts:Parts,paint:Finishes,sections:FlightSection[],rise:number){
  const count=Math.ceil(rise/.18);
  for(let i=0;i<count;i++){
    const start=i/count,end=(i+1)/count,z=end*rise;
    const path=[sample(sections,start),...sections.filter(s=>s.t>start+1e-7 && s.t<end-1e-7),sample(sections,end)];
    const right=path.map(s=>s.right);
    const left=path.map(s=>s.left).reverse();
    parts.add(paint.oak,prism([...right,...left],.04,z-.04));
    const support=[...path.map(s=>lerp(s.right,s.left,.018)),...path.map(s=>lerp(s.left,s.right,.018)).reverse()];
    parts.add(paint.plaster,prism(support,z-.04));
  }
}

function lift(parts:Parts|null,upper:Parts|null,details:THREE.Group,paint:Finishes,flight:Flight,base:number,rise:number):Move|undefined {
  const {start,end,width}=flight;
  const {length,place}=frame(start,end);
  const half=width/2;
  // The through-car has opposed entrances. Only the lower entry and upper
  // exit are open. The floor and both waist rails follow the walker's height.
  const car=new THREE.Group();
  car.name="승강판";
  const cabin=parts?batch(car):null;
  cabin?.add(paint.oak,place(new THREE.BoxGeometry(length,.072,width),length/2,-.036,0));
  for(const side of [half-.03,.03-half]){
    for(const x of [.025,length-.025]){
      parts?.add(paint.bronze,place(new THREE.BoxGeometry(.05,rise,.05),x,rise/2,side));
      upper?.add(paint.bronze,place(new THREE.BoxGeometry(.05,2.1,.05),x,1.05,side));
    }
    parts?.add(paint.glass,place(new THREE.BoxGeometry(length-.05,rise,.014),length/2,rise/2,side));
    upper?.add(paint.glass,place(new THREE.BoxGeometry(length-.05,2.1,.014),length/2,1.05,side));
    for(const h of [.075,.98])cabin?.add(paint.bronze,place(new THREE.BoxGeometry(length-.07,.045,.044),length/2,h,side));
    cabin?.add(paint.glow,place(new THREE.BoxGeometry(length-.06,.012,.02),length/2,.946,side));
  }
  parts?.add(paint.joints,place(new THREE.BoxGeometry(.026,rise,width-.04),length-.015,rise/2,0));
  upper?.add(paint.joints,place(new THREE.BoxGeometry(.026,2.1,width-.04),.015,1.05,0));
  if(rise>2.1)parts?.add(paint.joints,place(new THREE.BoxGeometry(.03,rise-2.1,width),.015,1.05+rise/2,0));
  for(const [level,x] of [[parts,0],[upper,length]] as const){
    level?.add(paint.bronze,place(new THREE.BoxGeometry(.12,.14,width),x,2.07,0));
    level?.add(paint.glow,place(new THREE.BoxGeometry(.128,.044,width*.47),x,2.05,0));
    level?.add(paint.bronze,place(new THREE.BoxGeometry(.05,.006,width),x,0,0));
  }
  if(!cabin)return;
  cabin.finish();
  details.add(car);
  return point=>{car.position.y=Math.max(0,Math.min(rise,point.height-base));};
}

export function connector(flight:Flight,base:number,rise:number,parts:Parts,upper:Parts,
  details:THREE.Group,paint:Finishes,show:"lower"|"upper"|"both"="both") {
  const {ring,sections,kind}=flightGeometry(flight);
  if(kind==="lift"){
    return {ring,move:lift(show==="upper"?null:parts,show==="lower"?null:upper,details,paint,flight,base,rise)};
  }
  if(show!=="upper"){
    if(kind==="straight" || kind==="ramp")straight(parts,paint,flight,rise,kind==="ramp");
    else curved(parts,paint,sections,rise);
  }
  // Keep the arrival end of the upper shaft and the lower approach clear.
  if(show!=="lower")guard(upper,paint,sections[0].left,sections[0].right);
  const extra=kind==="ramp" ? 0 : .085;
  for(let i=1;i<sections.length;i++){
    const p=sections[i-1],q=sections[i];
    for(const side of ["left","right"] as const){
      if(show!=="lower")guard(upper,paint,p[side],q[side]);
      if(show!=="upper")guard(parts,paint,lerp(p[side],p.center,.065),lerp(q[side],q.center,.065),
        p.t*rise+extra,q.t*rise+extra,false);
    }
  }
  return {ring};
}
