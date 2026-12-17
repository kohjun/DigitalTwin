import * as THREE from "three";
import type {Floor,LayoutDoc} from "@/lib/api";
import type {WatercolorPatchOptions} from "@/lib/watercolorMaterial";
import {thickness} from "../archviz/project-path.ts";
import {tourWallDecor} from "../three/decorLighting.ts";

export type IssuedFurniture={group:THREE.Group;dispose:()=>void};
type Paint=WeakMap<THREE.Material,WatercolorPatchOptions>;

// The editor and the turntable may use the same cached GLB. Never mutate or
// dispose anything owned by them, and never copy their URLs or custom extras.
function cloneTexture(source:THREE.Texture){
  if(!source.image)throw Error("가구의 재질 이미지를 불러오지 못했어요. 다시 시도해 주세요.");
  const copy=source.clone();
  copy.name="";
  copy.userData={};
  if(source instanceof THREE.DataTexture){
    if(!source.image.data)throw Error("가구의 재질 이미지가 비어 있어요. 다시 시도해 주세요.");
    copy.source=new THREE.TextureSource({...source.image,data:source.image.data.slice()});
  }
  return copy;
}

// Compare generated chairs, etc. by actual vertex data. A common preset or
// footprint alone cannot tell two custom shapes or UV projections apart.
function equalGeometry(a:THREE.BufferGeometry,b:THREE.BufferGeometry){
  function same(x:THREE.BufferAttribute|THREE.InterleavedBufferAttribute|null,
                y:THREE.BufferAttribute|THREE.InterleavedBufferAttribute|null){
    if(!x || !y)return x===y;
    if(!(x instanceof THREE.BufferAttribute && y instanceof THREE.BufferAttribute) ||
        x.itemSize!==y.itemSize || x.normalized!==y.normalized || x.array.constructor!==y.array.constructor ||
        x.array.length!==y.array.length)return false;
    for(let i=0;i<x.array.length;i++)if(x.array[i]!==y.array[i])return false;
    return true;
  }
  const keys=Object.keys(a.attributes);
  return !Object.keys(a.morphAttributes).length && !Object.keys(b.morphAttributes).length &&
    keys.length===Object.keys(b.attributes).length && same(a.index,b.index) &&
    JSON.stringify(a.groups)===JSON.stringify(b.groups) && a.drawRange.start===b.drawRange.start &&
    a.drawRange.count===b.drawRange.count && keys.every(key=>same(a.attributes[key],b.attributes[key]));
}

function materialKey(m:THREE.Material,paint:Paint){
  // Avoid Material.toJSON() here. It would encode every copy of every map.
  const props=Object.entries(m).filter(([k])=>!["uuid","name","version","userData","_listeners","__r3f"].includes(k));
  return JSON.stringify([paint.get(m),props.map(([key,value])=>[key,
    value instanceof THREE.Texture?value.uuid:value instanceof THREE.Color?value.toArray():value])]);
}

function place(mesh:THREE.Mesh|THREE.Line,owned:Set<THREE.BufferGeometry>){
  const {matrix,position,quaternion,scale}=mesh;
  matrix.decompose(position,quaternion,scale);
  const check=new THREE.Matrix4().compose(position,quaternion,scale);
  const mirrored=matrix.determinant()<0;
  // A rotated part below a non-uniformly scaled catalog root can have shear.
  // glTF's translation/rotation/scale cannot express it. Bake into a private
  // vertex copy, preserving handedness so back-face culling stays correct.
  if(!(mesh instanceof THREE.InstancedMesh) && !matrix.elements.every((v,i)=>Math.abs(v-check.elements[i])<1e-7)){
    const local=new THREE.Matrix4().makeScale(mirrored?-1:1,1,1);
    mesh.geometry=mesh.geometry.clone().applyMatrix4(matrix.premultiply(local));
    owned.add(mesh.geometry);
    matrix.copy(local).decompose(position,quaternion,scale);
  }
  return !mirrored;
}

export function waitingForModels(scene:THREE.Object3D){
  let waiting=false;
  scene.traverse(node=>{if(node.userData.dlLoadingModel)waiting=true;});
  return waiting;
}

/** Snapshot just the placed objects, in the floor's own coordinate system.
 * The building assembler applies floor offsets and elevation once later. */
