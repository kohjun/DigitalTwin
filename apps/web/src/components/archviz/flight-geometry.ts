import type { Point } from "@/lib/api";
import type { Flight, FlightKind, Placement } from "./connected-types.ts";

export type FlightSection = {center: Point; left: Point; right: Point; t: number};
export const landing = .9;
const add = ([x,y]:Point,[u,v]:Point,n=1):Point => [x+n*u,y+n*v];
const side = ([x,y]:Point):Point => [-y,x];
const angleOf = (kind:FlightKind) =>
  kind==="turn" ? Math.PI/2 : kind==="switchback" ? Math.PI : kind==="spiral" ? 1.5*Math.PI : 0;

export function minimumRun(kind:FlightKind,width:number) {
  const bend=angleOf(kind);
  // Keep the inner rail clear of the rotation centre. Give a spiral a
  // wider core since the two ends turn back towards one another.
  const min=kind==="spiral"?bend*(width/2+.35):bend*(width/2+.10)+.4;
  return Math.max(1.2,Math.ceil(min*100)/100);
}

function path(start:Point,axis:Point,kind:FlightKind,run:number,width:number) {
  const sections:FlightSection[]=[];
  const across=side(axis), bend=angleOf(kind);
  function section(center:Point,heading:Point,t:number){
    const left=add(center,side(heading),width/2);
    const right=add(center,side(heading),-width/2);
    sections.push({center,left,right,t});
  }
  const at = (x:number,y=0) => add(add(start,axis,x),across,y);
  if (!bend) {
    section(start,axis,0);
    if(kind==="lift"){
      section(at(run*.25),axis,0);
      section(at(run*.75),axis,1);
    }
    section(at(run),axis,1);
    return {sections,exit:axis};
  }

  // Build both rails and the centre line from the same circular sweep.
  // 'run' is plan arc length, never the chord joining the two doors.
  const radius=kind==="spiral"?run/bend:width/2+.1;
  const lead=kind==="spiral"?0:(run-radius*bend)/2;
  const n=Math.round(bend*24/Math.PI);
  if(lead>0)section(start,axis,0);
  let exit=axis;
  for(let i=0;i<=n;i++){
    const a=bend*i/n, s=Math.sin(a), c=Math.cos(a);
    exit=[axis[0]*c-axis[1]*s,axis[1]*c+axis[0]*s];
    section(at(lead+radius*s,radius*(1-c)),exit,(lead+a*radius)/run);
  }
  if(lead>0)section(add(sections.at(-1)!.center,exit,lead),exit,1);
  return {sections,exit};
}

/** Geometry in the coordinate system of the supplied flight. The ring is
 * counterclockwise. Straight flights saved before the editor have only ends. */
export function flightGeometry(flight:Flight) {
  const {start,end,width,kind="straight"}=flight;
  const delta=add(end,start,-1);
  const run=flight.run??Math.hypot(...delta);
  const axis:Point=flight.axis??[delta[0]/run,delta[1]/run];
  const {sections,exit}=path(start,axis,kind,run,width);
  const ring=[...sections.map(s=>s.right),...sections.map(s=>s.left).reverse()];
  return {kind,axis,exit,sections,ring};
}

/** The upper plan may have a different origin. Anchor each end locally until
 * both plans have been checked and the global upper-floor offset is known. */
export function placementFlight(p:Placement,anchor:"bottom"|"top"="bottom") {
  const {axis,kind="straight",width,run}=p;
  const delta=path([0,0],axis,kind,run,width).sections.at(-1)!.center;
  const start=anchor==="bottom"?p.bottom:add(p.top,delta,-1);
  const end=anchor==="bottom"?add(start,delta):p.top;
  return {start,end,from:0,to:1,axis,kind,width,run};
}

/** Keep the cutout and the open approach at this floor free of furniture. */
export function flightKeepout(flight:Flight,index:number,offset:Point=[0,0]):Point[][] {
  if(index!==flight.from && index!==flight.to)return [];
  const {ring,sections,axis,exit}=flightGeometry(flight);
  const lower=index===flight.from;
  const {left,right}=lower?sections[0]:sections.at(-1)!;
  const direction=lower?axis:exit;
  const reach=lower?-landing:landing;
  const approach=[left,right,add(right,direction,reach),add(left,direction,reach)];
  if(lower)approach.reverse();
  return [ring,approach].map(poly=>poly.map(p=>add(p,offset,-1)));
}
