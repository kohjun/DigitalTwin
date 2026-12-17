import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { LayoutObject } from "../../lib/api.ts";
import type { Surface } from "./interiorSurface.ts";
import type { Theme } from "./roomDesign.ts";

export function mergeParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const normalized = parts.map((p) => {
    const nonIdx = p.index ? p.toNonIndexed() : p;
    // 모든 프리미티브 속성을 position + normal로 통일해 병합 실패를 원천 차단합니다.
    for (const name of Object.keys(nonIdx.attributes)) {
      if (name !== "position" && name !== "normal") nonIdx.deleteAttribute(name);
    }
    if (!nonIdx.attributes.normal) nonIdx.computeVertexNormals();
    return nonIdx;
  });
  for (const p of parts) if (!normalized.includes(p)) p.dispose();
  const merged = normalized.length === 1 ? normalized[0] : mergeGeometries(normalized, false);
  for (const p of normalized) if (p !== merged) p.dispose();
  if (!merged) throw new Error("소품 지오메트리 병합 실패");
  return merged;
}

// Local metres, base at y=0, front facing +Z. Keep two material batches even
// when a seat, backrest and legs each have a different profile.
type Parts = { body: THREE.BufferGeometry[]; accent: THREE.BufferGeometry[] };

type Look = {body:string; accent:string; roughness:number; metalness:number; surface:Surface};
const finishes:Record<Theme,Record<"seating"|"table"|"counter",Look>> = {
  natural:{
    seating:{body:"#a7ad88",accent:"#bc8955",roughness:.86,metalness:.01,surface:"linen"},
    table:{body:"#e1b77f",accent:"#a97548",roughness:.58,metalness:.02,surface:"oak"},
    counter:{body:"#b68150",accent:"#e1bb87",roughness:.62,metalness:.02,surface:"oak"},
  },
  modern:{
    seating:{body:"#c0bcb2",accent:"#262827",roughness:.78,metalness:.04,surface:"linen"},
    table:{body:"#eee8db",accent:"#292a29",roughness:.38,metalness:.07,surface:"stone"},
    counter:{body:"#d6d1c7",accent:"#343635",roughness:.42,metalness:.06,surface:"concrete"},
  },
  lounge:{
    seating:{body:"#833844",accent:"#c69a58",roughness:.79,metalness:.02,surface:"linen"},
    table:{body:"#613622",accent:"#c1914e",roughness:.41,metalness:.06,surface:"oak"},
    counter:{body:"#593421",accent:"#c89955",roughness:.44,metalness:.05,surface:"oak"},
  },
  gallery:{
    seating:{body:"#c06442",accent:"#efe2c8",roughness:.8,metalness:.02,surface:"linen"},
    table:{body:"#fbf2df",accent:"#bd613e",roughness:.57,metalness:.02,surface:"stone"},
    counter:{body:"#f4e7cf",accent:"#bb603e",roughness:.72,metalness:.01,surface:"plaster"},
  },
};

type Custom = LayoutObject["furniture_design"];
type Reflectance = Pick<Look,"roughness"|"metalness">;
const materials:Record<NonNullable<NonNullable<Custom>["material"]>,Reflectance>={
  oak:{roughness:.59,metalness:.02},
  linen:{roughness:.92,metalness:0},
  stone:{roughness:.37,metalness:.04},
  concrete:{roughness:.82,metalness:.01},
  metal:{roughness:.32,metalness:.72},
  leather:{roughness:.48,metalness:.015},
};

function standardLook(preset:string,theme:Theme):Look | undefined {
  switch(preset){
    case "bar_counter_oak":return finishes[theme].counter;
    case "chair_wood":case "banquet_chair":case "bar_stool":
    case "armchair":case "sofa_3seat":return finishes[theme].seating;
    case "table":case "table_party":case "table_round":case "banquet_round":
    case "table_high_round":return finishes[theme].table;
  }
}

// A partial override travels with the object. If it is moved out of a
// styled room, keep a procedural shape on which to display its finish.
export function furnitureLook(preset:string,theme?:Theme,custom?:Custom) {
  const shape=custom?.style ?? theme ?? (custom?.color || custom?.material ? "natural" : undefined);
  if(!shape)return;
  const base=standardLook(preset,shape);
  if(!base)return;
  const material=custom?.material;
  return {
    theme:shape,
    body:custom?.color ?? base.body,
    accent:base.accent,
    surface:material ?? base.surface,
    // Keep legs, armatures and hardware on their original metal/wood finish.
    frame:base,
    roughness:material ? materials[material].roughness : base.roughness,
    metalness:material ? materials[material].metalness : base.metalness,
  };
}

