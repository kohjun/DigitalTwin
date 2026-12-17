import type { Point } from "./api";
import { dist, ensureCcw, ringProblem, roundPoint, signedArea } from "./plan-geometry.ts";

export type Shot = { aspect:number; panorama:boolean; fov:number; pitch:number; roll:number; height:number };
export type Mark = { shot:number; uv:Point };
export type Pair = { from:Point[]; to:Point[] };
type Transform = (p:Point)=>Point;
const rad=Math.PI/180;

// Image axes are right/down. The world floor uses right/forward, in metres.
export function viewRay([u,v]:Point,s:Shot):[number,number,number]|undefined {
  if(![u,v,s.height,s.aspect,s.fov,s.pitch,s.roll].every(Number.isFinite)||s.aspect<=0||
    s.height<.2||s.height>10||u<0||u>100||v<0||v>100)return;
  let x:number,y:number,z:number;
  if(s.panorama){
    const yaw=(u-50)*3.6*rad, depression=(v-50)*1.8*rad;
    x=Math.sin(yaw)*Math.cos(depression); y=Math.sin(depression); z=Math.cos(yaw)*Math.cos(depression);
  } else {
    if(s.fov<15||s.fov>125)return;
    const f=Math.tan(s.fov*rad/2)/50;
    x=(u-50)*f; y=(v-50)*f/s.aspect; z=1;
  }
  const r=s.roll*rad,t=s.pitch*rad;
  const right=x*Math.cos(r)-y*Math.sin(r), down=x*Math.sin(r)+y*Math.cos(r);
  const fall=down*Math.cos(t)+z*Math.sin(t),forward=z*Math.cos(t)-down*Math.sin(t);
  return [right,forward,fall];
}

export function ground(uv:Point,s:Shot):Point|undefined {
  const ray=viewRay(uv,s);
  if(!ray)return;
  const [right,forward,fall]=ray;
  if(fall<=0 || Math.hypot(right,forward)*s.height>fall*100)return;
  return [right*s.height/fall,forward*s.height/fall];
}

// Two corresponding ground landmarks determine translation, orientation and
// scale. Reject a large scale discrepancy rather than silently stretching a view.
export function align(shots:Shot[],pairs:Pair[]) {
  const maps:Transform[]=[p=>p], ratios:number[]=[];
  let issue="";
  for(let i=1;i<shots.length;i++){
    const pair=pairs[i-1];
    if(!pair||pair.from.length<2||pair.to.length<2){issue="두 장면에서 같은 바닥 지점 A와 B를 차례로 누르세요.";break;}
    const [a,b]=pair.from.map(p=>ground(p,shots[i-1]));
    const [c,d]=pair.to.map(p=>ground(p,shots[i]));
    if(!a||!b||!c||!d){issue="기준점은 수평선 아래 바닥에 놓으세요.";break;}
    if(Math.min(dist(a,b),dist(c,d))<.3){issue="서로 30cm 이상 떨어진 기준점을 고르세요.";break;}
    const ratio=dist(a,b)/dist(c,d);
    if(ratio<.7||ratio>1.43){issue="두 장면의 기준 길이가 맞지 않습니다. 점 순서와 촬영 각도를 확인하세요.";break;}
    const A=maps[i-1](a),B=maps[i-1](b);
    const dx=d[0]-c[0],dy=d[1]-c[1],den=dx*dx+dy*dy;
    const m=((B[0]-A[0])*dx+(B[1]-A[1])*dy)/den;
    const n=((B[1]-A[1])*dx-(B[0]-A[0])*dy)/den;
    maps.push(([x,y])=>[A[0]+m*(x-c[0])-n*(y-c[1]),A[1]+n*(x-c[0])+m*(y-c[1])]);
    ratios.push(ratio);
  }
  return {maps,issue,ratios};
}

export function capturePlan(shots:Shot[],pairs:Pair[],marks:Mark[],reference?:number) {
  const {maps,issue}=align(shots,pairs);
  const raw:Point[]=[];
  for(const {shot,uv} of marks){
    if(!maps[shot])return {error:issue||"장면을 먼저 연결하세요."};
    const p=ground(uv,shots[shot]);
    if(!p)return {error:"수평선에 너무 가깝거나 위에 있는 점이 있습니다. 바닥에 점을 놓거나 기울기를 조정하세요."};
    raw.push(maps[shot](p));
  }
  if(raw.length<3||raw.length>128)return {error:"바닥 둘레를 따라 모서리를 3~128개 찍으세요."};
  const baseline=dist(raw[0],raw[1]);
  if(baseline<.05)return {error:"첫 두 점을 더 멀리 놓으세요."};
  const scale=reference==null?1:reference/baseline;
  if(!Number.isFinite(scale)||scale<=0)return {error:"첫 변의 실측 길이를 확인하세요."};
  const minX=Math.min(...raw.map(p=>p[0])), minY=Math.min(...raw.map(p=>p[1]));
  const points=ensureCcw(raw.map(([x,y])=>roundPoint([(x-minX)*scale,(y-minY)*scale])));
  const error=ringProblem(points);
  if(error)return {error};
  if(points.some((p,i)=>dist(p,points[(i+1)%points.length])<.05))return {error:"서로 가까운 모서리를 합쳐 주세요. 최소 벽 길이는 5cm입니다."};
  const width=Math.max(...points.map(p=>p[0])),depth=Math.max(...points.map(p=>p[1]));
  if(Math.min(width,depth)<1||Math.max(width,depth)>500)return {error:"전체 가로와 세로가 각각 1~500m가 되도록 확인하세요."};
  const origin:Point=[-minX*scale,-minY*scale];
  return {points,width,depth,baseline,area:signedArea(points),origin,scale};
}
