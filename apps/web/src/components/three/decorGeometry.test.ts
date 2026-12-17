import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { decorGeometry, decorShape } from "./decorGeometry.ts";
import type { Floor, LayoutDoc, LayoutObject, Point } from "../../lib/api.ts";
import { coveGradient, coveWashGeometry, fixtureLights, isFrontWallDecor, tourWallDecor } from "./decorLighting.ts";
import { bouncedColor, defaultDesigns, isRoomLamp, itemDesigns, lampWhite, roomDesigns, type RoomDesign } from "./roomDesign.ts";

const sizes = {
  globe_pendant: [.38, .38, .78], wood_pendant: [.38, .38, .78],
  arch_print: [.78,.055,.98], sun_print: [.78,.055,.98],
  flush_light: [.38, .38, .12], cove_light: [1.8, .12, .12],
  pendant_lamp: [.38, .38, .78], framed_art: [.78, .055, .98], linen_curtain: [1.8, .16, 2.35],
  wall_sconce: [.2, .17, .36], woven_rug: [1.8, 1.2, .018],
};

test("스타일에 따라 조명과 연작의 형태만 바꾸고 사용자가 놓은 항목은 유지한다",()=>{
  assert.equal(decorShape("pendant_lamp","decor_4"),"pendant_lamp");
  assert.equal(decorShape("pendant_lamp","style_0_lounge_1"),"globe_pendant");
  assert.equal(decorShape("pendant_lamp","style_0_natural_1"),"wood_pendant");
  assert.equal(new Set([9,10,11].map(id=>decorShape("framed_art","style_1_gallery_"+id))).size,3);
});

for (const [preset, [w, d, h]] of Object.entries(sizes)) {
  test(`${preset} 장식의 치수, 바닥 기준점, 표면과 삼각형 예산`, () => {
    const parts = decorGeometry(preset, w, d, h)!;
    const bounds = new THREE.Box3();
    let triangles = 0;
    for (const group of [parts.body, parts.accent, parts.glow]) {
      assert.ok(group.length > 0);
      for (const geometry of group) {
        const { position, normal } = geometry.attributes;
        assert.equal(position.count, normal.count);
        assert.ok(normal.array.every(Number.isFinite));
        geometry.computeBoundingBox();
        bounds.union(geometry.boundingBox!);
        triangles += (geometry.index?.count ?? position.count) / 3;
        geometry.dispose();
      }
    }
    const { min, max } = bounds;
    const eps = .0001;
    assert.ok(min.x >= -w / 2 - eps && max.x <= w / 2 + eps && max.x - min.x >= w * .96);
    assert.ok(min.z >= -d / 2 - eps && max.z <= d / 2 + eps && max.z - min.z >= d * .85);
    assert.ok(Math.abs(min.y) < eps && Math.abs(max.y - h) < eps);
    assert.ok(triangles < 6500, `삼각형 ${triangles}개`);
  });
}

test("커튼 양쪽 주름은 가운데를 가리지 않고 액자 그림은 앞뒤에서 보입니다", () => {
  const curtains = decorGeometry("linen_curtain", 1.8, .16, 2.35)!;
  const art = decorGeometry("framed_art", .78, .055, .98)!;
  for (const panel of curtains.body) {
    panel.computeBoundingBox();
    const bounds = panel.boundingBox!;
    assert.ok(bounds.min.x > .2 || bounds.max.x < -.2);
    assert.ok(bounds.max.z - bounds.min.z > .08);
  }
  const normals = art.body.map(g => g.attributes.normal.getZ(0));
  assert.ok(normals.some(n => n > .99) && normals.some(n => n < -.99));
  for (const parts of [art, curtains]) for (const group of Object.values(parts)) for (const part of group) part.dispose();
  assert.equal(decorGeometry("chair_wood", 1, 1, 1), null);
});

function lamp(id:string, preset:string, center:Point, angle=0):LayoutObject {
  return {id,model_preset:preset,footprint:{shape:"rect",center,size:[1.5,.12],rotation_deg:angle},
    mount_offset_m:2.56,height_m:.12} as LayoutObject;
}
const layout = (...objects:LayoutObject[]) => ({objects} as LayoutDoc);
const front=lamp("style_front","cove_light",[2,.072],180);
const back=lamp("style_back","cove_light",[2,5.928]);
const right=lamp("style_right","cove_light",[7.928,2],-90);

// The terrace is deliberately first. Legacy fixture IDs index the original floor.
const splitFloor = {spaces:[
  {id:"terrace",kind:"outdoor",boundary:[[-4,0],[0,0],[0,6],[-4,6]]},
  {id:"cafe",kind:"indoor",boundary:[[0,0],[4,0],[4,6],[0,6]]},
  {id:"hall",kind:"indoor",boundary:[[4,0],[8,0],[8,6],[4,6]]},
]} as unknown as Floor;
const warm: RoomDesign = {style:"lounge", brightness_pct:50, temperature_k:2700};
const cool: RoomDesign = {style:"modern", brightness_pct:150, temperature_k:6500};
const off = {...warm, brightness_pct:0};

