import test from "node:test";
import assert from "node:assert/strict";
import { closestGap, formatGap } from "./furnitureDistance.ts";
import { rectShape, type GuideShape, type XY } from "./furnitureGuides.ts";

const square = (id: string, x: number, y: number) => rectShape(id, [x, y], 2, 2, 0);
const circle = (id: string, center: XY, radius: number): GuideShape => ({ id, points: [center], radius });
const box = square("a", 0, 0);
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-8, `${a} != ${b}`);
function check(a: GuideShape, b: GuideShape, d: number, overlap = false) {
  for (const [source, target] of [[a, b], [b, a]]) {
    const gap = closestGap([source], [target])!;
    assert.equal(gap.overlap, overlap);
    near(gap.distance, d);
    near(Math.hypot(gap.from[0] - gap.to[0], gap.from[1] - gap.to[1]), d);
  }
}

test("폭이 겹치는 두 평행면의 중간에 거리선을 놓는다", () => {
  const gap = closestGap([box], [square("b", 2.035, .6)])!;
  near(gap.from[0], 1);
  near(gap.from[1], .3);
  near(gap.to[0], 1.035);
  near(gap.to[1], .3);
  near(gap.distance, .035);
});

test("대각선과 회전한 가구는 실제 외곽을 기준으로 잰다", () => {
  check(box, square("b", 5, 6), 5);
  check(box, rectShape("b", [3, 0], 2, 2, 45), 2 - Math.SQRT2);
  for (const angle of [15, 36, 90, 135, -12.3]) {
    const radians = angle * Math.PI / 180;
    const a = rectShape("a", [0, 0], 4, 2, angle);
    const b = rectShape("b", [-2.05 * Math.sin(radians), 2.05 * Math.cos(radians)], 4, 2, angle);
    check(a, b, .05);
  }
});

test("점 또는 변의 접촉과 겹침·포함·교차를 구분한다", () => {
  check(box, square("b", 2, 2), 0);
  check(box, square("b", 2, 0), 0);
  check(box, square("b", 1.999, 0), 0, true);
  check(box, { id: "b", points: [...box.points].reverse() }, 0, true);
  check(box, rectShape("b", [0, 0], .4, .4, 10), 0, true);
  check(box, rectShape("b", [0, 0], 4, .4, 0), 0, true);
  check(box, { id: "b", points: [[0, -1], [1, 0], [0, 1], [-1, 0]] }, 0, true);
});

test("오목한 가구의 빈 부분과 실제 외곽을 구분한다", () => {
  const elbow: GuideShape = { id: "elbow", points: [[0,0],[4,0],[4,1],[1,1],[1,4],[0,4]] };
  check(elbow, square("b", 2.5, 2.5), .5);
  check(elbow, square("b", 2, 2), 0);
  check(elbow, square("b", 2, 1.999), 0, true);
  check(elbow, circle("c", [2, 2], .8), .2);
});

test("원형은 중심 사이 거리에서 반지름을 제외한다", () => {
  const round = circle("r", [0, 0], 1);
  check(round, circle("s", [3,4], 2), 2);
  check(round, circle("s", [2,0], 1), 0);
  check(round, circle("s", [0,0], .25), 0, true);
  check(box, circle("s", [4,5], 2), 3);
  check(box, circle("s", [2,0], 1), 0);
  check(box, circle("s", [0,0], .1), 0, true);
});

test("다중 선택끼리는 제외하고 맞닿은 가구보다 겹친 가구를 먼저 알린다", () => {
  const b = square("b", 2.1, 0);
  assert.equal(closestGap([], [box]), undefined);
  assert.equal(closestGap([box, b], [box, b]), undefined);
  const gap = closestGap([box, b], [box, b, square("far", 6, 0), square("near", 5, 0)])!;
  assert.equal(gap.movingId, "b");
  assert.equal(gap.fixedId, "near");
  near(gap.distance, .9);
  assert.equal(closestGap([box], [square("touch", 2, 0), square("overlap", 1, 0)])!.fixedId, "overlap");
});

test("미터 단위 값을 밀리미터까지 표시하고 불필요한 소수점은 뺀다", () => {
  assert.equal(formatGap(.0004), "< 1 mm");
  assert.equal(formatGap(1.4674999999999985), "1.468 m");
  assert.deepEqual([0, .001, .106, .7, .999, 1, 1.001, 2.2, 10].map(formatGap),
    ["0 cm", "0.1 cm", "10.6 cm", "70 cm", "99.9 cm", "1 m", "1.001 m", "2.2 m", "10 m"]);
});
