import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { catalogSurface, floorSurface, interiorSurface, projectedSurface, surfaceMaps } from "./interiorSurface.ts";

test("마감과 가구는 재질별로 한 세트의 색상·거칠기·표면 방향 맵을 공유합니다", () => {
  for (const key of ["oak", "linen", "planks", "stone", "concrete", "grass", "plaster","metal","leather"] as const) {
    const maps = surfaceMaps(key);
    assert.equal(surfaceMaps(key), maps);
    assert.equal(maps.map.colorSpace, THREE.SRGBColorSpace);
    assert.equal(maps.normalMap.colorSpace, THREE.NoColorSpace);
    assert.equal(maps.roughnessMap.colorSpace, THREE.NoColorSpace);
    assert.ok(maps.normalScale.x > 0 && maps.normalScale.x < .5);
    for (const texture of [maps.map, maps.normalMap, maps.roughnessMap]) {
      assert.equal(texture.wrapS, THREE.RepeatWrapping);
      assert.equal(texture.wrapT, THREE.RepeatWrapping);
      assert.equal(texture.generateMipmaps, true);
      assert.ok(new Set(texture.image.data as Uint8Array).size > 15);
    }
  }
  assert.notEqual(surfaceMaps("oak").map, surfaceMaps("linen").map);
  assert.notEqual(surfaceMaps("oak").map, surfaceMaps(floorSurface("oak")).map);
  for (const finish of ["stone","concrete","grass"] as const) assert.equal(floorSurface(finish), finish);
});

test("브러시드 금속은 한 방향의 결을 갖고 가죽은 두 방향에 고른 요철을 갖는다",()=>{
  const ratio=(surface:"metal"|"leather")=>{
    const {data}=surfaceMaps(surface).normalMap.image;
    assert.ok(data);
    let x=0,y=0;
    for(let i=0;i<data.length;i+=4){
      x+=Math.abs(data[i]-128);
      y+=Math.abs(data[i+1]-128);
    }
    assert.ok(x>0 && y>0);
    return y/x;
  };
  assert.ok(ratio("metal")>4);
  assert.ok(Math.abs(ratio("leather")-1)<.15);
  const panel=new THREE.BoxGeometry(.48,.18,.08);
  const metal=projectedSurface(panel,"metal");
  const leather=projectedSurface(panel,"leather");
  assert.notDeepEqual(metal.attributes.uv.array,leather.attributes.uv.array);
  assert.deepEqual(metal.attributes.position.array,leather.attributes.position.array);
  metal.dispose();leather.dispose();panel.dispose();
});

test("바닥의 줄눈은 60cm, 판재는 120×15cm 간격이고 텍스처 양 끝의 법선도 같은 이음새를 향합니다", () => {
  for (const key of ["planks", "stone"] as const) {
    const { map, normalMap, roughnessMap } = surfaceMaps(key);
    const { width: size, data } = map.image;
    const normals = normalMap.image.data, roughness = roughnessMap.image.data;
    assert.ok(data && normals && roughness);
    const pixels = Array.from({length:size}, (_, i)=>i);
    const joints = (row:number) => pixels.filter(x => data[4 * (row * size + x)] < 205);
    const across = key === "stone" ? 4 : 2, down = key === "stone" ? 4 : 16;
    const row = size / down;
    for (let i=0; i<down; i++) {
      assert.equal(joints(i*row).length,size);
      const ends = joints(i*row+row/2);
      assert.equal(ends.length,across);
      assert.equal(ends[1]-ends[0],size/across);
      if (key==="planks" && i>0) assert.notDeepEqual(ends, joints(i*row-row/2));
    }
    const edge = 4 * (size * row / 2);
    assert.ok(normals[edge+4*(size-1)]>128 && normals[edge+4]<128);
    assert.ok(roughness[edge]>roughness[edge+4]);
  }
});

test("방 전체에서 같은 미터 단위로 마감을 투영하고 공유 원본의 좌표를 유지합니다", () => {
  const source = new THREE.BoxGeometry(2.4,2.4,2.4);
  const before = source.attributes.uv.clone();
  for (const surface of ["planks","stone","concrete","grass","plaster"] as const) {
    const mapped = projectedSurface(source,surface,new THREE.Matrix4().makeTranslation(2.4,0,0));
    const { uv,normal } = mapped.attributes;
    for (let i=0; i<uv.count; i++){
      const shift = Math.abs(normal.getX(i))>.9 ? 0 : 1;
      assert.ok(Math.abs(Math.abs(uv.getX(i)-shift)-.5)<.00001);
      assert.ok(Math.abs(Math.abs(uv.getY(i))-.5)<.00001);
    }
    mapped.dispose();
  }
  assert.ok(source.index);
  assert.deepEqual(source.attributes.uv.array, before.array);
  source.dispose();
});

test("테이블에 미터 단위로 나뭇결을 투영해도 원래 UV와 기하, 두 번째 UV는 유지됩니다", () => {
  const source = new THREE.BoxGeometry(1, .06, .42);
  const before = source.attributes.uv.clone();
  source.setAttribute("uv1", before.clone());
  const mapped = projectedSurface(source, "oak", new THREE.Matrix4().makeScale(1.36, 1, 1));
  assert.ok(source.index);
  assert.equal(mapped.attributes.position.count, source.index.count);
  assert.deepEqual(source.attributes.uv.array, before.array);
  const uv = mapped.attributes.uv;
  for (let i = 0; i < uv.count; i += 3) {
    const area = (uv.getX(i + 1) - uv.getX(i)) * (uv.getY(i + 2) - uv.getY(i))
      - (uv.getX(i + 2) - uv.getX(i)) * (uv.getY(i + 1) - uv.getY(i));
    assert.ok(Math.abs(area) > .001);
    if (mapped.attributes.normal.getY(i) > .99) assert.ok(Math.abs(Math.abs(area) - 1) < .0001);
    assert.equal(mapped.attributes.uv1.getX(i), before.getX(source.index.getX(i)));
  }
  source.dispose();
  mapped.dispose();
});

test("화면과 사용자 GLB, 기존 재질 맵은 그대로 두고 자체 제작한 무늬 없는 가구에만 적용합니다", () => {
  assert.equal(interiorSurface("screen"), undefined);
  assert.equal(interiorSurface("wall_sconce"), undefined);
  assert.equal(interiorSurface("woven_rug"), "linen");
  assert.equal(interiorSurface("linen_curtain"), "linen");
  assert.equal(interiorSurface("table_party"), "oak");
  const material = new THREE.MeshStandardMaterial();
  const id = "cafe_chair_wood", url = "/assets/props/cafe_chair_wood.glb";
  assert.equal(catalogSurface(id, url, material), "oak");
  assert.equal(catalogSurface("cafe_party_table", "/assets/props/cafe_party_table.glb", material), "oak");
  assert.equal(catalogSurface("other", url, material), undefined);
  assert.equal(catalogSurface(id, "/api/assets/upload.glb", material), undefined);
  const authored = new THREE.Texture();
  material.normalMap = authored;
  assert.equal(catalogSurface(id, url, material), undefined);
  assert.equal(material.normalMap, authored);
  material.dispose();
  authored.dispose();
});
