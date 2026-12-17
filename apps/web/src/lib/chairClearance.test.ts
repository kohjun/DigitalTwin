import { test } from "node:test";
import { strict as assert } from "node:assert";
import type { Floor, LayoutDoc, LayoutObject, Point } from "./api";
import { chairClearance } from "./chairClearance.ts";

const seat: LayoutObject = {
  id: "c", type: "chair_row", label: "의자", model_preset: "chair_wood", seat_count: 1,
  footprint: { shape: "rect", center: [1, 1], size: [0.5, 0.5], rotation_deg: 0 },
  height_m: 0.85, mount_offset_m: 0, blocks_walking: true, tags: [],
};
function room(boundary: Point[] = [[0,0],[3,0],[3,3],[0,3]]): Floor {
  return {
    id: "f", name: "홀", elevation_m: 0, openings: [], columns: [], fixed_objects: [],
    floor_zones: [], overhead_obstructions: [], no_go_zones: [], safety_assets: [],
    spaces: [{ id: "r", name: "홀", kind: "hall", boundary, ceiling_m: 3, clear_height_m: 3, source: "measured" }],
  };
}
function plan(...objects: LayoutObject[]): LayoutDoc {
  return { schema_version: "1", floor_id: "f", objects, zones: [], staff: [], door_states: [], min_aisle_m: 1 };
}
function near(value: number | null, expected: number) {
  assert.ok(value != null && Math.abs(value - expected) < 1e-6, String(value));
}

test("등받이 방향으로만 계산하고 목표 거리에서 멈춘다", () => {
  const table = { ...seat, id: "t", type: "table", footprint: { shape: "circle" as const, center: [1,0.5] as Point, radius_m: 0.25 } };
  const [result] = chairClearance(plan(seat, table), room());
  assert.equal(result.status, "clear");
  assert.equal(result.availableM, 0.45);
  assert.equal(chairClearance(plan(seat), room(), 0.75)[0].status, "clear");
});

test("90도 회전한 의자는 도면의 왼쪽 경계까지 계산한다", () => {
  const rotated: LayoutObject = { ...seat, footprint: { shape: "rect", center: [0.45,1], size: [0.5,0.5], rotation_deg: 90 } };
  const [result] = chairClearance(plan(rotated), room());
  assert.equal(result.status, "blocked");
  near(result.availableM, 0.2);
});

test("의자 중심선 밖의 둥근 가구와 모서리 사이 거리도 잰다", () => {
  const table: LayoutObject = { ...seat, id: "t", type: "table", footprint: { shape: "circle", center: [1.4,1.6], radius_m: 0.25 } };
  const [result] = chairClearance(plan(seat, table), room());
  assert.equal(result.blockerId, "t");
  near(result.availableM, 0.15);
});

test("오목한 벽과 의자 너비 안의 얇은 기둥을 놓치지 않는다", () => {
  const floor = room([[0,0],[3,0],[3,3],[1.3,3],[1.3,1.55],[1.2,1.55],[1.2,3],[0,3]]);
  near(chairClearance(plan(seat), floor)[0].availableM, 0.3);
  floor.columns.push({ id: "pillar", source: "observed", footprint: { shape: "polygon", points: [[0.8,1.35],[0.86,1.4],[0.8,1.42]] } });
  near(chairClearance(plan(seat), floor)[0].availableM, 0.1);
});

test("빈 도면과 방향 미상 모델, 단차는 통과로 판정하지 않는다", () => {
  assert.equal(chairClearance(plan(seat), null)[0].status, "unknown");
  assert.equal(chairClearance(plan({ ...seat, model_preset: "chair_row" }), room())[0].status, "unknown");
  const floor = room();
  floor.floor_zones.push({ id: "z", kind: "stage", boundary: [[0,1.5],[2,1.5],[2,2],[0,2]], level_m: 0.15, walkable: true, source: "measured" });
  assert.equal(chairClearance(plan(seat), floor)[0].status, "unknown");
});