test("이전 프로젝트의 조명 ID로 방을 복원하고 저장된 방 설정을 우선하며 실외에는 적용하지 않는다", () => {
  const doc = layout(lamp("style_0_lounge_1","flush_light",[-2,3]),
    lamp("style_1_natural_1","pendant_lamp",[2,3]), lamp("style_2_gallery_1","wall_sconce",[4,3]),
    lamp("style_9_natural_1","flush_light",[2,1]), lamp("chair","chair_wood",[2,2]),
    lamp("desk","table",[6,2]), lamp("bench","chair_wood",[-2,2]));
  assert.deepEqual({...roomDesigns(splitFloor, doc)}, {cafe:defaultDesigns.natural, hall:defaultDesigns.gallery});
  doc.room_interiors = {terrace:cool, cafe:warm};
  assert.deepEqual({...roomDesigns(splitFloor, doc)}, {cafe:warm, hall:defaultDesigns.gallery});
  const applied = itemDesigns(splitFloor, doc);
  assert.deepEqual(applied.get("style_1_natural_1"), warm);
  assert.deepEqual(applied.get("chair"), warm);
  assert.deepEqual(applied.get("desk"), defaultDesigns.gallery);
  assert.deepEqual(applied.get("style_2_gallery_1"), defaultDesigns.gallery); // shared wall
  for (const id of ["style_0_lounge_1","style_9_natural_1","bench"]) assert.ok(!applied.has(id), id);
  assert.equal(itemDesigns(undefined, doc).size, 0);
});

test("색온도는 따뜻한 빛에서 중성 흰색을 거쳐 차가운 빛으로 바뀌며 반사광은 실내 밝기를 따른다", () => {
  const neutral = {...warm, temperature_k:5600};
  const amber = new THREE.Color(lampWhite(warm)), blue = new THREE.Color(lampWhite(cool));
  assert.ok(amber.r > amber.g && amber.g > amber.b);
  assert.ok(blue.r < blue.g && blue.g < blue.b);
  assert.equal(lampWhite(neutral), "#ffffff");
  assert.equal(lampWhite({...warm, temperature_k:2950}), "#ffc88d");
  const paint = "#808080";
  assert.equal(bouncedColor(paint), paint);
  assert.equal(bouncedColor(paint, off), bouncedColor(paint, {...cool, brightness_pct:0}));
  const reflectedWarm = new THREE.Color(bouncedColor(paint, warm));
  const reflectedCool = new THREE.Color(bouncedColor(paint, cool));
  assert.ok(reflectedWarm.r > reflectedWarm.b && reflectedCool.r < reflectedCool.b);
  const dim = new THREE.Color(bouncedColor(paint, neutral));
  const bright = new THREE.Color(bouncedColor(paint, {...neutral, brightness_pct:150}));
  assert.ok(bright.r > dim.r && bright.g > dim.g && bright.b > dim.b);
});

test("밝기와 색온도를 조절하면 해당 방의 천장등과 스탠드만 바뀌며 0%에서 광원이 사라진다", () => {
  const desk = {...lamp("stand","floor_lamp",[3,2]), mount_offset_m:0, height_m:1.6};
  const doc = layout(lamp("style_1_natural_1","flush_light",[1,2]), desk,
    lamp("neighbor","pendant_lamp",[6,2]), lamp("art","framed_art",[3,4]));
  assert.ok(isRoomLamp(desk));
  assert.ok(!isRoomLamp(doc.objects[3]));
  assert.ok(!fixtureLights(doc).some(light => light.id === desk.id));
  function lights(cafe:RoomDesign) {
    const scene = {...doc, room_interiors:{cafe, hall:defaultDesigns.gallery}};
    return fixtureLights(scene, undefined, undefined, itemDesigns(splitFloor, scene));
  }
  const dim = lights(warm), bright = lights(cool), onlyTint = lights({...cool, brightness_pct:warm.brightness_pct});
  assert.deepEqual(dim.map(l => l.id), ["style_1_natural_1","stand","neighbor"]);
  for (const i of [0,1]) {
    assert.equal(dim[i].color, lampWhite(warm));
    assert.equal(bright[i].color, lampWhite(cool));
    assert.equal(onlyTint[i].color, bright[i].color);
    assert.equal(onlyTint[i].intensity, dim[i].intensity);
    assert.ok(Math.abs(bright[i].intensity / dim[i].intensity - 3) < 1e-6);
    assert.deepEqual(bright[i].position, dim[i].position);
  }
  assert.deepEqual(bright[2], dim[2]);
  assert.deepEqual(lights(off), [dim[2]]);
});

