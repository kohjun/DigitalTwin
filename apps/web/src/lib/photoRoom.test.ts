import { test } from "node:test";
import { strict as assert } from "node:assert";
import { measuredEnvelope, wallDraft } from "./photoRoom.ts";

test("뒤쪽 벽 폭과 수평 화각으로 보이는 바닥과 높이를 복원한다", () => {
  const edges = {left:25,right:75,top:25,bottom:75,near:100};
  assert.deepEqual(measuredEnvelope(edges, 8, 2, 90), { width_m:8, depth_m:4, ceiling_m:4 });
  assert.equal(measuredEnvelope({...edges, near:70},8,2,90), undefined);
  assert.equal(measuredEnvelope(edges,0,2,90), undefined);
  assert.equal(measuredEnvelope(edges,8,2,0), undefined);
});

test("먼 벽을 감싼 네 방향의 깊이 변화를 찾는다", () => {
  const grid = Array.from({length:72}, (_, y) => Array.from({length:96}, (_,x) =>
    x<=24 || x>=72 || y<=18 || y>=54 ? .9 : .1));
  assert.deepEqual(wallDraft(grid), {left:25, right:75, top:25, bottom:75, near:97});
});

test("의자와 펜던트가 가린 경계도 배경의 깊이 경사로 찾는다", () => {
  const grid = Array.from({length:72}, (_, y) => Array.from({length:96}, (_, x) => {
    const chair = y >= 39 && ((x > 16 && x < 40) || (x > 54 && x < 80));
    const lamp = x >= 30 && x < 39 && y < 25;
    return chair || lamp ? .85 : .12 + .02 * Math.max(0, 18 - x, x - 76, 16 - y, y - 46);
  }));
  const guess = wallDraft(grid);
  assert.ok(Math.abs(guess.left - 19) < 1 && Math.abs(guess.right - 80) < 1);
  assert.ok(Math.abs(guess.top - 23) < 1 && Math.abs(guess.bottom - 65) < 1);
});

test("사진 속 가까운 긴 이음선만 사용하고 멀리 떨어진 무늬는 무시한다", () => {
  const grid = Array.from({length:72}, (_, y) => Array.from({length:96}, (_,x) =>
    x<=24 || x>=72 || y<=18 || y>=54 ? .9 : .1));
  const data = new Uint8ClampedArray(200 * 200 * 4);
  for (let y = 0; y < 200; y++) {
    for (let x = 53; x < 130; x++) data.fill(180, 4*(200*y+x), 4*(200*y+x+1));
  }
  assert.deepEqual(wallDraft(grid, { data, width: 200, height: 200 }),
    {left:26.5, right:75, top:25, bottom:75, near:97});
});

test("정보가 부족한 프레임은 수동 조정 가능한 초안을 유지한다", () => {
  const fallback = { left:24, right:76, top:26, bottom:70, near:97 };
  assert.deepEqual(wallDraft([]), fallback);
  assert.deepEqual(wallDraft(Array.from({length:72}, () => Array(96).fill(.2))), fallback);
});

test("다중 시점에서 화면 가장자리의 옅은 세로 이음선을 복구한다",()=>{
  const grid=Array.from({length:72},()=>Array(96).fill(.2));
  const data=new Uint8ClampedArray(300*200*4).fill(188);
  for(let y=0;y<200;y++) data.fill(182,y*1200,y*1200+4*21);
  const result=wallDraft(grid,{data,width:300,height:200},true);
  assert.ok(Math.abs(result.left-7)<.6);
  assert.equal(result.right,76);
});

test("테이블이 가린 바닥은 가구 사이로 보이는 희미한 선에 맞춘다", () => {
  const data = new Uint8ClampedArray(200 * 200 * 4);
  const grid = Array.from({length:72}, (_, y) => Array.from({length:96}, (_, x) =>
    y > 37 && (x < 42 || x > 53) ? .95 : .12 + .02 * Math.max(0, 18 - x, x - 76, 16 - y, y - 46)));
  for (let y = 0; y < 200; y++) {
    for (let x = 0; x < 200; x++) {
      const shade = x < 85 || x > 115 ? (y < 129 ? 20 : 210) : (y < 132 ? 120 : 128);
      data.fill(shade, 4*(200*y+x), 4*(200*y+x+1));
    }
  }
  assert.equal(wallDraft(grid, { data, width: 200, height: 200 }).bottom, 66);
});
