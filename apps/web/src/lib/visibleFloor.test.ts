import { strict as assert } from "node:assert";
import { test } from "node:test";
import { visibleFloor } from "./visibleFloor.ts";

function grid(value:(x:number,y:number)=>number) {
  return Array.from({length:72},(_,y)=>Array.from({length:96},(_,x)=>value(x,y)));
}
const plane=(x:number,y:number)=>.13+.024*Math.max(0,y-42)+.0006*x;

test("기울어진 바닥을 화면 하단에서 잘라 시계방향으로 제안한다",()=>{
  const points=visibleFloor(grid(plane));
  assert.equal(points.length,4);
  assert.ok(points.every(([x,y])=>x>0 && x<100 && y>54 && y<99));
  assert.ok(points[0][1]>=58 && points[0][1]<67 && points[2][1]>94);
  const area=points.reduce((s,[x,y],i)=>{
    const [u,v]=points[(i+1)%points.length];return s+x*v-u*y;
  },0);
  assert.ok(area>0);
});

test("가구 뒤의 바닥을 잇지 않고 보이는 경계만 따라간다",()=>{
  const points=visibleFloor(grid((x,y)=>x>36&&x<56&&y<58?.92:plane(x,y)));
  assert.ok(points.length>=6&&points.length<=12);
  assert.ok(points.some(([x,y])=>x>35&&x<62&&y>=80&&y<95));
  assert.ok(points[0][1]<70&&points.at(-3)![1]<70);
});

test("하단까지 가려진 부분으로 분리된 경우 한 쪽만 남긴다",()=>{
  const points=visibleFloor(grid((x,y)=>x>=25&&x<=38?.94:plane(x,y)));
  assert.ok(points.length>=4 && points.every(([x])=>x>39));
});

test("평탄한 깊이, 수직 벽, 불연속 잡음과 손상된 데이터는 제안을 중지한다",()=>{
  for(const invalid of [[],[[.2]],grid(()=>.3),grid(x=>x/96),grid((x,y)=>(x+y)%2),
    grid((x,y)=>x===0&&y===2?NaN:plane(x,y)),[...grid(plane),[]]]) {
    assert.deepEqual(visibleFloor(invalid),[]);
  }
});
