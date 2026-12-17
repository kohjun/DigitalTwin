"use client";

import { useEffect, useLayoutEffect, useMemo } from "react";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { patchWatercolorMaterial } from "@/lib/watercolorMaterial";
import type { Furniture } from "./studioLayout";
import { appendWalkFixtures } from "./walkFixtures";

type Profile = [height:number, radius:number][];
type Finish = "body" | "glaze" | "brass" | "glass" | "opal";
const gold=0xb98a53, dark=0x29231d, crystal=0xc3dbda;
// Heights and radii are in metres. The return path describes the inside of
// the glass, so both a tilted view over the lip and a low side view work.
const glassware:Profile=[
  [.0015,0],[.0015,.023],[0,.028],[0,.03],[.002,.0325],[.006,.0336],
  [.012,.034],[.095,.037],[.097,.0369],[.098,.0362],[.098,.0352],
  [.097,.0346],[.095,.0345],[.016,.0315],[.012,.0305],[.01,.028],[.01,0],
];
const decanter:Profile=[
  [.002,0],[.002,.036],[0,.043],[0,.048],[.003,.052],[.01,.055],
  [.018,.055],[.144,.055],[.155,.054],[.165,.05],[.19,.029],[.202,.022],
  [.211,.021],[.237,.021],[.24,.024],[.243,.025],[.253,.025],[.255,.0235],
  [.255,.019],[.253,.018],[.207,.017],[.185,.027],[.157,.049],[.148,.05],
  [.019,.05],[.013,.046],[.012,0],
];
const shoulders:Profile[]=[
  [[.161,.04],[.174,.039],[.184,.035],[.2,.018],[.21,.013]],
  [[.145,.04],[.16,.0385],[.173,.034],[.204,.017],[.225,.013]],
  [[.179,.04],[.184,.039],[.189,.035],[.196,.017],[.2,.013]],
];