// A thin tabletop has a wider plan radius than its vertical eased edge.
function panel(w:number, h:number, d:number, radius:number, bevel:number, segments=1) {
  const corner=Math.min(radius, w*.45, d*.45);
  const expanded=h*corner/Math.min(corner, bevel, h*.45);
  const g=new RoundedBoxGeometry(w, expanded, d, segments, corner).scale(1,h/expanded,1);
  g.clearGroups(); // A panel always belongs to one finish, including a single-piece tabletop.
  return g;
}

// Shear the centre line, keeping both ends parallel to the floor. A rotated
// cylinder would cut through the floor and leave one side of the foot in the air.
function lean(g:THREE.BufferGeometry, height:number, dx:number, dz:number) {
  const m=new THREE.Matrix4();
  m.elements[4]=dx/height;
  m.elements[6]=dz/height;
  return g.applyMatrix4(m);
}

function post(x:number, y:number, z:number, dx:number, h:number, dz:number, base:number, top:number) {
  return lean(new THREE.CylinderGeometry(top,base,h,8),h,dx,dz)
    .translate(x+dx/2,y+h/2,z+dz/2);
}

function chair(w:number,d:number,h:number):Parts {
  const radius=Math.min(w,d)*.035;
  const frame=panel(w,h*.057,d*.9,d*.15,h*.011).translate(0,h*.519,d*.05);
  const seat=panel(w*.91,h*.032,d*.8,d*.14,h*.013).translate(0,h*.554,d*.05);
  // The crest wraps around the sitter. The top rises towards the middle.
  const crest=new THREE.BoxGeometry(w*.92,h*.114,d*.078,10);
  const p=crest.attributes.position;
  for(let i=0;i<p.count;i++){
    const t=p.getX(i)/(w*.46);
    p.setXYZ(i,p.getX(i),p.getY(i)+h*(.943-.029*t*t),p.getZ(i)+d*(-.461+.156*t*t));
  }
  crest.computeVertexNormals();
  const accent:THREE.BufferGeometry[]=[frame];
  for(const side of [-1,1]){
    for(const end of [-1,1]){
      accent.push(post(side*w*.43,0,end*d*.39,-side*w*.088,h*.51,-end*d*.082,radius,radius*1.36));
    }
    accent.push(
      post(side*w*.342,h*.50,-d*.308,side*w*.035,h*.449,-d*.058,radius*1.12,radius*.91),
      new THREE.CylinderGeometry(radius*.75,radius*.75,d*.72,8)
        .rotateX(Math.PI/2).translate(side*w*.397,h*.194,0),
    );
  }
  return {body:[seat,crest],accent};
}

// The curved tub shell sweeps forward into short wings on either side.
function tubBack(w:number,d:number,h:number,base:number){
  const shell=new THREE.BoxGeometry(w*.96,h-base,d*.15,14);
  const pos=shell.attributes.position;
  for(let i=0;i<pos.count;i++){
    const t=pos.getX(i)/(w*.48), u=pos.getY(i)/(h-base)+.5;
    pos.setXYZ(i,pos.getX(i),base+u*(h-base)*(1-.396*t*t),pos.getZ(i)+d*(-.425+.32*t*t));
  }
  shell.computeVertexNormals();
  return shell;
}

