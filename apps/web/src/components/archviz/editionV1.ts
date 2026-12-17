import * as THREE from "three";
import {GLTFLoader} from "three/examples/jsm/loaders/GLTFLoader.js";
import {issuedPaint,patchWatercolorV1} from "@/lib/watercolorMaterial";
import {levelLighting} from "../three/roomLightPlan";
import {fixtureLights,tourWallDecor} from "../three/decorLighting";
import {itemDesigns} from "../three/roomDesign";
import {projectPath,thickness} from "./project-path";
import type {Connection} from "./connected-types";
import type {WalkPoint} from "./walk-map";
import type {Site} from "./direction";

type Paper={lines:boolean;color:string;vertices:number[]};
export function recipeV1(building:Connection,plan:THREE.Group){
  const paper:Paper[]=[];
  for(const node of plan.children){
    if(!(node instanceof THREE.Mesh || node instanceof THREE.LineSegments))continue;
    const g=node.geometry;
    const p=g.attributes.position;
    const vertices:number[]=[];
    for(let i=0;i<(g.index?.count??p.count);i++){
      const j=g.index?.getX(i)??i;
      vertices.push(p.getX(j),p.getY(j),p.getZ(j));
    }
    paper.push({lines:node instanceof THREE.LineSegments,color:"#"+node.material.color.getHexString(),vertices});
  }
  const base=building.levels[0];
  const site:Site=projectPath(base.floor,base.doc);
  const levels=building.levels.map(({floor,doc,offset,elevation})=>({
    offset,elevation,light:levelLighting({floor,doc,offset,elevation}),
    bulbs:fixtureLights(tourWallDecor(floor,doc,floor.wall_thickness_m??thickness),undefined,undefined,itemDesigns(floor,doc))
      .map(({position,color,intensity,distance})=>({position,color,intensity,distance})),
  }));
  return {version:1,engine:"three-"+THREE.REVISION,floors:levels.length,levels,site,paper};
}
type Recipe=ReturnType<typeof recipeV1>;

// Keep the shader in trusted application code. Only data is serialized.
export function saveSurface(m:THREE.Material){
  const paint=issuedPaint.get(m);
  m.userData={dlSurface:{paint,side:m.side,depthWrite:m.depthWrite,depthTest:m.depthTest,
    toneMapped:m.toneMapped,polygonOffset:m.polygonOffset,factor:m.polygonOffsetFactor,units:m.polygonOffsetUnits,
    normal:m instanceof THREE.MeshStandardMaterial?m.normalScale.toArray():undefined}};
}
function restoreSurface(m:THREE.Material){
  const saved=m.userData.dlSurface;
  if(!saved)return;
  if(m instanceof THREE.MeshStandardMaterial){
    const {roughness,metalness}=m;
    patchWatercolorV1(m,saved.paint??{});
    m.roughness=roughness;m.metalness=metalness;
    if(saved.normal)m.normalScale.fromArray(saved.normal);
  }
  m.side=saved.side;m.depthWrite=saved.depthWrite;m.depthTest=saved.depthTest;
  m.toneMapped=saved.toneMapped;m.polygonOffset=saved.polygonOffset;
  m.polygonOffsetFactor=saved.factor;m.polygonOffsetUnits=saved.units;
}

function restorePaper(items:Paper[]){
  const plan=new THREE.Group();
  for(const {lines,color,vertices} of items){
    const g=new THREE.BufferGeometry();
    g.setAttribute("position",new THREE.Float32BufferAttribute(vertices,3));
    plan.add(lines?new THREE.LineSegments(g,new THREE.LineBasicMaterial({color,toneMapped:false})):
      new THREE.Mesh(g,new THREE.MeshBasicMaterial({color,toneMapped:false,side:THREE.DoubleSide})));
  }
  return plan;
}
function release(...groups:THREE.Object3D[]){
  const textures=new Set<THREE.Texture>(),materials=new Set<THREE.Material>();
  for(const group of groups)group.traverse(n=>{
    if(!(n instanceof THREE.Mesh || n instanceof THREE.Line))return;
    if(n instanceof THREE.InstancedMesh)n.dispose();
    n.geometry.dispose();
    for(const m of Array.isArray(n.material)?n.material:[n.material])materials.add(m);
  });
  for(const m of materials){
    for(const v of Object.values(m))if(v instanceof THREE.Texture)textures.add(v);
    m.dispose();
  }
  for(const texture of textures){
    texture.dispose();
    if(typeof ImageBitmap!=="undefined" && texture.image instanceof ImageBitmap)texture.image.close();
  }
}

export type FrozenModel=Awaited<ReturnType<typeof restoreEditionV1>>;
export async function restoreEditionV1(data:ArrayBuffer,count:number){
  // Unexpected URLs cannot escape the file, even if the archive source changes.
  const manager=new THREE.LoadingManager();
  manager.setURLModifier(url=>{
    if(!url.startsWith("blob:"))throw Error("외부 텍스처를 참조하는 발행본이에요.");
    return url;
  });
  let missing=false;
  manager.onError=()=>{missing=true;};
  const {scene}=await new GLTFLoader(manager).parseAsync(data,"");
  const recipe=scene.userData.dreyfuss as Recipe;
  try{
    if(missing || recipe?.version!==1 || recipe.engine!=="three-187" || recipe.floors!==count ||
        recipe.levels.length!==count)throw Error("3D 원본 또는 텍스처를 읽지 못했어요.");
    const base=scene.children.find(n=>n.userData.dlFloor===0);
    const layers:THREE.Group[]=[];
    const lifts:{node:THREE.Object3D;base:number;rise:number}[]=[];
    const surfaces=new Set<THREE.Material>();
    scene.traverse(n=>{
      const d=n.userData;
      if(d.dlLift)lifts.push({node:n,base:d.dlLift[0],rise:d.dlLift[1]});
      if(!(n instanceof THREE.Mesh || n instanceof THREE.Line))return;
      n.castShadow=!!d.dlCast;n.receiveShadow=!!d.dlReceive;
      n.renderOrder=d.dlOrder??0;
      for(const m of Array.isArray(n.material)?n.material:[n.material]){
        if(!surfaces.has(m)){restoreSurface(m);surfaces.add(m);}
      }
    });
    // Film uses the stored ground-floor layers. Walking uses the complete
    // building with its cutouts and connectors. No model factory is called.
    const ceiling:THREE.Object3D[]=[];
    for(let i=0;i<3;i++){
      const src=base?.getObjectByProperty("name","DL_LAYER_0_"+i);
      if(!src)throw Error("발행본의 건물 레이어를 찾을 수 없어요.");
      const layer=new THREE.Group();
      layer.add(src.clone());
      layer.traverse(n=>{if(n.userData.dlCeiling)ceiling.push(n);});
      layers.push(layer);
    }
    const plan=restorePaper(recipe.paper);
    return {recipe,film:{site:recipe.site,plan,layers,dispose:()=>{}},ceiling,
      walk:{group:scene,update(p:WalkPoint){
        for(const {node,base,rise} of lifts)node.position.y=Math.max(0,Math.min(rise,p.height-base));
      },dispose:()=>{}},
      dispose:()=>release(scene,plan,...layers)};
  }catch(e){release(scene);throw e;}
}