export function captureFurniture(scene:THREE.Object3D,floor:Floor,doc:LayoutDoc,paint:Paint):IssuedFurniture{
  const group=new THREE.Group();
  const textures=new Map<string,THREE.Texture>();
  const materials=new Map<string,THREE.Material>();
  const geometries=new WeakMap<THREE.BufferGeometry,THREE.BufferGeometry>();
  const owned=new Set<THREE.BufferGeometry>();
  const candidates=new Map<number,THREE.BufferGeometry[]>();
  const batches=new Map<string,{mesh:THREE.Mesh;matrices:THREE.Matrix4[]}>();
  function dispose(){
    for(const item of group.children)if(item instanceof THREE.InstancedMesh)item.dispose();
    group.clear();
    for(const m of materials.values())m.dispose();
    for(const g of owned)g.dispose();
    for(const t of textures.values())t.dispose();
    materials.clear();owned.clear();textures.clear();
  }
  function surface(m:THREE.Material){
    const key=materialKey(m,paint);
    const cached=materials.get(key);
    if(cached)return cached;
    const copy=m.clone();
    materials.set(key,copy);
    copy.name="";copy.userData={};
    const wash=paint.get(m);
    if(wash)paint.set(copy,wash);
    for(const [slot,t] of Object.entries(copy)){
      if(!(t instanceof THREE.Texture))continue;
      if(!textures.has(t.uuid))textures.set(t.uuid,cloneTexture(t));
      Reflect.set(copy,slot,textures.get(t.uuid));
    }
    return copy;
  }
  function geometry(g:THREE.BufferGeometry){
    const cached=geometries.get(g);
    if(cached)return cached;
    const size=g.attributes.position.count;
    let pool=candidates.get(size);
    if(!pool)candidates.set(size,pool=[]);
    let copy=pool.find(x=>equalGeometry(x,g));
    if(!copy){
      copy=new THREE.BufferGeometry().copy(g);
      copy.name="";copy.userData={};
      owned.add(copy);
      pool.push(copy);
    }
    geometries.set(g,copy);
    return copy;
  }
  try{
    scene.updateMatrixWorld(true);
    const roots=new Map<string,THREE.Object3D>();
    scene.traverse(node=>{
      const id=node.userData.dlIssueItem;
      if(typeof id==="string")roots.set(id,node);
    });
    const aligned=tourWallDecor(floor,doc,floor.wall_thickness_m??thickness);
    for(const [index,item] of doc.objects.entries()){
      const root=roots.get(item.id);
      const a=item.footprint,b=aligned.objects[index].footprint;
      const dx=a.shape==="rect" && b.shape==="rect"?b.center[0]-a.center[0]:0;
      const dz=a.shape==="rect" && b.shape==="rect"?a.center[1]-b.center[1]:0;
      let loaded=false,hasShape=false;
      // Hidden front-wall furnishings are intentionally mounted for this pass.
      for(const child of root?.children??[])child.traverseVisible(node=>{
        if(node.userData.dlLoadedModel)loaded=true;
        if(!(node instanceof THREE.Mesh || node instanceof THREE.Line))return;
        if(!node.geometry.attributes.position?.count)return;
        if(node instanceof THREE.SkinnedMesh)throw Error("고정된 가구 모델로 변환한 후 다시 발행하세요.");
        if(node instanceof THREE.Mesh)hasShape=true;
        const mesh=node.clone(false);
        mesh.name="";mesh.userData={};
        mesh.geometry=geometry(node.geometry);
        mesh.material=Array.isArray(node.material)?node.material.map(surface):surface(node.material);
        mesh.matrixAutoUpdate=false;
        mesh.matrix.copy(node.matrixWorld);
        mesh.matrix.elements[12]+=dx;
        mesh.matrix.elements[14]+=dz;
        const regular=place(mesh,owned);
        if(regular && mesh instanceof THREE.Mesh && !(mesh instanceof THREE.InstancedMesh) && !mesh.morphTargetInfluences &&
            !Array.isArray(mesh.material) && !mesh.material.transparent){
          const key=[mesh.geometry.uuid,mesh.material.uuid,mesh.castShadow,mesh.receiveShadow,mesh.renderOrder].join("/");
          const batch=batches.get(key);
          if(batch)batch.matrices.push(mesh.matrix);
          else batches.set(key,{mesh,matrices:[mesh.matrix]});
        }else group.add(mesh);
      });
      if(item.model_asset_id && !loaded)throw Error("업로드한 가구 모델을 불러오지 못했어요. 다시 시도해 주세요.");
      if(!hasShape)throw Error("일부 가구의 3D 형상을 불러오지 못했어요. 다시 시도해 주세요.");
    }
    for(const {mesh,matrices} of batches.values()){
      if(matrices.length===1){group.add(mesh);continue;}
      const copies=new THREE.InstancedMesh(mesh.geometry,mesh.material,matrices.length);
      matrices.forEach((matrix,i)=>copies.setMatrixAt(i,matrix));
      copies.castShadow=mesh.castShadow;copies.receiveShadow=mesh.receiveShadow;
      copies.renderOrder=mesh.renderOrder;
      group.add(copies);
    }
    return {group,dispose};
  }catch(error){dispose();throw error;}
}
