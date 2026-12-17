import { test } from "node:test";
import { strict as assert } from "node:assert";
import { cornersOf, projectWall, type Corners } from "./wallProjection.ts";

test("프레임 밖의 바닥과 카메라 뒤 길이를 포함해 방 깊이를 복원한다",()=>{
  const corners=cornersOf({left:25,right:75,top:25,bottom:75,near:97});
  assert.deepEqual(projectWall(corners,8,2,90,.7),{width_m:8,depth_m:8.7,ceiling_m:4});
});

test("카메라가 좌우로 비스듬하거나 아래로 기울어도 벽의 수직 거리와 높이를 복원한다",()=>{
  for(const yaw of [-.19,0,.22]) for(const pitch of [-.09,0,.12]) {
    const corners = [[-2,-1.7],[3,-1.7],[3,1.5],[-2,1.5]].map(([x,y])=>{
      const u=x*Math.cos(yaw)-7*Math.sin(yaw), z=7*Math.cos(yaw)+x*Math.sin(yaw);
      const v=y*Math.cos(pitch)-z*Math.sin(pitch), w=z*Math.cos(pitch)+y*Math.sin(pitch);
      return [50+50*u/w,50+50*v/w*16/9];
    }) as Corners;
    assert.deepEqual(projectWall(corners,5,16/9,90,1),{width_m:5,depth_m:8,ceiling_m:3.2});
  }
});

test("모서리가 교차하거나 입력 치수가 잘못되면 저장할 수 없다",()=>{
  const corners:Corners=[[15,10],[70,15],[15,65],[70,65]];
  assert.equal(projectWall(corners,9,1.78,87,0),undefined);
  assert.equal(projectWall(cornersOf({left:22,right:71,top:13,bottom:80,near:99}),9,1.78,87,-1),undefined);
});
