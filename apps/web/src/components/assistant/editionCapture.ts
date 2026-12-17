import * as THREE from "three";
import {GLTFExporter} from "three/examples/jsm/exporters/GLTFExporter.js";
import {issuedPaint,patchWatercolorV1} from "@/lib/watercolorMaterial";
import {headingToYaw} from "../walkthrough/types";
import type {Connection} from "../archviz/connected-types";
import {buildConnectedScene} from "../archviz/connected-scene";
import {projectWalk} from "../archviz/project-walk";
import {projectPath} from "../archviz/project-path";
import {recipeV1,saveSurface} from "../archviz/editionV1";
import {skyV1} from "../archviz/skyV1";
import {embedViews} from "./archiveFile";
import type {IssuedFurniture} from "./issuedFurniture";

type Recipe=ReturnType<typeof recipeV1>;
type Building=ReturnType<typeof buildConnectedScene>;

// The six directions are front, right, back, left, up and down. The saved
// pixels can be viewed with plain CSS even when the WebGL renderer changes.
async function panoramas(scene:Building,building:Connection,recipe:Recipe,progress:(s:string)=>void){
  const edge=896;
  const atlas=document.createElement("canvas");
  atlas.width=edge*3;atlas.height=edge*2;
  const ctx=atlas.getContext("2d");
  if(!ctx)throw Error("360° 이미지를 만들 수 없어요.");
  const gl=new THREE.WebGLRenderer({antialias:true,alpha:false});
  const sky=skyV1();
  const world=new THREE.Scene();
  const images:Uint8Array[]=[];
  const sun=new THREE.DirectionalLight();
  try{
    gl.setSize(edge,edge,false);
    gl.toneMapping=THREE.NeutralToneMapping;
    gl.shadowMap.enabled=true;gl.shadowMap.type=THREE.PCFShadowMap;
    gl.shadowMap.autoUpdate=false;
    world.environment=sky;world.background=sky;world.environmentIntensity=.38;
    const ambient=new THREE.HemisphereLight("#e9eaff","#efd6bc",1.12);
    const fill=new THREE.PointLight("#ffc582",0,9);
    const lights=Array.from({length:Math.max(...recipe.levels.map(l=>l.bulbs.length))},()=>new THREE.PointLight());
    const radius=Math.max(6,Math.hypot(...recipe.site.size)*.66,...recipe.levels.map(l=>l.light.span*.66));
    sun.castShadow=true;sun.shadow.mapSize.set(1536,1536);
    Object.assign(sun.shadow.camera,{left:-radius,right:radius,bottom:-radius,top:radius,near:.1,far:radius*6+10});
    sun.shadow.camera.updateProjectionMatrix();
    Object.assign(sun.shadow,{bias:-.00016,normalBias:.023,radius:3});
    world.add(scene.group,ambient,fill,sun,sun.target,...lights);
    const camera=new THREE.PerspectiveCamera(90,1,.035,1600);
    for(const [i,level] of building.levels.entries()){
      progress("360° 원본 촬영 중 · "+(i+1)+" / "+building.levels.length);
      const {light:r,bulbs,offset:[u,v],elevation}=recipe.levels[i];
      const site=i?projectPath(level.floor,level.doc):recipe.site;
      const spot=projectWalk(level.floor,level.doc,site).spots[0];
      const position=spot?.point;
      const x=(position?.x??site.center[0])+u, y=(position?.y??-site.center[1])+v;
      const height=elevation+(position?.height??0);
      scene.update({x,y,height,level:i});
      camera.position.set(x,height+Math.min(1.55,r.h*.8),-y);
      gl.toneMappingExposure=r.exposure;
      ambient.color.set(r.light?.fill??"#e9eaff");
      sun.color.set(r.light?.key??"#ffdeb9");
      sun.position.set(r.x+r.span*r.dx,elevation+r.span*(r.evening?.48:.85),r.z+r.span*r.dz);
      sun.target.position.set(r.x,elevation,r.z);
      sun.intensity=1.78*(r.light?.energy??1);
      fill.position.set(r.x,elevation+r.h*.67,r.z);
      fill.color.set(r.fillColor??"#ffc582");
      fill.intensity=r.inside?r.fillGain*(r.evening?6:3.2):0;
      lights.forEach((l,j)=>{
        const bulb=bulbs[j];
        l.intensity=bulb?.intensity??0;
        if(bulb){
          l.distance=bulb.distance;l.color.set(bulb.color);
          l.position.set(bulb.position[0]+u,bulb.position[1]+elevation,bulb.position[2]-v);
        }
      });
      const yaw=headingToYaw(spot?.heading??Math.PI/2);
      gl.shadowMap.needsUpdate=true;
      for(let side=0;side<6;side++){
        camera.rotation.set(side===4?Math.PI/2:side===5?-Math.PI/2:0,yaw-(side<4?side*Math.PI/2:0),0,"YXZ");
        gl.render(world,camera);
        if(gl.getContext().isContextLost())throw Error("그래픽 메모리가 부족해 360° 화면을 저장하지 못했어요.");
        ctx.drawImage(gl.domElement,side%3*edge,Math.floor(side/3)*edge);
      }
      const blob=await new Promise<Blob|null>(resolve=>atlas.toBlob(resolve,"image/jpeg",.96));
      if(!blob)throw Error("360° 이미지를 저장하지 못했어요.");
      images.push(new Uint8Array(await blob.arrayBuffer()));
    }
    return images;
  }finally{
    scene.group.removeFromParent();
    scene.update({x:0,y:0,height:0,level:0});
    sun.shadow.dispose();sky.dispose();gl.dispose();gl.forceContextLoss();
  }
}

