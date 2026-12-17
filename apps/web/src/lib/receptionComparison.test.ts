import { test } from "node:test";
import { strict as assert } from "node:assert";
import { compareReception, trials } from "./receptionComparison.ts";

const plan = { guests: 60, minutes: 10, desks: 1, service: 30, target: 120, patience: 0 };

test("한 명이면 두 안 모두 줄과 포기 없이 접수된다", () => {
  const pair = compareReception({ ...plan, guests: 1 }, "minutes", 20);
  assert.deepEqual(pair.current, { wait: 0, low: 0, high: 0, peak: 0, abandoned: 0, met: trials });
  assert.deepEqual(pair.changed, pair.current);
  assert.equal(pair.staffDelta, 0);
});

test("같은 손님 표본으로 비교하고 두 안을 바꿔도 각 결과가 같다", () => {
  const pair = compareReception(plan, "desks", 2);
  assert.deepEqual(compareReception(plan, "desks", 2), pair);
  assert.deepEqual(compareReception({ ...plan, desks: 2 }, "desks", 1).current, pair.changed);
  assert.equal(pair.staffDelta, 1);
  assert.ok(pair.changed.wait < pair.current.wait);
  assert.ok(pair.changed.peak <= pair.current.peak);
  assert.equal(pair.changed.abandoned, 0);
  assert.ok(compareReception(plan, "minutes", 30).changed.wait < pair.current.wait);
});

test("포기 시간 이후 접수는 제외하며 대기인원과 창구를 구분한다", () => {
  const pair = compareReception({ ...plan, guests: 32, service: 1500, minutes: 1, patience: 5 }, "desks", 32);
  assert.ok(pair.current.abandoned > 0 && pair.current.abandoned <= 31);
  assert.ok(pair.current.high <= 5 && pair.current.peak < 32);
  assert.equal(pair.changed.abandoned, 0);
  assert.equal(pair.changed.peak, 0);
});

test("잘못된 입력과 기존과 동일한 비교 조건을 거부한다", () => {
  for (const guests of [0, -1, NaN, Infinity, 2001, 12.1]) {
    assert.throws(() => compareReception({ ...plan, guests }, "minutes", 2), RangeError);
  }
  for (const count of [0, 1, 33]) assert.throws(() => compareReception(plan, "desks", count), RangeError);
});
