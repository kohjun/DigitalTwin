import {GLTFExporter} from "three/examples/jsm/exporters/GLTFExporter.js";
import {CanvasTexture, DataTexture, Mesh, MeshStandardMaterial, Material} from "three";
import {firstLevel} from "../archviz/connect-levels";
import {buildConnectedScene} from "../archviz/connected-scene";
import type {Source} from "../archviz/World";
import {designFilename} from "./designFiles";

// Use the walkthrough geometry, including stairs and yards. Only export model
// surfaces, not the viewer's ink pass, shader overlays, lights or camera.
export async function downloadGlb(source:Source,title:string,number:number){
  const scene=buildConnectedScene(source.connection??{levels:[firstLevel(source)],flights:[]});
  const prepared=new Set<Material>();
  const maps=new Map<DataTexture,CanvasTexture>();
  function asCanvas(original:DataTexture){
    const present=maps.get(original);
    if(present)return present;
    const {width,height,data}=original.image;
    const canvas=document.createElement("canvas");
    canvas.width=width;canvas.height=height;
    const ctx=canvas.getContext("2d");
    if(!ctx)throw Error("그래픽 메모리를 확인하세요.");
    ctx.putImageData(new ImageData(new Uint8ClampedArray(data as Uint8Array),width,height),0,0);
    const map=new CanvasTexture(canvas);
    map.wrapS=original.wrapS;map.wrapT=original.wrapT;map.flipY=original.flipY;
    map.repeat.copy(original.repeat);map.colorSpace=original.colorSpace;
    maps.set(original,map);
    return map;
  }
  try{
    scene.group.traverse(obj=>{
      if(!(obj instanceof Mesh)){if(!obj.children.length)obj.visible=false;return;}
      const materials:Material[]=Array.isArray(obj.material)?obj.material:[obj.material];
      if(materials.some(m=>!(m instanceof MeshStandardMaterial))){
        obj.visible=false;
        return;
      }
      for(const m of materials){
        // Standard glTF materials have no equivalent for renderer shader hooks.
        if(prepared.has(m))continue;
        m.userData={};prepared.add(m);
        // glTF converts tangent conventions and packs roughness with metalness
        // using drawImage. Keep the renderer's cached DataTextures untouched.
        if(m instanceof MeshStandardMaterial)
          for(const key of ["normalMap","roughnessMap","metalnessMap"] as const){
            const texture=m[key];
            if(texture instanceof DataTexture)m[key]=asCanvas(texture);
          }
      }
    });
    const result=await new GLTFExporter().parseAsync(scene.group,{binary:true,onlyVisible:true,maxTextureSize:1024});
    if(!(result instanceof ArrayBuffer))throw Error("3D 파일 변환을 다시 시도해 주세요.");
    const url=URL.createObjectURL(new Blob([result],{type:"model/gltf-binary"}));
    const a=document.createElement("a");
    a.href=url;a.download=designFilename(title,"json",number).replace(/\.json$/,".glb");
    document.body.append(a);a.click();a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
  }finally{for(const map of maps.values())map.dispose();scene.dispose();}
}