test("간접 조명의 색과 밝기를 방마다 분리하고 꺼진 등과 원본 GLB는 광원과 벽면 반사에서 제외한다", () => {
  const imported = {...back, id:"imported", model_asset_id:"custom"};
  const doc = layout({...back, id:"style_1_lounge_1"}, {...right, id:"style_2_gallery_1"}, imported);
  doc.room_interiors = {cafe:warm, hall:cool};
  const before = structuredClone(doc);
  const designs = itemDesigns(splitFloor, doc);
  assert.ok(!designs.has(imported.id));
  const lights = fixtureLights(doc, undefined, undefined, designs);
  assert.deepEqual(lights.map(l => l.id), ["style_1_lounge_1","style_2_gallery_1"]);
  const wash = coveWashGeometry(doc, undefined, undefined, designs)!;
  const colors = wash.attributes.color;
  assert.equal(colors.count, 8);
  for (let i = 0; i < colors.count; i++) {
    const design = i < 4 ? warm : cool;
    const tint = new THREE.Color(lampWhite(design));
    assert.ok(Math.abs(colors.getX(i)-tint.r) < 1e-6 && Math.abs(colors.getY(i)-tint.g) < 1e-6 &&
      Math.abs(colors.getZ(i)-tint.b) < 1e-6);
    assert.equal(colors.getW(i), design.brightness_pct/100);
  }
  wash.dispose();
  assert.deepEqual(doc, before);
  const dark = {...doc, room_interiors:{cafe:off, hall:off}};
  assert.equal(coveWashGeometry(dark, undefined, undefined, itemDesigns(splitFloor, dark)), null);
});

test("천장등과 벽등이 많아도 실제 광원은 최대 네 개를 나눠 쓴다",()=>{
  const ceiling=Array.from({length:8},(_,i)=>lamp("style_top"+i,i%2?"flush_light":"pendant_lamp",[i,3]));
  const walls=Array.from({length:8},(_,i)=>lamp("style_side"+i,i%2?"wall_sconce":"cove_light",[i,5]));
  const lamps=fixtureLights(layout(...ceiling,...walls));
  assert.equal(lamps.length,4);
  assert.equal(lamps.filter(l=>l.wall).length,2);
  for (const group of [ceiling,walls]) for (let n=0;n<=group.length;n++)
    assert.equal(fixtureLights(layout(...group.slice(0,n))).length,Math.min(n,4));
  assert.equal(fixtureLights(layout({...back,model_asset_id:"custom"})).length,0);
});

test("같은 공간에 있는 수동 조명을 보존하고 각 공간의 등과 간접 조명에 서로 다른 빛을 적용한다",()=>{
  const doc=layout({...back,id:"style_0_gallery_1"},{...right,id:"style_1_lounge_2"},
    lamp("user-light","pendant_lamp",[2,3]));
  const [gallery,lounge,manual]=fixtureLights(doc);
  assert.notEqual(gallery.color,lounge.color);
  assert.equal(manual.color,"#ffdaaa");
  const wash=coveWashGeometry(doc)!;
  assert.ok(wash.attributes.color.getZ(0)>wash.attributes.color.getZ(4));
  wash.dispose();
});

test("간접 조명은 벽에서 실내를 향하고 컷어웨이에서 앞벽의 자동 배치 등만 숨긴다",()=>{
  assert.ok(isFrontWallDecor(front,0));
  assert.ok(isFrontWallDecor(lamp("style_curtain","linen_curtain",[2,.11],180),0));
  assert.ok(!isFrontWallDecor({...front,id:"manual"},0));
  const doc=layout(front,back,right);
  const lights=fixtureLights(doc,{style_back:2.4},0);
  assert.deepEqual(lights.map(l=>l.id),["style_back","style_right"]);
  assert.ok(Math.abs(lights[0].position[1]-(2.4+.12+.095))<1e-6);
  assert.ok(lights[1].position[0]<7.928);
  assert.equal(coveWashGeometry(layout(front),undefined,0),null);
  const wash=coveWashGeometry(doc,undefined,0)!;
  assert.equal(wash.attributes.position.count,8);
  assert.ok(wash.attributes.normal.getZ(0)>.99 && wash.attributes.normal.getX(4)<-.99);
  wash.computeBoundingBox();
  assert.ok(wash.boundingBox!.max.y<3);
  wash.dispose();
  const map=coveGradient();
  const {data,width,height}=map.image;
  assert.ok(data);
  assert.ok(data[4*(width/2)+3]>200);
  assert.equal(data[4*((height-1)*width+width/2)+3],0);
  assert.equal(data[3],0);
  map.dispose();
});

test("투어 벽에 묻히는 자동 배치 액자와 등만 보정하며 원본 치수와 가구는 보존한다",()=>{
  const floor={spaces:[{boundary:[[0,0],[8,0],[8,6],[0,6]]}]} as unknown as Floor;
  const art=lamp("style_art","framed_art",[4,.072],180);
  const chair=lamp("style_chair","chair_wood",[2,.072]);
  const doc=layout(art,right,chair);
  const tour=tourWallDecor(floor,doc,.2);
  assert.deepEqual(tour.objects.map(o=>o.footprint.shape==="rect" && o.footprint.center.map(x=>+x.toFixed(3))),
    [[4,.172],[7.828,2],[2,.072]]);
  assert.equal(art.footprint.shape,"rect");
  assert.deepEqual(art.footprint.center,[4,.072]);
  assert.deepEqual(tourWallDecor(floor,tour,.2),tour);
  assert.equal(tour.objects[2],chair);
});