// Input textures and editor materials belong to the independent still captures.
// Never write to the live catalog's geometries, textures or userData.
export async function freezeEdition(building:Connection,items:IssuedFurniture[],progress:(s:string)=>void){
  if(items.length!==building.levels.length)throw Error("저장할 층별 가구를 다시 확인해 주세요.");
  const model=buildConnectedScene(building,false,true);
  const recipe=recipeV1(building,model.plan);
  const root=new THREE.Scene();
  const maps=new Map<THREE.Texture,THREE.CanvasTexture>();
  const prepared=new Set<THREE.Material>();
  try{
    root.userData={dreyfuss:recipe};
    for(const [i,{story,layers}] of model.stories.entries()){
      story.userData={dlFloor:i};
      layers.forEach((layer,j)=>{layer.name="DL_LAYER_"+i+"_"+j;layer.userData={dlLayer:j};});
      layers[2].add(items[i].group);
      story.traverse(n=>{
        if(n.name==="승강판"){
          const base=building.levels[i].elevation;
          n.userData.dlLift=[base,building.levels[i+1].elevation-base];
        }
        if(!(n instanceof THREE.Mesh || n instanceof THREE.Line))return;
        const materials:THREE.Material[]=Array.isArray(n.material)?n.material:[n.material];
        n.userData={dlCast:n.castShadow,dlReceive:n.receiveShadow,dlOrder:n.renderOrder,
          dlCeiling:materials.some(m=>m.name==="ceiling")};
        for(const m of materials){
          if(prepared.has(m))continue;
          prepared.add(m);
          if(m instanceof THREE.MeshStandardMaterial && issuedPaint.has(m)){
            const {roughness,metalness}=m;
            patchWatercolorV1(m,issuedPaint.get(m));m.roughness=roughness;m.metalness=metalness;
          }
          saveSurface(m);
        }
      });
    }
    const views=await panoramas(model,building,recipe,progress);
    progress("모델과 재질, 텍스처 묶는 중…");
    for(const {story} of model.stories)root.add(story);
    for(const m of prepared){
      if(!(m instanceof THREE.MeshStandardMaterial || m instanceof THREE.MeshBasicMaterial || m instanceof THREE.LineBasicMaterial))
        throw Error("저장할 수 없는 재질이 있어요. 가구 모델을 확인해 주세요.");
      if(!(m instanceof THREE.MeshStandardMaterial))continue;
      // GLTFExporter repacks roughness and metalness and flips normal maps
      // through a canvas. Normalize procedural RGBA maps before that step.
      for(const key of ["normalMap","roughnessMap","metalnessMap"] as const){
        const t=m[key];
        if(!(t instanceof THREE.DataTexture))continue;
        let map=maps.get(t);
        if(!map){
          const {width,height,data}=t.image;
          const canvas=document.createElement("canvas");canvas.width=width;canvas.height=height;
          const ctx=canvas.getContext("2d");
          if(!ctx || !data)throw Error("재질 텍스처를 변환하지 못했어요.");
          ctx.putImageData(new ImageData(new Uint8ClampedArray(data as Uint8Array),width,height),0,0);
          map=new THREE.CanvasTexture(canvas);
          map.wrapS=t.wrapS;map.wrapT=t.wrapT;map.flipY=t.flipY;
          map.repeat.copy(t.repeat);map.offset.copy(t.offset);map.rotation=t.rotation;map.colorSpace=t.colorSpace;
          maps.set(t,map);
        }
        m[key]=map;
      }
    }
    const result=await new GLTFExporter().parseAsync(root,{binary:true,onlyVisible:true});
    if(!(result instanceof ArrayBuffer))throw Error("3D 원본을 만들지 못했어요.");
    return new Blob([embedViews(result,views)],{type:"model/gltf-binary"});
  }finally{
    for(const item of items)item.group.removeFromParent();
    for(const t of maps.values())t.dispose();
    model.dispose();
  }
}