function diningChair(w:number,d:number,h:number,theme:Theme):Parts {
  const r=Math.min(w,d);
  const lower=h*.475, seatHeight=h*.09;
  const body:THREE.BufferGeometry[]=[panel(w,seatHeight,d*.88,r*(theme==="modern" ? .055 : .21),seatHeight*.34)
    .translate(0,lower+seatHeight/2,d*.06)];
  const accent:THREE.BufferGeometry[]=[];
  for(const side of [-1,1]){
    for(const end of [-1,1]){
      const taper=theme==="modern" ? 0 : theme==="gallery" ? .062 : .093;
      const radius=r*(theme==="modern" ? .022 : theme==="gallery" ? .054 : .033);
      accent.push(post(side*w*.43,0,end*d*.39,-side*w*taper,lower+h*.015,-end*d*taper,
        radius,radius*(theme==="modern"?1:1.27)));
    }
    if(theme==="modern"){
      accent.push(new THREE.CylinderGeometry(r*.022,r*.022,d*.78,8)
        .rotateX(Math.PI/2).translate(w*.43*side,r*.022,0));
    }
  }
  if(theme==="gallery"){
    // A circular upholstered medallion carried by two pale uprights.
    for(const side of [-1,1])accent.push(post(w*.145*side,lower,-d*.342,0,h*.34,-d*.11,r*.024,r*.024));
    body.push(new THREE.CylinderGeometry(.5,.5,1,24).rotateX(Math.PI/2)
      .scale(Math.min(w*.72,h*.35),h*.35,d*.148).translate(0,h*.825,-d*.426));
  }else if(theme==="modern"){
    for(const side of [-1,1])accent.push(post(w*.43*side,lower,-d*.39,0,h*.42,-d*.047,r*.022,r*.022));
    body.push(panel(w*.96,h*.257,d*.135,d*.05,h*.012).translate(0,h*.8715,-d*.4325));
  }else if(theme==="natural"){
    // The crest rail and the tops of the spindles follow the same bow.
    const rail=new THREE.BoxGeometry(w*.96,h*.083,d*.093,10);
    const pos=rail.attributes.position;
    for(let i=0;i<pos.count;i++){
      const t=pos.getX(i)/(w*.48);
      pos.setXYZ(i,pos.getX(i),pos.getY(i)+h*(.9585-.048*t*t),pos.getZ(i)+d*(-.4535+.148*t*t));
    }
    rail.computeVertexNormals();
    accent.push(rail);
    for(let i=-2;i<=2;i++){
      const t=.407*i;
      accent.push(post(w*t*.394,h*.54,d*(-.335+.082*t*t),w*t*.086,
        h*(.4185-.048*t*t),d*(-.1185+.066*t*t),r*.022,r*.025));
    }
  }else{
    body.push(tubBack(w,d,h,h*.525));
    accent.push(panel(w*.94,h*.042,d*.79,r*.13,h*.009).translate(0,lower-h*.012,d*.06));
  }
  return {body,accent};
}

function barStool(w:number,d:number,h:number,theme:Theme):Parts {
  const r=Math.min(w,d);
  const wood=theme==="natural", slim=theme==="modern", gallery=theme==="gallery";
  const t=Math.min(.07,h*.08), leg=h*.78-t/2;
  const body:THREE.BufferGeometry[]=[], accent:THREE.BufferGeometry[]=[];
  if(wood || gallery){
    const cushion=new THREE.CylinderGeometry(.5,.5,t,24).scale(w,1,d).translate(0,h*.78,0);
    cushion.clearGroups();
    body.push(cushion);
    const radius=r*(wood ? .037 : .058), splay=wood ? .068 : .026;
    for(const side of [-1,1]){
      for(const end of [-1,1]){
        accent.push(post(w*.296*side,0,d*.296*end,-w*side*splay,leg,-d*end*splay,radius,radius*1.15));
      }
      const x=.296-.36*splay;
      accent.push(new THREE.BoxGeometry(w*x*2,radius*1.3,radius*1.3).translate(0,leg*.36,d*x*side),
        new THREE.BoxGeometry(radius*1.3,radius*1.3,d*x*2).translate(w*x*side,leg*.36,0));
    }
  }else{
    body.push(panel(w,t,d,r*(slim ? .045 : .22),t*.38).translate(0,h*.78,0));
    const radius=r*(slim ? .063 : .093);
    accent.push(post(0,0,0,0,leg,0,radius,radius),
      new THREE.CylinderGeometry(.349*r,.383*r,h*.03,24).translate(0,h*.015,0),
      new THREE.BoxGeometry(r*.064,r*.036,d*.42).translate(0,leg*.36,d*.21),
      new THREE.BoxGeometry(w*.65,r*.036,d*.083).translate(0,leg*.36,d*.42));
  }
  if(theme==="lounge"){
    body.push(tubBack(w,d,h,h*.78));
  }else{
    for(const side of [-1,1])accent.push(post(w*.23*side,h*.78,-d*.375,0,h*.16,-d*.052,r*.027,r*.027));
    const height=h*(wood ? .065 : slim ? .106 : .139);
    const back=panel(w*(slim ? .87 : .78),height,d*.145,r*(slim ? .022 : .072),height*.34)
      .translate(0,h-height/2,-d*.4275);
    (wood ? accent : body).push(back);
  }
  return {body,accent};
}

