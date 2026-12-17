import assert from "node:assert/strict";
import test from "node:test";
import { createWorld, isInside, nearestWallDistance } from "../walkthrough/collision.ts";
import { houseRings, houseWalk } from "./house-walk.ts";

const {spots,move}=houseWalk();
const start=(label:string)=>spots.find(s=>s.label===label)!.point;
const near=(actual:number,expected:number)=>assert.ok(Math.abs(actual-expected)<.001,`${actual} ≠ ${expected}`);

test("정원 주택의 모든 출발점은 진행 방향으로 최소 1m를 걸을 수 있다",()=>{
  assert.deepEqual(spots.map(s=>s.label),["거실","주방","2층","정원"]);
  for(const {point,heading} of spots){
    const [outer,...holes]=houseRings(point.level);
    const world=createWorld({polygons:[{outer,holes}]});
    assert.ok(isInside(world,point));
    assert.ok(nearestWallDistance(world,point)>.25);
    const ahead=move(point,{x:Math.cos(heading),y:Math.sin(heading)});
    near(Math.hypot(ahead.x-point.x,ahead.y-point.y),1);
  }
});

test("정원에서 거실로 들어와 계단을 오르고 2층 서재를 거쳐 다시 내려온다",()=>{
  const living=move(start("정원"),{x:0,y:6.26});
  near(living.height,0);
  near(living.y,-1.5);
  const entry=move(living,{x:1.58,y:0});
  const mid=move(entry,{x:0,y:2.59});
  near(mid.height,3.25/2);
  const rail=move(mid,{x:3,y:0});
  assert.ok(rail.x<0);
  near(rail.height,mid.height);
  const landing=move(entry,{x:0,y:4.93});
  assert.equal(landing.level,1);
  near(landing.height,3.25);
  const upstairs=move(landing,{x:3,y:0});
  near(upstairs.x,2.58);
  assert.equal(upstairs.level,1);
  const back=move(move(upstairs,{x:-3,y:0}),{x:0,y:-4.93});
  near(back.x,entry.x);
  near(back.y,entry.y);
  assert.equal(back.level,0);
  near(back.height,0);
});

test("한 프레임에 큰 이동량을 받아도 수영장과 외벽, 가구, 대지 경계를 통과하지 않는다",()=>{
  const deck=move(start("거실"),{x:0,y:-2});
  const pool=move(move(deck,{x:6,y:0}),{x:0,y:-10});
  near(pool.y,-5.3);
  const glass=move(pool,{x:0,y:10});
  near(glass.y,-4.35);
  const cabinet=move(start("주방"),{x:0,y:10});
  near(cabinet.y,2.81);
  const garden=move(start("정원"),{x:0,y:-10});
  near(garden.y,-8.11);
});
