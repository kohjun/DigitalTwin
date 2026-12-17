import assert from "node:assert/strict";
import test from "node:test";
import type { Floor, LayoutDoc, Point } from "../../lib/api.ts";
import { groundShadowGeometry, shadowAtlas } from "./groundShadowGeometry.ts";

const room = {id:"a",boundary:[[0,0],[10,0],[10,8],[0,8]]};
const hall = {spaces:[room]} as unknown as Floor;
const box = (center:Point, size:Point, rotation_deg=0)=>({shape:"rect",center,size,rotation_deg});
const table = {model_preset:"table_party",footprint:box([4,3],[2,1],90),height_m:.75};
const layout = (...objects:object[])=>({objects} as LayoutDoc);

test("벽에 건 소품, 조명, 러그와 빈 공간은 바닥에 그림자를 추가하지 않는다",()=>{
  assert.equal(groundShadowGeometry(hall,layout()),null);
  assert.equal(groundShadowGeometry(hall,layout({...table,mount_offset_m:1},
    {...table,model_preset:"woven_rug"},{...table,height_m:.01})),null);
});

test("가대의 접지 위치도 테이블과 함께 회전하며 바닥 위로만 보인다",()=>{
  const geometry=groundShadowGeometry(hall,layout(table))!;
  geometry.computeBoundingBox();
  const {min,max}=geometry.boundingBox!;
  assert.ok(Math.abs(max.x-min.x-1.52)<1e-5);
  assert.ok(Math.abs(max.z-min.z-2.52)<1e-5);
  assert.ok(Math.abs(min.y-.005)<1e-6 && max.y===min.y);
  const {position,normal,uv}=geometry.attributes;
  const contacts=[];
  for(let i=0;i<position.count;i++) {
    assert.ok(normal.getY(i)>.99);
    if(uv.getY(i)>.75)contacts.push(-position.getZ(i));
  }
  assert.ok(Math.abs(Math.min(...contacts)-2.22)<1e-5);
  assert.ok(Math.abs(Math.max(...contacts)-3.78)<1e-5);
  geometry.dispose();
});

test("ㄱ자 방 모서리와 계단 구멍 경계를 넘어가는 그림자를 잘라낸다",()=>{
  const floor={spaces:[{boundary:[[0,0],[8,0],[8,3],[4,3],[4,7],[0,7]]}],
    columns:[{footprint:box([3,3],[2,2])}]} as unknown as Floor;
  const holes:Point[][]=[[[4.06,2],[5,2],[5,2.8],[4.06,2.8]]];
  const geometry=groundShadowGeometry(floor,layout(),holes)!;
  const p=geometry.attributes.position, ids=geometry.index!;
  let sum=0;
  for(let i=0;i<ids.count;i+=3) {
    const [[ax,ay],[bx,by],[cx,cy]]=[0,1,2].map(k=>[p.getX(ids.getX(i+k)),-p.getZ(ids.getX(i+k))]);
    const area=((bx-ax)*(cy-ay)-(cx-ax)*(by-ay))/2;
    assert.ok(area>=-1e-7);
    sum+=area;
  }
  // Total square minus missing L corner and the intersected shaft strip.
  assert.ok(Math.abs(sum-(2.34**2-1.17*.17-.11*.8))<1e-5);
  geometry.dispose();
});

test("단차, 경사면, 측량 삼각면의 높이에 맞추고 받침 경계를 넘지 않는다",()=>{
  const boundary:Point[]=[[1,1],[5,1],[5,4],[1,4]];
  const survey={points:[[1,1,.4],[5,1,.8],[5,4,.8],[1,4,.4]],faces:[[0,1,2],[0,2,3]]};
  for(const zone of [{},{slope:{heading_deg:0,end_level_m:.8}},{survey}]) {
    const floor={...hall, floor_zones:[{id:"z",boundary,level_m:.4,...zone}]} as unknown as Floor;
    const geo=groundShadowGeometry(floor,layout({...table,support_zone_id:"z"}))!;
    const p=geo.attributes.position;
    for(let i=0;i<p.count;i++){
      const expected=.405+("slope" in zone || "survey" in zone ? (p.getX(i)-1)*.1 : 0);
      assert.ok(Math.abs(p.getY(i)-expected)<1e-5 && -p.getZ(i)<=4);
    }
    geo.dispose();
  }
});

test("접지 무늬의 테두리는 투명하고 반복 배치는 하나의 인덱스 버퍼를 쓴다",()=>{
  const map=shadowAtlas(),{width,height,data}=map.image;
  const opacity=(x:number,y:number)=>data![(x+width*y)*4+3];
  for(let y=0;y<height;y+=width){
    assert.equal(opacity(0,y+width/2),0);
    assert.equal(opacity(width/2,y+width-1),0);
    assert.ok(opacity(width/2,y+width/2)>0 && opacity(width/2,y+width/2)<128);
  }
  map.dispose();
  const chairs=Array.from({length:120},(_,i)=>({model_preset:"chair_wood",height_m:.84,
    footprint:box([.5+i%12*.8,.5+Math.floor(i/12)*.75],[.46,.48])}));
  const geo=groundShadowGeometry(hall,layout(...chairs))!;
  assert.equal(geo.groups.length,0);
  assert.ok(geo.index!.count/3>=1200 && geo.index!.count/3<1500);
  geo.dispose();
});
