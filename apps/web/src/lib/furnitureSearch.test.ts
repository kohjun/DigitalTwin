import { test } from "node:test";
import { strict as assert } from "node:assert";
import type { Floor, LayoutDoc, LayoutObject, Point } from "./api";
import { findDiningSpots } from "./furnitureSearch.ts";
import { chairClearance } from "./chairClearance.ts";

const plan: LayoutDoc = { schema_version: "1", floor_id: "f", objects: [], zones: [], staff: [], door_states: [], min_aisle_m: 1 };
function room(w: number, h: number): Floor {
  return {
    id: "f", name: "홀", elevation_m: 0, openings: [], columns: [], fixed_objects: [],
    floor_zones: [], overhead_obstructions: [], no_go_zones: [], safety_assets: [],
    spaces: [{ id: "room", name: "홀", kind: "hall", boundary: [[0,0],[w,0],[w,h],[0,h]],
      ceiling_m: 3, clear_height_m: 3, source: "measured" }],
  };
}
const table: Point = [1.8, .8], chair: Point = [.5, .5];
const search = (floor: Floor, doc = plan) => findDiningSpots(doc, floor, 4, table, chair);

test("긴 벽에 맞춰 회전하고 의자 네 개를 각각 45cm 뺄 수 있다", () => {
  for (const [width, depth, turn] of [[2.2, 3.3, 0], [3.3, 2.2, 90]]) {
    const floor = room(width, depth);
    const spot = search(floor)[0];
    assert.equal(spot.rotation, turn);
    assert.equal(spot.chairs.length, 4);
    const item = (id: string, center: Point, rotation_deg: number, size: Point): LayoutObject => ({
      id, type: id === "t" ? "table" : "chair_row", model_preset: id === "t" ? "table_party" : "chair_wood",
      label: id, footprint: { shape: "rect", center, size, rotation_deg }, height_m: .85,
      mount_offset_m: 0, blocks_walking: true, tags: [],
    });
    const objects = [item("t", spot.table, turn, table), ...spot.chairs.map((c, i) => item(String(i), c.center, c.rotation, chair))];
    assert.ok(chairClearance({ ...plan, objects }, floor).every(c => c.status === "clear"));
    assert.ok(spot.margin >= .19 && spot.margin <= .201);
  }
});

test("두 자리 후보는 여유가 큰 순으로 최대 네 가지이며 원본은 유지된다", () => {
  const floor = room(12, 9);
  const before = structuredClone(floor);
  const spots = findDiningSpots(plan, floor, 2, table, chair);
  assert.equal(spots.length, 4);
  assert.deepEqual(spots[0].table, [6, 4.5]);
  assert.equal(spots[0].chairs.length, 2);
  assert.ok(spots.every((v, i) => !i || spots[i-1].margin >= v.margin));
  assert.deepEqual(floor, before);
  assert.deepEqual(findDiningSpots(plan, floor, 2, table, chair), spots);
});

test("오목한 벽의 좁은 돌출부와 층 불일치를 거부한다", () => {
  const floor = room(2.2, 3.3);
  floor.spaces[0].boundary.splice(2, 0, [2.2, 1.5], [.8, 1.5], [.8, 1.51], [2.2, 1.51]);
  assert.deepEqual(search(floor), []);
  assert.deepEqual(search(room(6, 6), { ...plan, floor_id: "other" }), []);
  assert.deepEqual(search(room(2.2, 2.7)), []);
});

test("출입구, 기존 물품, 금지 구역과 지정 통로를 비워둔다", () => {
  const floor = room(2.2, 3.3);
  const path = { id: "p", label: "통로", points: [[0, .3], [2.2, 3]] as Point[] };
  assert.deepEqual(search(floor, { ...plan, aisle_paths: [path] }), []);
  assert.deepEqual(search(floor, { ...plan, objects: [{
    id: "c", type: "table", label: "원탁", footprint: { shape: "circle", center: [1,1], radius_m: .1 },
    height_m: .8, mount_offset_m: 0, blocks_walking: true, tags: [],
  }] }), []);
  assert.deepEqual(search({ ...floor, no_go_zones: [{ id: "z", boundary: [[1,1],[1.2,1],[1.1,1.2]], reason: "점검" }] }), []);
  floor.openings.push({ id: "door", kind: "door", space_id: "room", edge_index: 0, offset_m: .6, width_m: 1,
    height_m: 2.1, roles: [], passable: true, source: "measured" });
  assert.deepEqual(search(floor), []);
});
