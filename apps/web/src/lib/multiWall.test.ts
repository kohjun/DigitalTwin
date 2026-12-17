import { test } from "node:test";
import { strict as assert } from "node:assert";
import { fuseWalls } from "./multiWall.ts";
import type { Corners } from "./wallProjection.ts";

// Independently project a 6 x 8 x 3.5 m room into tilted cameras.
function shot(x: number, behind=0, angle=88, yaw=0, pitch=0) {
  const aspect=16/9, z=8-behind, f=50/Math.tan(angle*Math.PI/360);
  const points = [[-x,-2],[6-x,-2],[6-x,1.5],[-x,1.5]].map(([a,b])=>{
    const u=a*Math.cos(yaw)-z*Math.sin(yaw), w=z*Math.cos(yaw)+a*Math.sin(yaw);
    const v=b*Math.cos(pitch)-w*Math.sin(pitch), d=w*Math.cos(pitch)+b*Math.sin(pitch);
    return [50+f*u/d,50+f*aspect*v/d];
  }) as Corners;
  return {points,angle,aspect,behind};
}
const room = {width_m:6,depth_m:8,ceiling_m:3.5};

test("공통 벽으로 화각과 기울기가 다른 카메라 위치 및 방 치수를 맞춘다",()=>{
  const views=[shot(1,.2,87,.18,-.1),shot(4.8,1.2,85,-.22,.06),shot(3)];
  const result=fuseWalls(views,6);
  assert.deepEqual(result.size,room);
  assert.deepEqual(result.excluded,[]);
  assert.equal(result.spread,0);
  result.poses.forEach((p,i)=>{
    assert.ok(p && Math.abs(p.x-[1,4.8,3][i])<.001 && Math.abs(p.y-1.5)<.001);
    assert.ok(Math.abs(p.distance+views[i].behind-8)<.001);
  });
});

test("잘못된 모서리와 중복 프레임, 잘못 입력한 후방 거리를 제외한다",()=>{
  const bad=shot(3);
  bad.points[2]=bad.points[0];
  const result=fuseWalls([shot(1),bad,shot(1.01),shot(2),{...shot(4),behind:4}],6);
  assert.deepEqual(result.size,room);
  assert.deepEqual(result.excluded,[1,2,4]);
  assert.equal(result.poses[1],undefined);
});

test("입력 부족, 중복 위치, 모순된 두 관측값에는 복원 결과를 제공하지 않는다",()=>{
  for (const views of [[],[shot(1)],[shot(1),shot(1,0,80,.2)], [shot(2),{...shot(2),angle:90}],
    [shot(1),{...shot(3),behind:3}],[shot(1),{...shot(3),angle:NaN}]]) {
    const result=fuseWalls(views,6);
    assert.equal(result.size,undefined);
    assert.ok(result.issue);
  }
  assert.equal(fuseWalls([shot(2),shot(4)],0).size,undefined);
});

test("모서리에 작은 오차가 있어도 공동 추정이 안정적이고 입력 순서에 불변이다",()=>{
  const views=[shot(1,.1,87,.15),shot(4,1,90,-.15),shot(3)];
  views[0].points[0][1]+=.18;
  views[1].points[2][0]-=.24;
  views[2].points[1][1]-=.1;
  const result=fuseWalls(views,6);
  assert.ok(result.size && Math.abs(result.size.depth_m-8)<.08 && Math.abs(result.size.ceiling_m-3.5)<.06);
  assert.ok(result.spread>0);
  assert.deepEqual(fuseWalls(views.reverse(),6).size,result.size);
});
