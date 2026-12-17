import assert from "node:assert/strict";
import test from "node:test";
import { advance, goToSpot, startWalking, turn, type WalkMap } from "./walk-map.ts";

const floor: WalkMap = {
  spots:[
    {label:"입구",point:{x:0,y:0,height:0,level:0},heading:Math.PI/2},
    {label:"주방",point:{x:3,y:-1,height:0,level:0},heading:0},
  ],
  move: (p,d)=>({...p,x:p.x+d.x,y:p.y+d.y}),
};

test("이동 입력은 시선 방향을 따르고, 대각선이나 복합 입력에서도 같은 속도를 유지한다",()=>{
  const walk=startWalking(floor)!;
  assert.equal(advance(walk,.016,0,0,0),false);
  for(let frame=0;frame<60;frame++)advance(walk,1/60,1,0,0);
  assert.ok(Math.abs(walk.point.y-1.65)<1e-6);
  goToSpot(walk,floor.spots[0]);
  walk.touch.set(1,"right");
  for(let frame=0;frame<30;frame++)advance(walk,1/30,1,0,0);
  assert.ok(walk.point.x>1 && walk.point.y>1);
  assert.ok(Math.abs(Math.hypot(walk.point.x,walk.point.y)-1.65)<1e-6);
  assert.deepEqual(floor.spots[0].point,{x:0,y:0,height:0,level:0});
});

test("드래그 후에도 시야가 뒤집히지 않고 위치 전환 시 이동 입력을 비운다",()=>{
  const walk=startWalking(floor)!;
  let updates=0;
  walk.refreshMap=()=>updates++;
  turn(walk,Math.PI/2,-50);
  assert.equal(walk.heading,0);
  assert.ok(walk.pitch>0 && walk.pitch<Math.PI/2);
  walk.touch.set(4,"forward");
  advance(walk,20,0,0,0);
  assert.ok(walk.point.x>0 && walk.point.x<.12);
  goToSpot(walk,floor.spots[1]);
  assert.equal(walk.touch.size,0);
  assert.equal(walk.point.x,3);
  assert.equal(updates,3);
});

test("설 수 있는 위치가 없는 도면은 1인칭 진입을 생략한다",()=>{
  assert.equal(startWalking({...floor,spots:[]}),undefined);
});