function trestle(w:number,d:number,h:number):Parts {
  const t=Math.min(.055,h*.085);
  const frameTop=h-t;
  const legHeight=frameTop-h*.161;
  const r=Math.min(.046,w*.033,d*.064);
  const accent:THREE.BufferGeometry[]=[];
  for(const x of [-w*.30,w*.30]){
    accent.push(
      panel(w*.08,h*.102,d*.75,w*.024,h*.014).translate(x,h*.051,0),
      panel(w*.076,h*.09,d*.77,w*.016,h*.012).translate(x,frameTop-h*.045,0),
    );
    for(const side of [-1,1]){
      accent.push(post(x,h*.089,side*d*.27,0,legHeight,-side*d*.18,r,r*.91));
    }
  }
  // Twin stretchers enter the splayed legs at the same height.
  for(const side of [-1,1]){
    const z=side*d*(.27-.18*h*.25/legHeight);
    accent.push(new THREE.BoxGeometry(w*.6,h*.072,r*1.15).translate(0,h*.339,z));
  }
  return {body:[panel(w,t,d,d*.12,t*.18,2).translate(0,h-t/2,0)],accent};
}

function pedestal(diameter:number,h:number,high:boolean):Parts {
  const r=diameter/2;
  const t=Math.min(.048,h*(high ? .042 : .068));
  const lip=Math.min(t*.19,r*.07);
  const stem=Math.min(.054,r*(high ? .134 : .102));
  const profile=(points:[number,number][],segments:number)=>
    new THREE.LatheGeometry(points.map(([radius,y])=>new THREE.Vector2(radius,y)),segments);
  const cap=(radius:number,y:number,top:boolean,segments:number)=>
    new THREE.CircleGeometry(radius,segments).rotateX(top?-Math.PI/2:Math.PI/2).translate(0,y,0);
  // Separate caps keep the broad top flat under grazing light and avoid
  // zero-area triangles at the axis of revolution.
  const top=profile([
    [r-2*lip,h-t],[r-.5*lip,h-t+lip],[r,h-t+2*lip],
    [r,h-lip],[r-.3*lip,h-.3*lip],[r-lip,h],
  ],36);
  const foot=r*(high ? .76 : .61);
  const column=profile([
    [foot*.96,0],[foot,h*.012],[foot,h*.029],[foot*.91,h*.047],
    [stem*1.85,h*.063],[stem*1.25,h*.105],[stem,h*.157],
    [stem*.88,h*.812],[stem*1.12,h*.854],[r*.36,h-t-h*.013],[r*.36,h-t],
  ],24);
  return {body:[top,cap(r-lip,h,true,36),cap(r-2*lip,h-t,false,36)],accent:[column,cap(foot*.96,0,false,24)]};
}

