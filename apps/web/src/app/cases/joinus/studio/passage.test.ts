import assert from "node:assert/strict";
import test from "node:test";
import type { CollisionDoc } from "../../../../components/walkthrough/collision.ts";
import { passages } from "./passage.ts";
import { routes } from "./session.ts";
import type { Furniture } from "./studioLayout.ts";

const floor: CollisionDoc = { polygons: [{ outer: [[0,0],[24,0],[24,21],[0,21]] }] };
const partition = (id: string, from: number, to: number): Furniture => ({
  id, name: id, x: 15.125, y: (from+to)/2, width: to-from, depth: .03, angle: 90,
});
function gateway(width: number) {
  return [partition("south", 0, 2.5-width/2), partition("north", 2.5+width/2, 21)];
}

test("입구와 목적지는 리허설과 같으며 회전 가구 사이의 실제 병목을 찾는다", () => {
  const items = gateway(1);
  const result = passages(floor, items);
  assert.deepEqual(result.map(p => p.label), routes(floor, items).map(p => p.label));
  assert.equal(result.length, 5);
  for (const p of result) {
    assert.equal(p.width, 1);
    assert.ok(p.point && p.point.x > 15 && p.point.x < 15.25);
    assert.equal(p.point.y, 2.5);
  }
});

test("최소 보행 지름 70cm 미만의 틈은 격자 사이에 있어도 통과할 수 없다", () => {
  assert.ok(passages(floor, gateway(.70)).every(p => p.width === .70));
  assert.ok(passages(floor, gateway(.69)).every(p => p.width === 0 && p.point === null));
  assert.ok(passages(floor, gateway(.859)).every(p => p.width === .85));
});

test("가까운 좁은 틈보다 우회하는 넓은 통로를 선택한다", () => {
  const items = [partition("south",0,2), partition("middle",3,7), partition("north",9,21)];
  const result = passages(floor,items);
  assert.ok(result.every(p => p.width === 2 && p.point?.y === 8));
});

test("고정 벽체와 가구를 함께 계산하고 막힌 입구를 처리한다", () => {
  const withWall: CollisionDoc = { polygons: [{ ...floor.polygons[0],
    holes: [[[15,3],[15.2,3],[15.2,20.9],[15,20.9]]] }] };
  assert.ok(passages(withWall,[partition("south",0,2)]).every(p => p.width === 1));
  const block = { ...partition("entry",0,4), x:18.5, depth:3 };
  assert.ok(passages(floor,[block]).every(p => p.width === 0 && p.point === null));
  assert.ok(passages({polygons:[]},[]).every(p => p.width === 0 && p.point === null));
});

test("가구로 목적지만 막으면 다른 목적지의 연결은 유지된다", () => {
  const items = [{ ...partition("bar",5.5,8.5), x:13.5, depth:3 }];
  const result = passages(floor,items);
  assert.deepEqual(result.map(p => !!p.width), routes(floor,items).map(r => r.path.length > 0));
  assert.deepEqual(result.filter(p => !p.width).map(p => p.label), ["바"]);
});
