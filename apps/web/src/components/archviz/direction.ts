import { CatmullRomCurve3, Vector3 } from "three";

export const DURATION = 40;
export const chapters = [
  { name:"평면도", start:0, at:0 },
  { name:"입체 전환", start:.15, at:.238 },
  { name:"실내", start:.35, at:.49 },
  { name:"360° 회전", start:.65, at:.72 },
  { name:"전체 보기", start:.85, at:1 },
];

type XYZ = [number,number,number];
export type Pose = { eye:XYZ; target:XYZ };
export type Site = {
  center:[number,number]; size:[number,number]; height:number; walk:Pose[]; walkable:boolean;
};
export const house:Site = {
  center:[0,0],size:[20,17],height:6.8,walkable:true,walk:[
    {eye:[-2,1.63,6.6], target:[-2,1.45,-1.3]},
    {eye:[-2,1.58,4], target:[-2.45,1.36,-1.6]},
    {eye:[-2,1.53,2.55], target:[-3,1.25,-1.7]},
    {eye:[-1,1.56,1.8], target:[-1.05,1.25,-2.1]},
    {eye:[.45,1.55,1], target:[2.8,1.25,-2.3]},
    {eye:[1.45,1.55,.6], target:[3.7,1.23,-2.2]},
    {eye:[1.9,1.56,2.3], target:[2.7,1.35,-1.55]},
    {eye:[2.1,1.7,5.3], target:[-.6,1.25,-.7]},
  ],
};
export function ramp(a:number,b:number,t:number) {
  const f = Math.min(1,Math.max(0,(t-a)/(b-a)));
  return f*f*(3-2*f);
}

export function buildup(p:number) {
  const cut = ramp(.36,.431,p)*(1-ramp(.595,.648,p));
  return {
    ink:1-ramp(.162,.203,p), cut,
    scale:[ramp(.15,.183,p),ramp(.171,.237,p),ramp(.204,.26,p),
      ramp(.239,.302,p),ramp(.288,.331,p),ramp(.298,.347,p)],
  };
}

function path(poses:Pose[], key:keyof Pose) {
  const points=poses.map(p=>new Vector3(...p[key]));
  const curve=points.length>1 ? new CatmullRomCurve3(points,false,"centripetal") : null;
  return (t:number)=>curve ? curve.getPoint(t) : points[0].clone();
}
const mix=(a:number,b:number,t:number)=>a+(b-a)*t;
const fov=39;
type Frame = { eye:Vector3; focus:Vector3; fov:number };
function blend(a:Frame,b:Frame,t:number):Frame {
  return {eye:a.eye.clone().lerp(b.eye,t),focus:a.focus.clone().lerp(b.focus,t),fov:mix(a.fov,b.fov,t)};
}

/** Fit the projected eight corners. The radius stays fixed during the orbit. */
export function direct(site:Site,aspect:number) {
  const demo=site===house;
  const [x,z]=site.center,[w,d]=site.size;
  const h=site.height, centre=new Vector3(x,h*(demo?.185:.20),z);
  const safe=Math.max(.18,aspect);
  const walkEye=path(site.walk,"eye"),walkLook=path(site.walk,"target");
  function fly(az:number,pitch:number,r:number,angle=fov):Frame {
    const eye=new Vector3().setFromSphericalCoords(r,Math.PI/2-pitch,az).add(centre);
    return {eye,focus:centre,fov:angle};
  }
  function fit(pitch:number) {
    const span=Math.hypot(w,d)/2;
    const v=Math.tan(fov*Math.PI/360);
    const depth=span*Math.cos(pitch)+h*.63*Math.sin(pitch);
    return Math.max(span/(v*safe)+depth*.44,
      (span*Math.sin(pitch)+h*.63*Math.cos(pitch))/v+depth*.45)*1.07;
  }
  const planDist=Math.max((demo?15.7:w)/safe,demo?11:d)*.565/Math.tan(fov*Math.PI/360);
  const tilt=fly(.57,Math.PI/4,fit(Math.PI/4)*.97);
  const orbitPitch=demo?.295:.79;
  const orbitDist=fit(orbitPitch);
  const orbit=(t:number)=>fly(.33+Math.PI*2*t,orbitPitch,orbitDist);
  const settle=fly(.59,demo?.5:.91,fit(demo?.5:.91)*.96);
  const inside=(t:number):Frame=>({eye:walkEye(t),focus:walkLook(t),fov:site.walkable?(safe<.86?79:68):53});
  function above(at:number){
    if(demo || !site.walkable)return inside(at);
    const focus=walkEye(at);
    const back=focus.clone().sub(walkLook(at)).setY(0).normalize().multiplyScalar(.135);
    return {eye:focus.clone().add(back).add(new Vector3(0,Math.max(1,h),0)),focus,fov:57};
  }
  const approach=above(0),depart=above(1);
  return (progress:number,poster=false):Frame=>{
    if(poster)return fly(.56,.453,fit(.453)*.94);
    if(progress<.35) {
      const p=ramp(.15,.35,progress);
      // Offset avoids a pole singularity, keeping north at the top of the drawing.
      const from=new Vector3(x,0,z);
      const r=mix(planDist*(1.045-.045*ramp(0,.15,progress)),tilt.eye.distanceTo(centre),p);
      const pose=fly(.57*p,mix(Math.PI/2-.00001,Math.PI/4,p),r);
      pose.focus=from.lerp(centre,p);
      pose.eye.add(pose.focus).sub(centre);
      return pose;
    }
    if(progress<.427)return blend(tilt,approach,ramp(.35,.427,progress));
    const begin=demo?.427:.458,end=demo?.602:.57;
    if(progress<begin)return blend(approach,inside(0),ramp(.427,begin,progress));
    if(progress<end)return inside(ramp(begin,end,progress));
    if(progress<.602)return blend(inside(1),depart,ramp(end,.602,progress));
    if(progress<.65)return blend(depart,orbit(0),ramp(.602,.65,progress));
    if(progress<.85) return orbit(ramp(.65,.85,progress));
    return blend(orbit(1),settle,ramp(.85,1,progress));
  };
}