function styledTable(w:number,d:number,h:number,theme:Theme,round:boolean,high:boolean):Parts {
  const span=Math.min(w,d);
  if(round && theme==="lounge")return pedestal(span,h,high);
  // The top profile, clear knee space and support system change together.
  // Only the stem count depends on the size of the round tabletop.
  const thickness=Math.min(h*.09,theme==="modern" ? .032 : theme==="gallery" ? .062 : .047);
  const leg=h-thickness;
  const radius=span*(theme==="modern" ? .035 : theme==="natural" ? .19 : .135);
  const top=round ? new THREE.CylinderGeometry(span/2,span/2,thickness,40) :
    panel(w,thickness,d,radius,thickness*.21,2);
  top.clearGroups(); // The rim and both faces share one finish.
  const body:THREE.BufferGeometry[]=[top.translate(0,h-thickness/2,0)];
  const accent:THREE.BufferGeometry[]=[];
  const size=Math.min(.84,span);
  if(theme==="natural"){
    const count=round && span<.9 ? 3:4;
    for(let i=0;i<count;i++){
      const angle=2*Math.PI*(i+.5)/count;
      const x=round?span*.35*Math.cos(angle):w*.39*Math.sign(Math.cos(angle));
      const z=round?span*.35*Math.sin(angle):d*.39*Math.sign(Math.sin(angle));
      accent.push(post(x,0,z,-x*.19,leg,-z*.19,size*.032,size*.047));
    }
    if(round)accent.push(new THREE.CylinderGeometry(span*.35,span*.34,leg*.08,24).translate(0,leg*.96,0));
    else accent.push(panel(w*.71,leg*.099,d*.71,size*.068,h*.016).translate(0,leg*.9505,0));
  }else if(theme==="modern"){
    if(round){
      accent.push(post(0,0,0,0,leg,0,size*.058,size*.058),
        new THREE.CylinderGeometry(span*.315,span*.33,h*.035,32).translate(0,h*.0175,0),
        new THREE.CylinderGeometry(span*.234,span*.186,h*.037,24).translate(0,leg-h*.0185,0));
    }else{
      const gauge=size*.044;
      for(const side of [-1,1]){
        const x=w*.32*side;
        for(const end of [-1,1])accent.push(
          new THREE.BoxGeometry(gauge,leg,gauge).translate(x,leg*.5,end*(d*.36-gauge/2)),
          new THREE.BoxGeometry(gauge,gauge,d*.72-gauge*2).translate(x,leg/2+end*(leg-gauge)/2,0));
      }
    }
  }else if(theme==="lounge"){
    // Brass foot plates and a dark walnut column beneath the eased top.
    const t=leg*.071;
    for(const x of w>1.33*d ? [-w*.26,w*.26]:[0]){
      accent.push(new THREE.CylinderGeometry(size*.285,size*.32,t,20).translate(x,t/2,0),
        new THREE.CylinderGeometry(size*.174,size*.126,t,16).translate(x,leg-t/2,0));
      body.push(new THREE.CylinderGeometry(size*.097,size*.116,leg-2*t,16).translate(x,leg/2,0));
    }
    accent.push(panel(w*.978,h*.019,d*.978,radius*.95,h*.004).translate(0,leg-h*.0095,0));
  }else{
    // Two sculpted clay drums for a long gallery table, one for a compact plinth.
    const pair=!round && Math.max(w,d)>1.35*span;
    for(const side of pair?[-1,1]:[0]){
      const x=w>d?side*w*.263:0, z=d>w?side*d*.263:0;
      const r=size*(pair ? .162 : .213);
      accent.push(new THREE.CylinderGeometry(r,r*.9,leg*.93,24).translate(x,leg*.535,z),
        new THREE.CylinderGeometry(r*.78,r*.78,leg*.07,20).translate(x,leg*.035,z));
    }
  }
  return {body,accent};
}

function lounge(w:number,d:number,h:number,single:boolean):Parts {
  const arm=Math.min(w*(single ? .174 : .085),d*.21);
  const inner=w-2*arm;
  const seats=single?1:Math.max(2,Math.min(4,Math.round(inner/.6)));
  const pitch=inner/seats;
  const accent:THREE.BufferGeometry[]=[];
  const body:THREE.BufferGeometry[]=[
    panel(w*.978,h*.21,d*.966,h*.09,h*.035).translate(0,h*.275,0),
    panel(w*.976,h*.595,d*.162,h*.073,h*.054).translate(0,h*.57,-d*.419),
  ];
  if(!single) accent.push(panel(w*.886,h*.174,d*.83,h*.07,h*.018).translate(0,h*.087,0));
  for(const side of [-1,1]){
    if(single){
      const r=Math.min(w,d)*.029;
      for(const end of [-1,1])accent.push(post(
        side*w*.405,0,end*d*.395,-side*w*.039,h*.187,-end*d*.041,r,r*1.37));
    }
    body.push(panel(arm,h*.50,d*.884,arm*.425,arm*.32,2)
      .translate(side*(w-arm)/2,h*.487,d*.039));
  }
  for(let i=0;i<seats;i++){
    const x=(i-(seats-1)*.5)*pitch;
    const width=pitch-Math.min(.012,pitch*.025);
    body.push(
      panel(width,h*.186,d*.696,h*.081,h*.055,2).translate(x,h*.456,d*.152),
      lean(panel(width,h*.504,d*.215,h*.086,h*.08,2),h*.504,0,-d*.092)
        .translate(x,h*.748,-d*.269),
    );
  }
  return {body,accent};
}

