import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { patchWatercolorMaterial } from "@/lib/watercolorMaterial";
import { surfaceMaps } from "../three/interiorSurface";
import { plantGeometry } from "../three/plantGeometry";

const ink = "#3f3830", line = "#897665", paper = "#fffdfa";
const cream = "#eae2d2", oak = "#bd8657", walnut = "#825031", bronze = "#3e352f";
const linen = "#ded4c0", brass = "#ad8750", olive = "#536448", clay = "#ac6044";
const tau = Math.PI * 2;
const level = 3.25;

function surface(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return { ctx, texture };
}

// All draughting coordinates are in the same XZ plane and metres as the building.
// Structural and furniture footprints are stamped as their geometry is assembled.
function drawing() {
  const { ctx: c, texture } = surface(1848,1272);
  c.translate(924,636);
  c.scale(120,120);
  const rect = (x: number, z: number, w: number, d: number, fill=paper, weight=.019) => {
    c.beginPath();
    c.rect(x-w/2,z-d/2,w,d);
    if (fill) { c.fillStyle=fill; c.fill(); }
    if (weight) { c.strokeStyle=ink; c.lineWidth=weight; c.stroke(); }
  };
  const circle = (x: number,z: number,r: number,fill=paper) => {
    c.beginPath(); c.arc(x,z,r,0,tau);
    c.fillStyle=fill; c.fill(); c.lineWidth=.02; c.strokeStyle=ink; c.stroke();
  };
  const stroke = (x: number,z: number,u: number,v: number,weight=.016,color=line) => {
    c.beginPath(); c.moveTo(x,z); c.lineTo(u,v);
    c.strokeStyle=color; c.lineWidth=weight; c.stroke();
  };
  const label = (text: string,x: number,z: number,size=.15) => {
    c.font="500 "+Math.round(size*100)+"px Arial, sans-serif";
    c.textAlign="center"; c.textBaseline="middle"; c.fillStyle=ink;
    c.save(); c.translate(x,z); c.scale(.01,.01); c.fillText(text,0,0); c.restore();
  };
  function dimension(ticks: number[], at: number) {
    stroke(ticks[0]-.16,at,ticks[ticks.length-1]+.16,at,.012);
    ticks.forEach((a,i) => {
      stroke(a,at-.09,a,at+.19,.012);
      stroke(a-.06,at+.06,a+.06,at-.06,.027,ink);
      if (i>0) label(String(Math.round(1000*(a-ticks[i-1]))),(a+ticks[i-1])/2,at-.15);
    });
  }
  rect(0,0,12,8,"#fcf8ef");
  for (let i=1;i<40;i++) stroke(-6,-4+.2*i,6,-4+.2*i,.008,"#e7ded0");
  dimension([-6,-1.04,.2,6],-4.36);
  dimension([-6,6],-4.88);
  c.save(); c.rotate(-tau/4);
  dimension([-4,2.43,4],-6.38);
  dimension([-4,4],-6.91);
  c.restore();
  label("L I V I N G",-3.64,2.93,.18);
  label("D I N I N G",4.37,3.49,.16);
  label("K I T C H E N",3.63,-2.49,.16);
  label("G A L L E R Y",.38,2.63,.16);
  label("S T O R E",-3.52,-3.18,.14);
  label("N",6.94,-4.07,.23);
  stroke(6.94,-3.8,6.94,-3.02,.018,ink);
  stroke(6.94,-3.8,6.8,-3.27,.034,ink);
  stroke(6.94,-3.8,7.08,-3.27,.014,ink);
  label("0",3,4.73); label("1",4,4.73); label("2 m",5,4.73);
  rect(3.5,4.51,1,.09,ink); rect(4.5,4.51,1,.09);
  label("1 F     /     G A R D E N   H O U S E",-4.28,4.55,.16);
  const plan = new THREE.Group();
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(15.4,10.6),new THREE.MeshBasicMaterial({
    map:texture, transparent:true, depthWrite:false, toneMapped:false,
  }));
  plane.rotation.x=-tau/4;
  plane.position.y=.022;
  plan.add(plane);
  return { c, plan, rect, circle, stroke, texture };
}

// Tiled limestone with fawn striations and small mineral pores. Coordinates come
// from metre projection, so adjacent panels register without stretching a tile.
function stoneMap() {
  const { ctx, texture } = surface(512,512);
  ctx.fillStyle="#faf8f4"; ctx.fillRect(0,0,512,512);
  let seed = 47;
  const random = () => ((seed = (seed*16807)%2147483647)/2147483647);
  for (let i=0;i<2400;i++) {
    const x=random()*512, y=random()*512;
    ctx.fillStyle=i<220 ? "#8b77640d" : "#84684624";
    ctx.fillRect(x,y,i<220?random()*170:random()*4,i<220?random()*6:random()*1.6);
  }
  texture.wrapS=texture.wrapT=THREE.RepeatWrapping;
  return texture;
}

