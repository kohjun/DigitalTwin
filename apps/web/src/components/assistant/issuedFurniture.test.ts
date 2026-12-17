import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import type { Floor,LayoutDoc } from "@/lib/api";
import {captureFurniture,waitingForModels} from "./issuedFurniture.ts";

const floor:Floor={
  id:"level",name:"실내",elevation_m:0,spaces:[{id:"room",name:"전시실",kind:"room",
    source:"drawing",ceiling_m:2.7,clear_height_m:2.7,boundary:[[0,0],[12,0],[12,8],[0,8]]}],
  openings:[],columns:[],fixed_objects:[],floor_zones:[],overhead_obstructions:[],no_go_zones:[],safety_assets:[],
};
function sample(...ids:string[]){
  const scene=new THREE.Scene();
  const doc:LayoutDoc={schema_version:"1",objects:ids.map((id,i)=>({
    id,label:"의자",type:"chair",height_m:.8,mount_offset_m:0,blocks_walking:true,tags:[],
    footprint:{shape:"rect",center:[i+.5,3],size:[.5,.42],rotation_deg:90},model_preset:"chair_wood",
  })),zones:[],staff:[],door_states:[],min_aisle_m:1.2};
  const roots=ids.map((id,i)=>{
    const root=new THREE.Group();
    root.userData.dlIssueItem=id;
    root.position.set(i+.5,0,-3);
    scene.add(root);
    return root;
  });
  return {scene,doc,roots};
}

test("실물 크기, 좌표, 재질, 수채화 설정과 텍스처를 보존하고 동일한 의자만 묶는다",()=>{
  const {scene,doc,roots}=sample("a","b","c");
  const paint=new WeakMap();
  const pixels=new Uint8Array([142,97,43,255]);
  const texture=new THREE.DataTexture(pixels,1,1);
  const items=roots.map((root,i)=>{
    const material=new THREE.MeshStandardMaterial({map:texture,roughness:.8,metalness:.03});
    paint.set(material,{inkRim:.2});
    const mesh=new THREE.Mesh(new THREE.BoxGeometry(i===2?.49:.5,.8,.42),material);
    mesh.position.y=.4;
    mesh.name="private.glb";
    mesh.userData.privateSource="private";
    root.add(mesh);
    return mesh;
  });
  const photo=captureFurniture(scene,floor,doc,paint);
  const instances=photo.group.children.find(n=>n instanceof THREE.InstancedMesh)!;
  assert.equal(photo.group.children.length,2);
  assert.equal(instances.count,2);
  const at=new THREE.Matrix4();
  instances.getMatrixAt(1,at);
  assert.equal(at.elements[12],1.5);
  assert.equal(at.elements[13],Math.fround(.4));
  assert.equal(at.elements[14],-3);
  assert.deepEqual(paint.get(instances.material),{inkRim:.2});
  assert.equal(instances.name,"");
  assert.deepEqual(instances.userData,{});
  let liveReleased=false;
  items[0].geometry.addEventListener("dispose",()=>{liveReleased=true;});
  texture.addEventListener("dispose",()=>{liveReleased=true;});
  pixels[0]=0;
  items[0].material.roughness=0;
  items[0].geometry.translate(0,4,0);
  assert.equal(instances.material.roughness,.8);
  assert.equal(instances.material.map.image.data[0],142);
  assert.notEqual(instances.geometry.attributes.position.getY(0),items[0].geometry.attributes.position.getY(0));
  photo.dispose();
  assert.equal(liveReleased,false);
});

test("비공개 가구의 불러오기 실패와 대체 박스를 구분하고 재시도한 모델의 선을 저장한다",()=>{
  const {scene,doc,roots:[root]}=sample("custom");
  doc.objects[0].model_asset_id="private";
  const model=new THREE.Group();
  model.userData.dlLoadingModel=true;
  model.add(new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshStandardMaterial()));
  root.add(model);
  assert.equal(waitingForModels(scene),true);
  delete model.userData.dlLoadingModel;
  assert.equal(waitingForModels(scene),false);
  assert.throws(()=>captureFurniture(scene,floor,doc,new WeakMap()),/업로드한 가구/);
  model.userData.dlLoadedModel=true;
  model.add(new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry()),new THREE.LineBasicMaterial()));
  const photo=captureFurniture(scene,floor,doc,new WeakMap());
  assert.equal(photo.group.children.length,2);
  assert.ok(photo.group.children.some(n=>n instanceof THREE.LineSegments));
  photo.dispose();
});

test("사진에서 잘린 벽의 조명도 전체 모델에 포함하고 주변 편집용 오브젝트는 제외한다",()=>{
  const {scene,doc,roots:[root]}=sample("style_0_natural_1");
  doc.objects[0].model_preset="wall_sconce";
  doc.objects[0].footprint={shape:"rect",center:[3,.05],size:[.3,.1],rotation_deg:180};
  root.visible=false;
  root.position.set(3,1.6,-.05);
  root.add(new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshStandardMaterial()));
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshStandardMaterial()));
  const photo=captureFurniture(scene,floor,doc,new WeakMap());
  assert.equal(photo.group.children.length,1);
  const mesh=photo.group.children[0];
  assert.ok(mesh.matrix.elements[14]<-.1);
  assert.equal(mesh.matrix.elements[13],1.6);
  assert.equal(root.visible,false);
  photo.dispose();
});

test("가구가 비어 있는 층과 모델 일부를 아직 읽지 못한 층을 구분한다",()=>{
  const {scene,doc}=sample();
  const empty=captureFurniture(scene,floor,doc,new WeakMap());
  assert.equal(empty.group.children.length,0);
  empty.dispose();
  const missing=sample("a");
  assert.throws(()=>captureFurniture(missing.scene,floor,missing.doc,new WeakMap()),/가구의 3D 형상/);
});

test("가로세로 배율이 다른 외부 모델 안의 기울어진 부품을 다시 열어도 꼭짓점이 일치한다",()=>{
  const {scene,doc,roots:[root]}=sample("custom");
  root.scale.set(3,1,.5);
  const leg=new THREE.Mesh(new THREE.BoxGeometry(.1,.8,.1),new THREE.MeshStandardMaterial());
  leg.rotation.z=.4;
  root.add(leg);
  const photo=captureFurniture(scene,floor,doc,new WeakMap());
  const saved=photo.group.children[0] as THREE.Mesh;
  saved.updateMatrix();
  const before=new THREE.Vector3(),after=new THREE.Vector3();
  for(let i=0;i<leg.geometry.attributes.position.count;i++){
    before.fromBufferAttribute(leg.geometry.attributes.position,i).applyMatrix4(leg.matrixWorld);
    after.fromBufferAttribute(saved.geometry.attributes.position,i).applyMatrix4(saved.matrix);
    assert.ok(before.distanceTo(after)<1e-6);
  }
  photo.dispose();
});
