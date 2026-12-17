import test from "node:test";
import assert from "node:assert/strict";
import { arrivalLoad } from "./arrivalLoad.ts";

test("접수 중인 사람을 대기 인원에 포함하지 않고 도착 시간을 분 단위로 맞춘다",()=>{
  assert.deepEqual(arrivalLoad({guests:1,interval:1,seats:0,desks:1}),{peak:0,minutes:1});
  assert.deepEqual(arrivalLoad({guests:4,interval:1,seats:4,desks:2}),{peak:1,minutes:1});
  assert.deepEqual(arrivalLoad({guests:4,interval:1,seats:4,desks:3}),{peak:0,minutes:1});
  assert.deepEqual(arrivalLoad({guests:64,interval:2,seats:64}),{peak:52,minutes:3});
});
test("접수 창구를 늘리거나 입장 간격을 넓히면 예상 대기가 감소한다",()=>{
  const c={guests:200,interval:1,seats:0,desks:1};
  assert.ok(arrivalLoad(c).peak>arrivalLoad({...c,desks:3}).peak);
  assert.ok(arrivalLoad(c).peak>arrivalLoad({...c,interval:10}).peak);
});
