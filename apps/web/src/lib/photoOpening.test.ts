import { test } from "node:test";
import { strict as assert } from "node:assert";
import type { Point } from "./api";
import type { Shot } from "./floorCapture.ts";
import { photoOpening } from "./photoOpening.ts";

const cam:Shot={height:1.5,aspect:1,fov:90,roll:0,pitch:0,panorama:false};
const pano={...cam,panorama:true,aspect:2};
const room:Point[]=[[0,0],[6,0],[6,6],[0,6]];
const polar=(x:number,y:number,h:number):Point=>[
  50+Math.atan2(x,y)*50/Math.PI,50+Math.atan2(1.5-h,Math.hypot(x,y))*100/Math.PI,
];

test("일반 사진의 대각선과 기준 길이로 문 위치를 벽 시작점부터 복원한다",()=>{
  // Camera height 1.5 * 1.2 = 1.8, wall 3 metres away, runs from right to left.
  const marks:[Point,Point]=[[40,80],[60,45]];
  const door={kind:"door",edge_index:2,offset_m:2.4,width_m:1.2,height_m:2.1,sill_m:0};
  assert.deepEqual(photoOpening(cam,room,[3,3],1.2,marks,"door"),door);
  assert.deepEqual(photoOpening(cam,room,[3,3],1.2,[marks[1],marks[0]],"door"),door);
});

test("360° 이음선을 지나는 창문의 너비와 바닥에서의 높이를 구한다",()=>{
  const marks:[Point,Point]=[polar(-1,-3,.9),polar(1,-3,2.2)];
  assert.deepEqual(photoOpening(pano,room,[3,3],1,marks,"window"),
    {kind:"window",edge_index:0,offset_m:2,width_m:2,height_m:1.3,sill_m:.9});
  assert.equal(photoOpening(pano,room,[3,3],1,marks,"door"),undefined);
});

test("오목한 평면에서 가장 가까운 벽만 쓰고 서로 다른 벽의 점을 거절한다",()=>{
  const ring:Point[]=[[0,0],[7,0],[7,7],[4,7],[4,3],[2,3],[2,7],[0,7]];
  const start=polar(-.6,2,.5);
  assert.deepEqual(photoOpening(pano,ring,[3,1],1,[start,polar(.8,2,2)],"window"),
    {kind:"window",edge_index:4,offset_m:.2,width_m:1.4,height_m:1.5,sill_m:.5});
  assert.equal(photoOpening(pano,ring,[3,1],1,[start,polar(4,1,2)],"window"),undefined);
});

test("천정 수직선, 영점 길이와 화면 범위 초과를 거절한다",()=>{
  for(const point of [[50,0],[50,100],[101,50],[NaN,50],[50,60]] as Point[]){
    assert.equal(photoOpening(pano,room,[3,3],1,[point,[50,60]],"window"),undefined);
  }
});