// Repeated details share a single material and a single mesh per moving layer.
export function buildVilla() {
  const layers = Array.from({length:5}, () => new THREE.Group());
  const [slab, envelope, lounge, upper, roof] = layers;
  const {c, plan, rect, circle, stroke, texture: drawingMap} = drawing();
  const stone = stoneMap();
  const {ctx: ao, texture: contact} = surface(1152,768);
  ao.translate(576,384);
  ao.scale(96,96);
  // Bake the footprints of floor-level objects into one transparent AO matte.
  function shadow(x:number,z:number,w:number,d:number,strength=.44) {
    ao.save();
    ao.translate(x,z);
    ao.scale(w,d);
    const pool=ao.createRadialGradient(0,0,0,0,0,1);
    pool.addColorStop(0,"#291c10");
    pool.addColorStop(.43,"#291c10b9");
    pool.addColorStop(1,"#291c1000");
    ao.fillStyle=pool;
    ao.globalAlpha=strength;
    ao.fillRect(-1,-1,2,2);
    ao.restore();
  }
  const finish = (params: THREE.MeshStandardMaterialParameters) =>
    patchWatercolorMaterial(new THREE.MeshStandardMaterial({ vertexColors:true, ...params }), { walk:true });
  const styles = {
    plaster: finish({roughness:.72}),
    limestone: finish({map:stone, roughness:.53}),
    oak: finish({...surfaceMaps("oak"), roughness:.55}),
    textile: finish({...surfaceMaps("linen"), roughness:.92}),
    metal: finish({roughness:.34, metalness:.52}),
    glass: finish({roughness:.13,metalness:.26,transparent:true,opacity:.21,depthWrite:false}),
    light: finish({emissive:"#ffb45d",emissiveIntensity:2.1,roughness:.6}),
  };
  type Finish = keyof typeof styles;
  type Geo = THREE.BufferGeometry;
  const batches = new Map<THREE.Group, Map<Finish,Geo[]>>();
  let g = slab;
  function add(source: Geo, pigment: string, kind: Finish="plaster") {
    let batch=batches.get(g);
    if (!batch) batches.set(g,batch=new Map());
    if (!batch.has(kind)) batch.set(kind,[]);
    const geom = source.index ? source.toNonIndexed() : source;
    if (geom!==source) source.dispose();
    const {position:p,normal:n} = geom.attributes;
    const color = new THREE.Color(pigment);
    const colors = new THREE.Float32BufferAttribute(new Float32Array(p.count*3),3);
    const uvs = new THREE.Float32BufferAttribute(new Float32Array(p.count*2),2);
    const scale = kind==="oak" ? [1.36,.42] : kind==="textile" ? [.16,.16] : [1.8,1.8];
    for (let i=0;i<p.count;i++) {
      const x=p.getX(i), y=p.getY(i), z=p.getZ(i);
      const top=Math.abs(n.getY(i))>.65;
      const a=Math.abs(n.getX(i))>.65 ? z : x;
      const b=top ? z : y;
      uvs.setXY(i,a/scale[0],b/scale[1]);
      // Contact darkening at the feet of cabinetry and at soffits.
      const h=y>=level ? y-level : y;
      const shade=kind==="light" || top ? 1 : .8+.2*Math.min(1,Math.max(0,Math.min(h,3-h))/.3);
      colors.setXYZ(i,color.r*shade,color.g*shade,color.b*shade);
    }
    geom.setAttribute("uv",uvs);
    geom.setAttribute("color",colors);
    batch.get(kind)!.push(geom);
  }
  function box(x:number,y:number,z:number,w:number,h:number,d:number,color:string,kind:Finish="plaster",radius=0,yaw=0,roll=0) {
    const p=radius ? new RoundedBoxGeometry(w,h,d,1,radius) : new THREE.BoxGeometry(w,h,d);
    if (roll) p.rotateZ(roll);
    if (yaw) p.rotateY(yaw);
    add(p.translate(x,y,z),color,kind);
  }
  function drum(x:number,y:number,z:number,r:number,h:number,color:string,kind:Finish="plaster",bottom=r) {
    add(new THREE.CylinderGeometry(r,bottom,h,r>.25?36:16).translate(x,y,z),color,kind);
  }
  function ball(x:number,y:number,z:number,w:number,h:number,d:number,color:string,kind:Finish="plaster") {
    add(new THREE.SphereGeometry(1,14,9).scale(w/2,h/2,d/2).translate(x,y,z),color,kind);
  }
  function plant(x:number,y:number,z:number,w:number,h:number) {
    const {pot,foliage}=plantGeometry(w,w,h);
    add(pot.translate(x,y,z),"#b99976","limestone");
    add(foliage.translate(x,y,z),olive);
    if (!y) {
      circle(x,z,w*.32,"#e0e5d2");
      shadow(x,z,w*.61,w*.51);
      for(let i=0;i<9;i++)stroke(x,z,x+w*.41*Math.cos(i*2.4),z+w*.41*Math.sin(i*2.4));
    }
  }
  function lamp(x:number,y:number,z:number,r:number,drop:number) {
    drum(x,y-drop/2,z,.009,drop,bronze,"metal");
    drum(x,y-.02,z,.078,.04,bronze,"metal");
    drum(x,y-drop,z,r*.28,.15,brass,"metal",r);
    ball(x,y-drop-.084,z,r*1.27,r*1.04,r*1.27,cream,"light");
  }
  function screen(x:number,y:number,z:number,w:number,h:number) {
    const count = Math.round(w/.135);
    for(let i=0;i<count;i++) {
      const at=x-w/2+w*(i+.5)/count;
      box(at,y+h/2,z,.068,h,.14,i%3===0 ? "#a87447" : oak,"oak");
      if (!y) rect(at,z,.068,.14,ink,.006);
    }
  }
  function wall(x:number,z:number,w:number,d:number,color=cream) {
    box(x,1.5,z,w,3,d,color,"limestone");
    rect(x,z,w,d,ink);
  }
  // Window grids include individual panes, sill, transom and aluminium frame.
  function glazing(x:number,y:number,z:number,w:number,n:number,side=false) {
    function bar(u:number,h:number,a:number,b:number,t:number,glass=false) {
      box(x+(side?0:u),y+h,z+(side?u:0),side?t:a,b,side?a:t,glass?"#a6c1ca":bronze,glass?"glass":"metal");
    }
    for(let i=0;i<=n;i++) {
      const offset=w*(i/n-.5);
      bar(offset,1.5,.057,3,.11);
      if(i<n) bar(offset+w/n/2,1.5,w/n-.05,2.9,.017,true);
      if(!y)rect(x+(side?0:offset),z+(side?offset:0),side?.15:.05,side?.05:.15,ink);
    }
    for(const h of [.045,2.95]) bar(0,h,w,.09,.1);
    if (!y) {
      rect(x,z,side?.11:w,side?w:.11,"",.015);
      stroke(x-(side?0:w/2),z-(side?w/2:0),x+(side?0:w/2),z+(side?w/2:0));
    }
  }
  // A single continuous plinth with staggered oak boards.
  box(0,-.144,0,12.15,.25,8.12,"#bfae98","limestone");
  for(let row=0;row<36;row++) {
    const start=(row*1.5)%3.6;
    for(let a=-6-start;a<6;a+=3.6) {
      const lo=Math.max(-6,a), hi=Math.min(6,a+3.6);
      if (hi-lo>.01) box((hi+lo)/2,-.01,-4+(row+.5)*8/36,hi-lo-.003,.02,8/36-.003,
        ["#cda67d","#d8b994","#d5b18a","#cfaa85"][(row+Math.round(a*2)+16)%4],"oak");
    }
  }
  g=envelope;
  // Face the ceiling liner downwards. It anchors indoor pendants when the
  // roof withdraws, yet never obstructs the overhead cutaway.
  function ceiling(x:number,z:number,w:number,d:number) {
    add(new THREE.PlaneGeometry(w,d).rotateX(Math.PI/2).translate(x,2.983,z),cream,"limestone");
  }
  ceiling(-3.535,0,4.93,8);
  ceiling(3.115,0,5.77,8);
  ceiling(-.42,2.445,1.3,3.11);
  ceiling(-.42,-3.535,1.3,.93);
  // Finish the stair opening at the 1F ceiling, leaving no part of the roof
  // suspended in free orbit when the two upper layers are switched off.
  for(const x of [-1.093,.253])box(x,2.94,-1.09,.046,.086,3.969,oak,"oak");
  for(const x of [-5.5,-1.39,.75,5.42]) {
    box(x,2.967,.32,.058,.024,6.53,bronze,"metal");
    box(x,2.951,.32,.032,.013,6.31,cream,"light");
  }
  // A two-storey glazed stair bay gives the rear facade a matching focal point.
  wall(-3.548,-3.91,4.904,.18);
  wall(3.14,-3.91,5.72,.18);
  glazing(-.408,0,-3.908,1.376,2);
  screen(-4.93,0,-4.043,1.88,3);
  screen(1.019,0,-4.043,1.392,3);
  for (const x of [-3.49,-1.469,2.148,5.463]) {
    box(x,1.725,-4.035,.178,.879,.086,bronze,"metal");
    box(x,1.725,-4.09,.085,.742,.035,cream,"light");
  }
  wall(-5.9,-2.65,.2,2.4);
  wall(5.9,-2.76,.2,2.2);
  wall(-5.9,3.51,.2,1);
  wall(5.9,3.72,.2,.55);
  wall(-3.96,-2.43,3.78,.15);
  wall(-1.12,-3.14,.16,1.58);
  wall(-1.18,-2.43,.16,.15);
  wall(.1,3.89,1.84,.22,"#805333");
  glazing(-5.9,0,.78,4.47,3,true);
  glazing(5.9,0,.89,5.12,4,true);
  glazing(-4.5,0,3.87,2.76,2);
  glazing(4.4,0,3.87,2.9,2);
  screen(.1,0,4.04,1.84,3);
  screen(-5.3,0,4.02,1.13,3);
  screen(5.49,0,4.02,.77,3);
  for (const x of [-3.12,-.86,1.065,2.945]) box(x,1.5,3.87,.072,3,.15,bronze,"metal");
  for (const x of [-2,2]) box(x,2.93,3.87,2.25,.13,.1,bronze,"metal");
  // The storage door and its swing have the same hinge as the drawing.
  box(-1.66,1.11,-2.43,.81,2.22,.08,oak,"oak");
  box(-1.66,2.61,-2.43,.81,.78,.15,cream,"limestone");
  ball(-1.35,1.04,-2.35,.067,.067,.085,brass,"metal");
  stroke(-2.07,-2.43,-2.07,-3.24,.037,ink);
  c.beginPath(); c.arc(-2.07,-2.43,.81,-tau/4,0); c.lineWidth=.015; c.stroke();
  for(const x of [-5.75,5.75]) {
    for(const z of [-1.92,3.67]){
      box(x,1.64,z,.16,.58,.13,bronze,"metal");
      box(x,1.64,z+.073,.122,.53,.02,cream,"light");
    }
  }
  const steps=18, run=3.96, tread=run/steps;
  rect(-.42,-1.09,1.24,run);
  for (let i=0;i<steps;i++) {
    const z=.89-tread*(i+.5), y=level*(i+1)/steps;
    box(-.42,y-.046,z,1.22,.092,tread+.025,oak,"oak");
    box(-.42,y-.128,z-.09,1.2,.17,.04,walnut,"oak");
    for(const x of [-1.02,.18]) drum(x,y+.44,z,.013,.9,bronze,"metal");
    stroke(-1.04,z-tread/2,.2,z-tread/2);
  }
  for (const x of [-1.02,.18]) {
    add(new THREE.BoxGeometry(.048,.055,Math.hypot(run,level)).rotateX(Math.atan2(level,run))
      .translate(x,2.563,-1.09),bronze,"metal");
  }
  stroke(-.42,.7,-.42,-2.9,.023,ink);
  for(const x of [-.55,-.29])stroke(-.42,-2.9,x,-2.63,.023,ink);

  g=lounge;
  const occlusion = new THREE.Mesh(new THREE.PlaneGeometry(12,8), new THREE.MeshBasicMaterial({
    map:contact, depthWrite:false, transparent:true, toneMapped:false,
  }));
  occlusion.rotation.x=-Math.PI/2;
  occlusion.position.y=.036;
  g.add(occlusion);
  for(const side of [-1,1]) {
    shadow(5.98*side,0,.56,6,.38);
    shadow(0,3.98*side,8.9,.5,.42);
  }
  shadow(-.42,-1.15,1.33,3.5,.49);
  shadow(-3.7,-1.37,2.53,1.3,.69);
  shadow(-3.31,.18,.92,.81,.63);
  shadow(-3.9,1.26,.71,.65,.58);
  // A fluted oak feature wall with an original, layered landscape print.
  box(-3.9,1.5,-2.308,3.64,3,.08,walnut,"oak");
  screen(-3.9,0,-2.2,3.64,3);
  box(-3.9,1.775,-2.08,2.15,1.31,.09,bronze,"metal");
  box(-3.9,1.775,-2.022,2.1,1.26,.03,"#f6e8cd");
  ball(-3.63,1.97,-2,.54,.54,.018,"#c56136");
  box(-3.9,1.51,-1.988,1.89,.485,.014,"#c9ae88");
  box(-4.19,1.49,-1.977,1.22,.22,.01,"#9e553c","plaster",0,0,-.18);
  box(-3.75,1.43,-1.968,1.55,.16,.006,"#5c6758","plaster",0,0,.1);
  box(-3.9,1.323,-1.956,1.89,.109,.015,"#343c34");
  for(const x of [-5.24,-2.57]) {
    drum(x,1.83,-2.05,.038,.82,brass,"metal");
    drum(x,1.92,-2.048,.04,.53,"#ffeecc","light");
  }
  // Low modular sofa with individual rounded pads, lumbar rolls and contrasting cushions.
  rect(-3.48,.12,3.93,3.48,"#f1e7d8");
  rect(-3.48,.12,3.79,3.34,"",.012);
  box(-3.48,.014,.12,3.93,.027,3.48,"#c6a887","textile");
  box(-3.48,.028,.12,3.77,.006,3.32,"#dfcbb0","textile");
  for(let k=0;k<5;k++) {
    for(const side of [-1,1]) box(-3.48,.032,.12+side*(1.44+k*.027),3.72,.003,.01,"#9c7557");
  }
  box(-3.77,.145,-1.28,3.26,.22,1,walnut,"oak",.04);
  box(-3.77,.55,-1.74,3.39,.8,.25,linen,"textile",.105);
  rect(-3.77,-1.29,3.4,1.15);
  for (const side of [-1,1]) {
    box(-3.77+1.585*side,.44,-1.29,.22,.62,1.14,linen,"textile",.076);
    rect(-3.77+1.585*side,-1.29,.22,1.13);
  }
  for (let i=0;i<3;i++) {
    const x=-4.75+i*.98;
    box(x,.345,-1.192,.978,.255,.935,linen,"textile",.085);
    box(x,.71,-1.53,.978,.57,.255,linen,"textile",.115);
    rect(x,-1.192,.978,.935);
    rect(x,-1.53,.978,.255);
  }
  for(const [i,x] of [-4.88,-4.49,-2.63].entries())
    box(x,.68,-1.3,.47,.49,.174,[olive,"#e7bf8a",clay][i],"textile",.085,.21,(i-1)*.25);
  drum(-3.31,.216,.18,.36,.34,walnut,"oak",.48);
  drum(-3.31,.409,.18,.66,.066,"#ebdbc6","limestone");
  circle(-3.31,.18,.66);
  for (let i=0;i<3;i++) {
    const y=.444+i*.025;
    box(-3.5,y+.012,.26,.345,.019,.245,"#dfcfb5","plaster",0,.28*i);
    box(-3.5,y+.023,.26,.354,.005,.254,[olive,linen,clay][i],"plaster",0,.28*i);
  }
  ball(-3.06,.566,.04,.28,.27,.28,"#754b38");
  drum(-3.06,.73,.04,.069,.18,"#754b38","plaster",.043);
  drum(-3.06,.821,.04,.054,.003,"#381d12");
  for(const [i,a] of [-.51,.21,.69].entries()) {
    const stem=.35+.058*i;
    add(new THREE.CylinderGeometry(.002,.004,stem,5).translate(0,stem/2,0)
      .rotateZ(a).translate(-3.06,.807,.04),olive);
    for (let k=0;k<7;k++) {
      const t=stem*(.38+k*.095), sign=k%2===0?1:-1;
      add(new THREE.SphereGeometry(1,6,4).scale(.017,.054,.012).translate(0,.043,0)
        .rotateZ(.82*sign).translate(0,t,0).rotateZ(a).translate(-3.06,.807,.04),
        ["#7b854a",olive,"#839064"][i]);
    }
  }
  plant(-4.99,0,1.12,1.1,1.82);
  plant(-5.43,0,2.43,.58,.8);
  drum(-3.9,.233,1.26,.42,.4,"#9f4d2d","textile");
  drum(-3.9,.444,1.26,.42,.032,clay,"textile");
  circle(-3.9,1.26,.42);
  for (let i=0;i<3;i++) lamp(-3.6+.36*i,3,.135*(i%2),.24,[1.09,.73,.91][i]);

  // Kitchen, tall integrated appliances, base units and a veined stone splashback.
  rect(3.14,-3.48,5.34,.71);
  for(let i=0;i<8;i++) {
    const x=.81+i*.665;
    if(i<2 || i===7) {
      box(x,1.49,-3.49,.655,2.96,.63,walnut,"oak");
      box(x+.27,1.47,-3.154,.018,1.23,.028,brass,"metal");
      if(i===1) for(const y of [1,1.63]){
        box(x,y,-3.138,.62,.59,.045,bronze,"metal");
        box(x,y+.18,-3.086,.53,.03,.056,"#998472","metal");
      }
    } else {
      box(x,.46,-3.49,.654,.86,.62,walnut,"oak");
      box(x,2.36,-3.58,.658,1.26,.42,oak,"oak");
      box(x,.728,-3.167,.646,.013,.028,bronze,"metal");
    }
    stroke(x-.332,-3.84,x-.332,-3.13);
  }
  box(3.47,1.316,-3.796,3.35,.83,.046,"#edd8bf","limestone");
  box(3.47,.92,-3.47,3.35,.06,.69,"#ece0c9","limestone");
  box(3.47,1.716,-3.468,3.32,.015,.063,cream,"light");
  box(3.47,.96,-3.46,1.04,.02,.5,bronze,"metal");
  for(const x of [3.24,3.7])for(const z of [-3.57,-3.355])drum(x,.991,z,.097,.035,"#151413","metal");
  for(let i=0;i<4;i++) drum(4.34+i*.18,1.078,-3.53,.074,.26,["#a6754b",olive,bronze,cream][i]);
  plant(2.24,.95,-3.51,.46,.56);
  // Waterfall-edge island and basin. The aisle behind it is one metre deep.
  const islandX=3.73, islandZ=-1.27;
  shadow(islandX,islandZ,2.67,1.14,.61);
  shadow(3.17,-3.51,4.2,1.16,.64);
  rect(islandX,islandZ,3.24,1.08);
  box(islandX,.45,islandZ-.08,3.08,.9,.77,"#744329","oak");
  for(let i=0;i<45;i++) box(2.23+i*.068,.46,-.94,.036,.88,.078,oak,"oak");
  for(const x of [2.15,5.31]) box(x,.46,islandZ,.08,.92,1.08,"#e9dbc4","limestone");
  box(islandX,.96,islandZ,3.24,.085,1.08,"#e9dbc4","limestone",.017);
  box(3.38,1.005,islandZ,.69,.022,.45,"#463e36","metal");
  rect(3.38,islandZ,.69,.45);
  drum(3.38,1.16,-1.58,.026,.31,brass,"metal");
  box(3.38,1.31,-1.46,.052,.05,.28,brass,"metal",.02);
  drum(3.38,1.27,-1.33,.024,.09,brass,"metal");
  drum(4.69,1.076,-1.17,.202,.135,cream,"limestone",.118);
  for(let i=0;i<5;i++)ball(4.69+.1*Math.cos(i*1.4),1.16+i*.008,-1.17+.091*Math.sin(i*1.4),.133,.131,.135,i%2?"#c78d2d":olive);
  for(const x of [2.647,3.73,4.81]){
    const z=-.36;
    shadow(x,z,.386,.33,.42);
    circle(x,z,.224);
    drum(x,.682,z,.224,.09,"#654333","oak");
    for(const dx of [-.138,.138])for(const dz of [-.138,.138])drum(x+dx,.327,z+dz,.015,.655,bronze,"metal");
    box(x,.25,z+.14,.306,.03,.033,bronze,"metal");
    lamp(x,3,-1.24,.253,.947);
  }
  // Intimate breakfast table by the east windows.
  shadow(4.39,1.95,1.31,1.31,.52);
  drum(4.39,.37,1.95,.148,.735,walnut,"oak",.315);
  drum(4.39,.767,1.95,.762,.068,oak,"oak");
  circle(4.39,1.95,.762);
  plant(4.39,.801,1.95,.33,.42);
  lamp(4.39,3,1.95,.43,.93);
  for(let i=0;i<4;i++) {
    const a=tau*(i+.5)/4, dx=Math.cos(a), dz=Math.sin(a);
    const x=4.39+.94*dx, z=1.95+.94*dz;
    shadow(x,z,.425,.4,.41);
    circle(x,z,.273);
    drum(x,.467,z,.256,.091,olive,"textile");
    box(x+dx*.209,.69,z+dz*.209,.47,.35,.067,olive,"textile",.033,Math.PI/2-a);
    for(const dx of [-.15,.15])for(const dz of [-.15,.15])drum(x+dx,.217,z+dz,.018,.434,walnut,"oak");
    drum(4.39+.544*Math.cos(a),.816,1.95+.544*Math.sin(a),.104,.029,cream);
  }
  // Recessed upper suite. Four slab panels leave a real void for the stair.
  g=upper;
  function plate(x0:number,x1:number,z0:number,z1:number) {
    box((x0+x1)/2,3.118,(z0+z1)/2,x1-x0,.264,z1-z0,"#e6d6bf","limestone");
  }
  plate(-6.34,-1.07,-4.18,4.45);
  plate(.23,6.34,-4.18,4.45);
  plate(-1.07,.23,-4.18,-3.07);
  plate(-1.07,.23,.89,4.45);
  box(0,2.989,4.406,12.68,.088,.09,walnut,"oak");
  box(0,2.964,4.25,12.36,.028,.053,cream,"light");
  for(const x of [-6.16,6.16])box(x,2.963,.03,.04,.02,8.22,cream,"light");
  for(const x of [-1.06,.22]) {
    box(x,3.727,-1.09,.028,.954,3.96,"#bcd1db","glass");
    box(x,4.216,-1.09,.048,.043,3.99,bronze,"metal");
  }
  box(-.42,3.727,.885,1.26,.95,.026,"#bcd1db","glass");
  box(-.42,4.216,.885,1.26,.043,.046,bronze,"metal");
  box(.18,4.75,-.07,.12,3,4.94,cream,"limestone");
  box(-3.518,4.75,-3.815,4.844,3,.19,cream,"limestone");
  glazing(-.408,level,-3.908,1.376,2);
  glazing(3.034,level,-3.816,5.508,4);
  screen(-4.93,level,-3.963,1.88,3);
  screen(1.019,level,-3.963,1.392,3);
  box(-3.272,4.776,-3.924,1.412,2.875,.096,oak,"oak");
  box(-3.272,4.776,-3.994,.063,1.527,.051,cream,"light");
  box(-5.842,4.75,-2.4,.19,3,2.75,cream,"limestone");
  glazing(-5.842,level,.722,3.48,3,true);
  glazing(5.788,level,-.03,7.55,5,true);
  glazing(-2.837,level,2.454,5.99,5);
  glazing(3.87,level,3.727,3.86,3);
  box(1.045,4.75,3.688,1.814,3,.17,walnut,"oak");
  box(.191,4.75,3.081,.162,3,1.26,cream,"limestone");
  screen(1.07,level,3.868,1.8,3);
  screen(5.17,level,3.868,1.22,3);
  screen(-5.1,level,2.597,1.27,3);
  box(-5.985,4.75,3.316,.238,3.09,1.97,cream,"limestone");
  // Recessed east window, cut into the thickness of the return. The glazing
  // is set behind a planted ledge and a sliding oak sun screen.
  for(const y of [3.523,6.061])box(5.984,y,.073,.376,y<4?.546:.378,8.18,cream,"limestone");
  box(5.984,4.834,-3.126,.376,2.076,1.782,cream,"limestone");
  box(5.984,4.834,3.757,.376,2.076,.812,cream,"limestone");
  for(const y of [3.837,5.829])box(5.978,y,.558,.383,.082,5.59,"#805839","oak");
  for(const z of [-2.195,3.311])box(5.978,4.834,z,.383,2.03,.08,"#805839","oak");
  for(let i=0;i<10;i++) {
    box(6.15,4.835,1.778+i*.156,.168,2.035,.052,i%3===0?walnut:oak,"oak",0,.24);
  }
  box(6.165,3.674,-.203,.454,.336,3.929,"#b4a18a","limestone");
  box(6.154,3.853,-.203,.352,.032,3.812,"#544430");
  for(let i=0;i<52;i++) {
    const h=.135+.205*Math.cos(i*.39)**2;
    add(new THREE.IcosahedronGeometry(1,0).scale(.166,h,.158).rotateX(.207*Math.sin(i))
      .translate(6.17+.061*Math.sin(i*1.3),3.869,-2.057+.072*i),["#4f653b","#819451","#5b743f"][i%3]);
  }
  // Warm vertical accent lights, set into the stone and shaded wood returns.
  for(const [x,z] of [[6.173,-3.148],[-5.938,-1.433],[-6.106,3.382]]) {
    const sign=Math.sign(x);
    box(x+.046*sign,4.781,z,.092,1.218,.175,bronze,"metal");
    box(x+.096*sign,4.781,z,.025,1.018,.08,cream,"light");
  }
  for(let i=0;i<11;i++)box(-5.989,4.749,-3.648+i*.16,.129,2.952,.082,i%2?walnut:oak,"oak");
  // The terrace reads as a continuous planted edge beneath the glass balustrade.
  box(-2.883,3.788,4.23,5.978,1.075,.03,"#96b2be","glass");
  box(-2.883,4.334,4.23,5.978,.046,.052,bronze,"metal");
  for (let i=0;i<=5;i++) box(-5.842+i*1.18,3.781,4.23,.028,1.106,.052,bronze,"metal");
  box(-4.46,3.5,3.855,2.6,.5,.673,"#b4a18a","limestone");
  for(let i=0;i<47;i++) {
    const x=-5.65+i*.052, h=.27+.215*Math.cos(i*.456)**2;
    add(new THREE.IcosahedronGeometry(1,0).scale(.18,h,.26)
      .rotateZ(.125*Math.sin(i)).translate(x,3.78,3.93+.18*Math.sin(i*1.8)),["#536341","#84925b","#646c39"][i%3]);
  }
  plant(-.46,level,3.12,.817,1.53);
  // Suite, library and reading corner visible through the upper bays and roof toggle.
  box(-3.593,3.263,-1.05,3.64,.024,3.72,"#b89873","textile");
  box(-3.67,4.021,-3.433,3.77,1.542,.175,walnut,"oak");
  box(-3.67,3.518,-2.103,2.393,.427,2.5,walnut,"oak",.036);
  box(-3.67,3.804,-2.103,2.292,.282,2.49,cream,"textile",.103);
  box(-3.67,3.956,-1.478,2.38,.148,1.252,"#a89c7c","textile",.071);
  for(const x of [-3.075,-4.265])box(x,4.014,-2.937,.96,.175,.59,linen,"textile",.082);
  for(const x of [-5.31,-2.03]) {
    box(x,3.608,-3.013,.674,.602,.64,oak,"oak");
    lamp(x,6.25,-2.96,.155,1.596);
  }
  for (const x of [1.21,2.343,3.476]) {
    box(x,3.547,1.73,1.123,.558,1.16,"#cbc0a8","textile",.135);
    box(x,3.968,2.164,1.123,.71,.316,linen,"textile",.121);
  }
  drum(2.38,3.506,.286,.64,.51,walnut,"oak",.43);
  box(.455,4.505,-.187,.457,2.49,3.88,walnut,"oak");
  for(let i=0;i<6;i++) {
    box(.696,3.312+i*.47,-.187,.506,.05,3.88,oak,"oak");
    if(i===5) break;
    for(let j=0;j<20;j++) box(.795,3.48+i*.47,-1.985+j*.131,.25,.282+.08*Math.sin(j*2+i),.115,
      [cream,olive,clay,bronze][(i+j)%4]);
  }
  plant(4.82,level,2.71,.915,1.71);
  lamp(2.36,6.25,.23,.4,1.053);
  // Floating roof with a low parapet, bronze coping, lap seams and glazed stair lantern.
  g=roof;
  for(const [x,z,w,d] of [[-3.79,.045,5.4,8.67],[3.345,.045,6.19,8.67],[-.42,-3.597,1.34,1.386],[-.42,2.331,1.34,4.098]]) {
    box(x,6.358,z,w,.256,d,"#eee1cd","limestone");
    box(x,6.5,z,w,.029,d,"#887e70","metal");
  }
  for(const z of [-4.196,4.29]) {
    box(-.024,6.548,z,12.942,.203,.189,cream,"limestone");
    box(-.024,6.651,z,12.95,.035,.211,"#bfae99","metal");
  }
  for(const x of [-6.391,6.343]) {
    box(x,6.547,.044,.198,.204,8.324,cream,"limestone");
    box(x,6.652,.044,.213,.033,8.324,"#bfae99","metal");
  }
  for(let i=0;i<24;i++) {
    const x=-6.132+i*.531;
    if(x< -1.13 || x>.26)box(x,6.525,.026,.024,.032,8.21,"#918472","metal");
  }
  for(const x of [-1.092,.25])box(x,6.57,-1.31,.086,.21,3.25,bronze,"metal");
  for(let i=0;i<=4;i++)box(-.42,6.586,-2.903+i*.8,1.35,.184,.054,bronze,"metal");
  box(-.42,6.65,-1.302,1.264,.034,3.173,"#84a4b1","glass");
  box(-.02,6.217,4.209,12.5,.027,.038,cream,"light");

  const geometry: Geo[]=[];
  const materials = new Set(Object.values(styles));
  for(const [group,sets] of batches) for(const [kind,parts] of sets) {
    const combined = mergeGeometries(parts,false);
    for (const part of parts) part.dispose();
    if (!combined) throw new Error("주택의 건축 레이어를 합칠 수 없습니다.");
    geometry.push(combined);
    // The walk fades the upper rooms and roof without affecting the lower finishes.
    const material = group===upper || group===roof
      ? patchWatercolorMaterial(styles[kind].clone(),{walk:true}) : styles[kind];
    materials.add(material);
    const mesh = new THREE.Mesh(combined,material);
    mesh.name=kind;
    mesh.castShadow=kind!=="glass" && kind!=="light";
    mesh.receiveShadow=kind!=="light";
    group.add(mesh);
  }
  batches.clear();
  return { plan, layers, dispose() {
    for(const combined of geometry) combined.dispose();
    for(const material of materials) material.dispose();
    const floorPlan = plan.children[0] as THREE.Mesh<THREE.PlaneGeometry,THREE.MeshBasicMaterial>;
    floorPlan.geometry.dispose();
    floorPlan.material.dispose();
    drawingMap.dispose();
    occlusion.geometry.dispose();
    occlusion.material.dispose();
    contact.dispose();
    stone.dispose();
    // surfaceMaps is shared by the editor, the walkthrough and other mounted models.
  }};
}
