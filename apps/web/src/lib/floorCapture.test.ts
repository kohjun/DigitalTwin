import {test} from "node:test";
import {strict as assert} from "node:assert";
import {ground,align,capturePlan,type Shot} from "./floorCapture.ts";
import type {Point} from "./api";
const cam:Shot={height:1.5,aspect:1,fov:90,roll:0,pitch:0,panorama:false};
const pano={...cam,panorama:true,aspect:2};
const polar=([x,y]:Point):Point=>[50+Math.atan2(x,y)*50/Math.PI,50+Math.atan2(1.5,Math.hypot(x,y))*100/Math.PI];
const trace=(points:Point[],reference?:number)=>capturePlan([pano],[],points.map(p=>({shot:0,uv:polar(p)})),reference);

test("360° 경계가 이음선을 지나도 오목한 평면과 실측 배율을 보존한다",()=>{
  const p:Point[]=[[-2,-2],[2,-2],[2,1],[1,1],[1,3],[-2,3]];
  const a=trace(p), b=trace(p,8);
  assert.equal(a.area,18);assert.equal(b.area,72);
  assert.equal(a.points?.length,6);assert.equal(a.depth,5);
  assert.ok(trace([p[0],p[2],p[1],p[4]]).error);
});
test("일반 카메라의 기울기, 수평선 및 렌즈 범위를 처리한다",()=>{
  assert.equal(ground([50,50],cam),undefined);
  assert.ok(Math.abs(ground([50,50],{...cam,pitch:45})![1]-1.5)<1e-6);
  assert.equal(ground([50,95],{...cam,fov:155}),undefined);
  assert.equal(ground([50,49],pano),undefined);
});
test("촬영 위치와 방향이 다른 사진을 공통 바닥 기준점으로 정렬하고 충돌을 거절한다",()=>{
  const from=[[0,2],[2,2]].map(p=>polar(p as Point)), to=[[1,1],[1,-1]].map(p=>polar(p as Point));
  const result=align([pano,pano],[{from,to}]);
  const [x,y]=result.maps[1]([2,0]);
  assert.ok(Math.abs(x-1)<1e-6 && Math.abs(y-3)<1e-6);
  assert.equal(align([pano,pano],[{from,to:[to[0],to[0]]}]).maps.length,1);
  assert.ok(align([pano,pano],[{from,to:[polar([0,2]),polar([8,2])]}]).issue);
});