// A folded blade with tapered ribs and a paler underside. Both faces live
// in the opaque batch, without alpha cards or a separate double-sided pass.
function blade(color:number,curl:number,skew:number){
  const geometry=new THREE.BufferGeometry();
  const positions:number[]=[],uv:number[]=[],rgb:number[]=[],index:number[]=[];
  const pigment=new THREE.Color(color);
  const widths=[.0005,.009,.013,.012,.007,.0003];
  for(const side of [1,-1]){
    const start=positions.length/3;
    widths.forEach((width,i)=>{
      const t=i/(widths.length-1);
      for(const u of [-1,0,1]){
        positions.push(width*u+skew*t*t,t*.065,curl*t*t+width*(1-Math.abs(u))*.31+side*.00018);
        uv.push((u+1)/2,t);
        const shade=(.67+.43*t)*(u===0?1.2:.88)*(side===1?1:1.16);
        rgb.push(pigment.r*shade,pigment.g*shade,pigment.b*shade);
      }
      if(i===0)return;
      for(let j=0;j<2;j++){
        const a=start+(i-1)*3+j,b=a+1,c=a+3,d=c+1;
        if(side===1)index.push(a,b,c,c,b,d);
        else index.push(a,c,b,c,d,b);
      }
    });
  }
  geometry.setAttribute("position",new THREE.BufferAttribute(new Float32Array(positions),3));
  geometry.setAttribute("uv",new THREE.BufferAttribute(new Float32Array(uv),2));
  geometry.setAttribute("color",new THREE.BufferAttribute(new Float32Array(rgb),3));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

// The shelf boards, counter and table tops are already in the room GLBs.
// Mirror the extra profiles in render_joinus.py in metres, Y up, venue Y = -Z.
export const vaseX=[-.43,.22,-.31,.12];
function details(items:Furniture[]) {
  const batches:Record<Finish,THREE.BufferGeometry[]>={body:[],glaze:[],brass:[],glass:[],opal:[]};
  let seed=125;
  const rand=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
  const pick=(choices:number[])=>choices[Math.floor(rand()*choices.length)];
  function lathe(finish:Finish,color:number,profile:Profile,x:number,y:number,z:number,sides=12,arc=Math.PI*2){
    const geometry=new THREE.LatheGeometry(profile.map(([h,r])=>new THREE.Vector2(r,h)),sides,
      arc===Math.PI*2?0:1.5*Math.PI-arc/2,arc);
    const pigment=new THREE.Color(color);
    const count=geometry.attributes.position.count;
    const rgb=new Float32Array(count*3);
    for(let i=0;i<count;i++)pigment.toArray(rgb,i*3);
    geometry.setAttribute("color",new THREE.BufferAttribute(rgb,3));
    batches[finish].push(geometry);
    const matrix=new THREE.Matrix4().makeTranslation(x,z,-y);
    return (parent?:THREE.Matrix4,local?:THREE.Matrix4)=>{
      if(local)matrix.multiply(local);
      if(parent)matrix.premultiply(parent);
      geometry.applyMatrix4(matrix);
      return matrix;
    };
  }

  appendWalkFixtures(lathe);
  // Keep the layout RNG independent of styling. The shelf positions and
  // footprints come from the same two rows as the panoramic render.
  const rows=[[5,7,6,6,4,5,7,7],[7,7,5,4,5,6,8,7]];
  rows.forEach((row,level)=>row.forEach((count,bay)=>{
    for(let i=0;i<count;i++){
      const x=17.138+rand()*.037,y=7.32+bay*.965+i*.106+(rand()-.5)*.014;
      const w=pick([.84,.92,1,1.08]),h=pick([.8,.87,1,1.05]);
      const tint=pick([0x203630,0x514027,0x48291c,0x1b2025,0x69735a]);
      const paper=pick([0xd3c3a4,0x43382f,0xf0e8d9,0x8d4d34]);
      const height=pick([.056,.078,.094]),cap=rand()<.5?gold:dark;
      const foil=paper===0xd3c3a4 || paper===0xf0e8d9?dark:gold;
      const shape=(bay*3+level*7+i*5)%shoulders.length;
      const angle=Math.sin(i*3.71+bay*5.37+level)*.56;
      const bottle=lathe("glaze",tint,[
        [0,.032],[.002,.037],[.006,.0395],[.011,.04],...shoulders[shape],
        [.26,.013],[.264,.014],[.268,.014],
      ],x,y,1.485+level*.35,16)(undefined,
        new THREE.Matrix4().makeRotationY(angle).scale(new THREE.Vector3(w,h,w)));
      // Foil lines use the same number of radial segments as the paper below.
      const arc=shape===2?Math.PI:Math.PI*1.5;
      const paperBase=lathe("body",paper,[[0,.0406],[height,.0406]],0,0,.047,16,arc)(bottle);
      // Reserve UVs above 2 for printed paper in the shared opaque batch.
      const label=batches.body[batches.body.length-1].getAttribute("uv");
      for(let j=0;j<label.count;j++)label.setX(j,2+shape*2+label.getX(j));
      for(const mark of [.005,height-.007]){
        lathe("brass",foil,[[0,.041],[.0018,.041]],0,0,mark,16,arc)(paperBase);
      }
      if(shape!==1)lathe("brass",foil,[[0,.006],[.001,.007],[.0018,.006],[.0018,0]],
        -.0404,0,height*.68,12)(paperBase,new THREE.Matrix4().makeRotationZ(Math.PI/2));
      lathe("brass",cap,[[0,.014],[.002,.015],[.006,.015],[.007,.014],[.022,.014],
        [.025,.013],[.026,0]],0,0,.268,12)(bottle);
      lathe("brass",gold,[[0,.0146],[.004,.0146]],0,0,.248)(bottle);
    }
  }));
  for(let i=0;i<9;i++)lathe("brass",gold,[[0,.011],[1.22,.011]],17.094,7.21+.965*i,.9,8)();
  [8.47,11.12,13.12].forEach((y,i)=>{
    lathe("body",dark,[[0,.174],[.012,.18],[.022,.18],[.022,.175],[.019,.172],[.019,0]],15.42,y,1.05,36)();
    lathe("brass",gold,[[0,.181],[.002,.181],[.003,.18],[.003,.175]],15.42,y,1.071,36)();
    const vessel=lathe("glass",crystal,decanter,15.44,y,1.069,32)();
    lathe("brass",dark,[[0,.018],[.007,.018],[.008,.025],[.018,.025],
      [.02,.022],[.02,0]],0,0,.247,24)(vessel);
    lathe("brass",gold,[[0,.0254],[.002,.0254]],0,0,.257,24)(vessel);
    for(const [dx,dy] of [[-.091,-.064],[-.091,.055],[.043,.104],[.043,-.104]].slice(0,4-i))
      lathe("glass",crystal,glassware,15.42+dx,y+dy,1.069,24)();
  });

  // Use each original table as its own parent, including its seed, so deleting
  // one table cannot move decorations on any of the others.
  for(const item of items){
    const match=/^prop_table_([1-4])$/.exec(item.id);
    if(!match || item.catalogId)continue;
    const index=Number(match[1])-1;
    seed=915+index;
    const table=new THREE.Matrix4().makeRotationY(THREE.MathUtils.degToRad(item.angle))
      .setPosition(item.x,.76,-item.y);
    for(const side of [-1,1])for(const dx of [-.73,.75]){
      const x=dx+(rand()-.5)*.036,y=side*(.25+rand()*.06);
      lathe("body",0x644231,[[0,.051],[.002,.053],[.0035,.052],[.004,.05],[.004,0]],x,y,0,24)(table);
      lathe("glass",crystal,glassware,x,y,.004,28)(table);
    }
    const x=vaseX[index];
    const vase=lathe("body",0xbaac95,[[0,.045],[.003,.05],[.009,.056],[.025,.059],
      [.051,.061],[.068,.061],[.083,.058],[.096,.051],[.122,.031],[.133,.023],
      [.138,.022],[.148,.022],[.151,.023],[.152,.022],[.152,.019],[.15,.018],
      [.134,.018],[.119,.027],[.104,.039],[.095,0]],x,0,0,28)(table);
    for(let j=0;j<8;j++){
      const rotation=new THREE.Matrix4().makeRotationY(j*2.4+rand()*.23)
        .multiply(new THREE.Matrix4().makeRotationX(.15+rand()*.52))
        .scale(new THREE.Vector3(1,.65+rand()*.48,1));
      const branch=lathe("body",0x53603b,[[0,.0018],[.12,.0013],[.24,.0007]],0,0,.132,6)(vase,rotation);
      for(let n=0;n<8;n++){
        const size=.7+rand()*.41-.16*(n/7);
        const spread=new THREE.Matrix4().makeTranslation(0,.052+n*.025,0)
          .multiply(new THREE.Matrix4().makeRotationY(n*2.4+rand()*.4))
          .multiply(new THREE.Matrix4().makeRotationX(.64+rand()*.68))
          .multiply(new THREE.Matrix4().makeRotationY((rand()-.5)*1.23))
          .scale(new THREE.Vector3(size,size,size));
        const leaf=blade(pick([0x546343,0x455a40,0x6d7956,0x748055]),.004+rand()*.019,(rand()-.5)*.017);
        leaf.applyMatrix4(spread.premultiply(branch));
        batches.body.push(leaf);
      }
    }
    // Rolled brass base, spun shade with an inner return and opal diffuser.
    const lamp=lathe("brass",gold,[[0,.051],[.002,.054],[.006,.054],[.009,.052],
      [.013,.046],[.015,.024],[.017,.015],[.019,.011],[.023,.009],[.029,.007],
      [.17,.006],[.175,.009],[.179,.013],[.183,.024]],x+.239,.125,0,32)(table);
    lathe("brass",dark,[[0,.0094],[.004,.0094]],0,0,.023,20)(lamp);
    lathe("opal",0xffe2aa,[[0,.012],[0,.045],[.003,.061],[.007,.065],
      [.014,.065],[.024,.059],[.028,.056]],0,0,.179,32)(lamp);
    lathe("brass",gold,[[.009,.063],[.001,.065],[0,.067],[.001,.069],
      [.004,.069],[.007,.067],[.067,.038],[.074,.034],[.077,.031],[.078,.027],
      [.078,.009],[.08,.007],[.081,0]],0,0,.19,32)(lamp);
  }

  const properties:Record<Finish,THREE.MeshStandardMaterialParameters>={
    body:{roughness:.59},
    glaze:{roughness:.17,metalness:.18},
    brass:{roughness:.29,metalness:.8},
    glass:{transparent:true,opacity:.24,depthWrite:false,roughness:.09,metalness:0},
    opal:{emissive:0xffc47a,emissiveIntensity:3.8},
  };
  return (Object.keys(batches) as Finish[]).flatMap(finish=>{
    const parts=batches[finish];
    if(!parts.length)return [];
    const geometry=mergeGeometries(parts);
    for(const part of parts)part.dispose();
    const material=patchWatercolorMaterial(new THREE.MeshStandardMaterial({
      name:"walk_"+finish,vertexColors:true,...properties[finish],
    }),{walk:true});
    if(finish==="glass")material.defines={...material.defines,WALK_GLASS:1};
    if(finish==="glaze")material.defines={...material.defines,WALK_BOTTLE:1};
    if(finish==="body")material.defines={...material.defines,WALK_PAPER:1};
    return [{finish,geometry,material}];
  });
}

export default function WalkDetails({items,light,accent}:{items:Furniture[];light:THREE.Color;accent:number}){
  const meshes=useMemo(()=>details(items),[items]);
  useLayoutEffect(()=>{
    const diffuser=meshes.find(m=>m.finish==="opal")?.material;
    if(diffuser)diffuser.emissive.setHex(0xffc47a).multiply(light).multiplyScalar(accent);
  },[meshes,accent,light]);
  useEffect(()=>()=>{for(const {geometry,material} of meshes){geometry.dispose();material.dispose();}},[meshes]);
  const warm=new THREE.Color("#ffdaaa").multiply(light);
  return <>
    {items.map(item=>{
      const match=/^prop_table_([1-4])$/.exec(item.id);
      if(!match||item.catalogId)return null;
      const point=new THREE.Vector3(vaseX[Number(match[1])-1]+.239,.93,-.125)
        .applyAxisAngle(new THREE.Vector3(0,1,0),THREE.MathUtils.degToRad(item.angle));
      return <pointLight key={item.id} position={[item.x+point.x,point.y,-item.y+point.z]}
        color={warm} intensity={.16*accent} distance={.63}/>;
    })}
    <pointLight position={[5.655,2.25,-6.152]} color={new THREE.Color("#ffad57").multiply(light)}
      intensity={3.6*accent} distance={3.6}/>
    {[8.53,11.13,13.73].map(y=><pointLight key={y} position={[16.32,2.24,-y]}
      intensity={5*accent} color={warm} distance={2.85}/>)}
    {meshes.map(({finish,geometry,material})=>
    <mesh key={finish} geometry={geometry} material={material} dispose={null}/>)}</>;
}
