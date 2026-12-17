import assert from "node:assert/strict";
import test from "node:test";
import type { LayoutDoc, Opening, Space } from "./api";
import { doorIsOpen } from "./doors.ts";
import { photoWindowFrames, pointAlongBearing, ringProblem } from "./plan-geometry.ts";

test("거리·방향으로 양수·음수 좌표에서 밀리미터 단위의 다음 꼭짓점을 구합니다", () => {
  assert.deepEqual(pointAlongBearing([8, 4], 2.828, 135), [6, 6]);
  assert.deepEqual(pointAlongBearing([-3, 2], 1.015, -90), [-3, .985]);
});

test("오목한 외곽선과 같은 방향으로 이어진 벽을 허용합니다", () => {
  assert.equal(ringProblem([[0,0],[2,0],[5,0],[5,3],[3,3],[3,5],[0,5]]), null);
});

test("교차, 되짚는 변, 닫는 변 위의 중간 꼭짓점과 중복 좌표는 거부합니다", () => {
  assert.match(ringProblem([[0,0],[5,3],[0,3],[5,0]])!, /1번 변과 3번 변/);
  assert.match(ringProblem([[0,0],[5,0],[3,0],[3,4]])!, /겹칩니다/);
  assert.ok(ringProblem([[0,0],[4,0],[0,2],[4,4],[0,4]]));
  assert.ok(ringProblem([[0,0],[4,0],[4,4],[4,0]]));
});

const room: Space = {
  id: "shop", name: "매장", kind: "hall", boundary: [[0, 0], [8, 0], [8, 5], [0, 5]],
  ceiling_m: 3, clear_height_m: 3, source: "estimated",
};
const pane: Opening = {
  id: "w", kind: "window", space_id: room.id, edge_index: 1, offset_m: 1, width_m: 2, height_m: 1.6,
  sill_m: .75, passable: false, roles: [], source: "estimated", photo_candidate: true,
};

test("사진 속 옆벽과 뒷벽 창의 방향, 창턱, 중심을 GLB 외벽에 맞춥니다", () => {
  const frames = photoWindowFrames({ spaces: [room], openings: [pane, { ...pane, edge_index: 2 }] });
  assert.deepEqual(frames, [
    { x: 8.1, y: 2, yaw: Math.PI / 2, width: 2, height: 1.6, base: .75, ceiling: 3 },
    { x: 6, y: 5.1, yaw: Math.PI, width: 2, height: 1.6, base: .75, ceiling: 3 },
  ]);
});

test("DXF 창틀은 사용자가 확인한 벽 두께의 중앙에 놓고 통행 가능한 개구부를 막지 않는다",()=>{
  const glass={...pane,source:"drawing" as const,photo_candidate:false};
  const frames=photoWindowFrames({spaces:[room],wall_thickness_m:.32,openings:[glass,{...glass,passable:true}]},true);
  assert.equal(frames.length,1);
  assert.equal(frames[0].x,8.16);
});

test("편집용 앞벽만 낮추면 해당 창틀도 숨기고 평면과 걷기에서는 다시 표시한다", () => {
  const front = { ...pane, edge_index: 0, photo_candidate: false, source: "drawing" as const };
  const floor = { spaces: [room], wall_thickness_m: .32, openings: [front, pane, { ...pane, edge_index: 2 }] };
  const full = photoWindowFrames(floor, true);
  assert.equal(full.length, 3);
  assert.deepEqual(photoWindowFrames(floor, true, 0), full.slice(1));
  assert.deepEqual(photoWindowFrames(floor, true), full);
});

test("다른 출처의 개구부, 잘못된 위치와 벽을 넘는 창은 추정 창틀에서 제외합니다", () => {
  assert.deepEqual(photoWindowFrames({ spaces: [room], openings: [
    { ...pane, photo_candidate: false }, { ...pane, kind: "door" }, { ...pane, space_id: "other" },
    { ...pane, edge_index: 4 }, { ...pane, offset_m: 4 }, { ...pane, sill_m: 1.41 },
  ] }), []);
});

test("사진 속 문 후보는 열림 설정이 남아 있어도 통행으로 표시하지 않습니다", () => {
  const doc: LayoutDoc = {
    schema_version: "1", objects: [], zones: [], staff: [], min_aisle_m: 1,
    door_states: [{ opening_id: "d", passable: true }],
  };
  const door: Opening = { ...pane, id: "d", kind: "door", sill_m: 0 };
  assert.equal(doorIsOpen(door, doc), false);
  assert.equal(doorIsOpen({ ...door, photo_candidate: false }, doc), true);
});