function upholstered(w:number,d:number,h:number,single:boolean,theme:Theme):Parts {
  const wood=theme==="natural", slim=theme==="modern", gallery=theme==="gallery";
  const r=Math.min(w,d);
  const arm=Math.min(w*(single ? .16 : .085),r*(slim ? .102 : wood ? .115 : .197));
  const inner=w-2*arm;
  const body:THREE.BufferGeometry[]=[];
  const accent:THREE.BufferGeometry[]=[];
  // A visually lighter frame on visible feet, versus a continuous recessed plinth.
  if(wood || slim){
    const leg=r*(wood ? .033 : .022);
    for(const side of [-1,1])for(const end of [-1,1]){
      accent.push(post(side*(w/2-arm*.67),0,d*.39*end,wood?-side*r*.032:0,h*.23,
        wood?-end*r*.055:0,leg,wood?leg*1.32:leg));
    }
    accent.push(panel(w,h*.087,d*.94,r*.045,h*.01).translate(0,h*.24,0));
  }else{
    accent.push(panel(w*.88,h*.149,d*.79,r*.12,h*.021).translate(0,h*.0745,0));
  }
  const low=wood||slim ? .27 : .143;
  body.push(panel(w*.986,h*(.394-low),d*.92,r*.088,h*.017).translate(0,h*(.394+low)/2,0));
  // Narrow channel tufting wraps the lounge back. The other styles use
  // broader separate cushions or one continuous gallery back.
  const channels=theme==="lounge";
  const count=channels?(single?5:11):single||gallery?1:slim?2:3;
  const backWidth=channels?w:inner;
  const pitch=backWidth/count;
  for(let i=0;i<count;i++){
    const x=(i-(count-1)*.5)*pitch;
    const curve=channels?Math.pow(x/(w/2),4)*.12:0;
    const height=h*(.65-curve);
    const back=panel(pitch*.981,height,d*.244,r*(slim ? .024 : .092),h*(slim ? .028 : .081));
    body.push(lean(back,height,0,-d*.059).translate(x,h*.35+height/2,d*(-.3485+curve)));
  }
  body.push(panel(backWidth*(channels ? .59 : .975),h*.466,d*.091,r*.046,h*.029)
    .translate(0,h*.55,-d*.4545));
  for(const side of [-1,1]){
    const x=side*(w-arm)/2;
    if(wood){
      for(const end of [-1,1])accent.push(post(x,h*.27,d*.348*end,0,h*.404,0,r*.025,r*.022));
      accent.push(panel(arm,h*.067,d*.858,r*.039,h*.013).translate(x,h*.687,0));
    }else if(gallery){
      body.push(new THREE.CylinderGeometry(arm/2,arm/2,d*.707,20)
        .rotateX(Math.PI/2).translate(x,h*.54,d*.117),
        panel(arm*.9,h*.197,d*.69,r*.066,h*.042).translate(x,h*.432,d*.117));
    }else{
      body.push(panel(arm,h*.45,d*.75,r*(slim ? .024 : .091),h*(slim ? .026 : .079))
        .translate(x,h*.478,d*.106));
    }
  }
  const seats=single||gallery?1:slim?2:3;
  for(let i=0;i<seats;i++){
    const width=inner/seats, x=(i-(seats-1)/2)*width;
    body.push(panel(width*.984,h*.176,d*.74,r*(slim ? .025 : .071),h*(slim ? .022 : .063))
      .translate(x,h*.477,d*.13));
  }
  return {body,accent};
}

// Long axis is local Z, matching the measured bar_counter_oak footprint.
function counter(w:number,d:number,h:number):Parts {
  const body=[panel(w*.87,h*.77,d*.94,.04,.01).translate(0,h*.467,0),
    panel(w*.83,h*.105,d*.926,.03,.007).translate(0,h*.0525,0),
    panel(w*.11,h*.085,d*.95,.018,.008).translate(w*.37,h*.9575,0)];
  const accent:THREE.BufferGeometry[]=[panel(w,h*.081,d,.054,.01).translate(0,h*.88,0)];
  const count=Math.min(24,Math.max(3,Math.round(d/.15)));
  const radius=Math.min(.015,w*.02,d/(count*4));
  for(let i=0;i<count;i++){
    const z=d*.88*(i/(count-1)-.5);
    accent.push(post(-w*.438,h*.12,z,0,h*.7,0,radius,radius));
  }
  const rail=new THREE.CylinderGeometry(radius,radius,d*.81,10);
  accent.push(rail.rotateX(Math.PI/2).translate(-w*.476,h*.145,0));
  for(const side of [-1,1])accent.push(new THREE.BoxGeometry(w*.052,h*.018,d*.012)
    .translate(-w*.452,h*.145,d*.362*side));
  return {body,accent};
}

export function isRoundTable(preset:string | null | undefined):preset is "table_round" | "table_high_round" {
  return preset==="table_round" || preset==="table_high_round";
}

function styledCounter(w:number,d:number,h:number,theme:Theme):Parts {
  if(theme==="lounge")return counter(w,d,h);
  const wood=theme==="natural", gallery=theme==="gallery", r=Math.min(w,d);
  const top=h*(wood ? .082 : gallery ? .153 : .049);
  const body=[panel(w,top,d,r*(wood ? .26 : gallery ? .19 : .036),top*.185,2).translate(0,h-top/2,0)];
  const accent:THREE.BufferGeometry[]=[];
  if(gallery){
    // Faceted radial pilasters in front of the solid plinth.
    const n=Math.max(3,Math.min(9,Math.round(d/(w*.49))));
    body.push(panel(w*.63,h-top,d*.907,r*.127,h*.057).translate(w*.072,(h-top)/2,0));
    const radius=Math.min(d*.44/n,w*.175);
    for(let i=0;i<n;i++){
      const z=d*.88*((i+.5)/n-.5);
      accent.push(new THREE.CylinderGeometry(radius,radius,h-top,20)
        .translate(-w*.27,(h-top)/2,z));
    }
  }else{
    accent.push(panel(w*.81,h*.097,d*.86,r*.061,h*.013).translate(0,h*.0485,0));
    const height=h*.903-top;
    if(wood){
      body.push(panel(w*.82,height,d*.904,r*.161,h*.016).translate(0,h*.097+height/2,0));
      const n=Math.min(32,Math.max(5,Math.round(d/.106)));
      for(let i=0;i<n;i++){
        const z=(d-.39*r)*.906*((i+.5)/n-.5);
        accent.push(new THREE.BoxGeometry(w*.038,height*.91,(d-.39*r)*.697/n)
          .translate(-w*.422,h*.097+height/2,z));
      }
    }else{
      body.push(panel(w*.936,height*.94,d*.947,r*.031,h*.009).translate(0,h*.097+height*.47,0));
      accent.push(panel(w*.88,height*.06,d*.9,r*.023,h*.006).translate(0,h*.097+height*.97,0));
      for(const side of [-1,1])accent.push(
        new THREE.BoxGeometry(w*.009,height*.94,d*.004).translate(-w*.469,h*.097+height*.47,d*.27*side));
    }
  }
  return {body,accent};
}

function furnitureParts(preset:string,w:number,d:number,h:number,theme?:Theme):Parts | null {
  if(!(w>0 && d>0 && h>0))return null;
  if(theme){
    switch(preset){
      case "bar_counter_oak":return styledCounter(w,d,h,theme);
      case "bar_stool":return barStool(w,d,h,theme);
      case "chair_wood":case "banquet_chair":return diningChair(w,d,h,theme);
      case "armchair":case "sofa_3seat":return upholstered(w,d,h,preset==="armchair",theme);
      case "table":case "table_party":return styledTable(w,d,h,theme,false,false);
      case "table_round":case "banquet_round":case "table_high_round":
        return styledTable(w,d,h,theme,true,preset==="table_high_round");
    }
  }
  if(isRoundTable(preset))return pedestal(Math.min(w,d),h,preset==="table_high_round");
  switch(preset){
    case "bar_counter_oak":return counter(w,d,h);
    case "chair_wood":return chair(w,d,h);
    case "table":case "table_party":return trestle(w,d,h);
    case "armchair":case "sofa_3seat":return lounge(w,d,h,preset==="armchair");
    default:return null;
  }
}

export function furnitureGeometry(preset:string,w:number,d:number,h:number,theme?:Theme) {
  const parts=furnitureParts(preset,w,d,h,theme);
  return parts && {body:mergeParts(parts.body),accent:mergeParts(parts.accent),glow:null};
}
