import { strict as assert } from "node:assert";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { buildingNavigation, buildingSurface, createWorld, DEFAULT_RADIUS, floorLevelAt, isInside, moveCircle, nearestWallDistance, pickFloorSurface, teleport, type CollisionDoc, type Ring } from "./collision.ts";
import type { BuildingTour } from "@/lib/api";
import { surveyFootprintLevel } from "../../lib/survey-terrain.ts";
import { previewStart, screenViewpoint } from "./collision.ts";

test("입구 없는 방에서 가구와 거리를 두고 시작하며 막힌 자리를 피한다", () => {
  const world = createWorld({ polygons: [{ outer: box(0,0,8,6), holes: [box(0,0,1.5,6), box(3,2,5,4)] }] });
  const view = previewStart(world, { center: [4,3], size: [8,6] }, { x:4, y:3 });
  assert.ok(view);
  const [x, y] = view.pos;
  assert.ok(x > 1.5 && nearestWallDistance(world,{x,y}) >= .5 && view.pitch_deg < 0);
  near(view.heading_deg, Math.atan2(3-y,4-x)*180/Math.PI);
  assert.equal(previewStart(createWorld({ polygons: [{outer:box(0,0,1,1)}] }),
    {center:[.5,.5],size:[1,1]}, {x:.5,y:.5}), undefined);
});

const R = DEFAULT_RADIUS;
const near = (actual: number, expected: number, tol = 1e-3) => assert.ok(Math.abs(actual - expected) <= tol, `${actual} ≉ ${expected} (±${tol})`);

const box = (x0: number, y0: number, x1: number, y1: number): Ring => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

test("짧은 층간 통로는 프레임 사이에 양끝을 지나도 올바른 층에 도착한다", () => {
  const floor = (id: string, elevation_m: number): BuildingTour["floors"][number] => ({
    id, name: id, elevation_m, layout: { schema_version: "1.0", objects: [], zones: [], staff: [], door_states: [], min_aisle_m: 1 },
    walk: { schema_version: "1.0", polygons: [{outer: box(-2,-2,2,2), holes: []}], segment_count: 4, area_m2: 16,
      walkable_area_m2: 16, bounds: { min: [-2,-2], max: [2,2] }, spawn: null, geometry_sha256: "test" }
  });
  const navigation = buildingNavigation({ floors: [floor("deck", -.4), floor("hall", -.25)], flights: [
    { link: { id: "ramp", kind: "ramp", source: "drawing", from_floor: "deck", to_floor: "hall", width_m: 1.2,
      from_pos: [0,0], to_pos: [.3,0] }, run_m: .3, treads: 1, rise_from_m: -.4, rise_to_m: -.25 }
  ]});
  const p = (x: number, y = 0) => ({ x, y });
  const middle = buildingSurface(navigation, "deck", p(.15));
  assert.equal(middle.passage, "ramp");
  near(middle.height, -.325);
  assert.deepEqual(buildingSurface(navigation, "deck", p(.4), p(-.1)), { floorId: "hall", height: -.25, passage: null });
  assert.deepEqual(buildingSurface(navigation, "hall", p(-.1), p(.4)), { floorId: "deck", height: -.4, passage: null });
  assert.equal(buildingSurface(navigation, "hall", p(-.1,1), p(.4,1)).floorId, "hall");
});

test("측량 능선 양쪽에서 보행·포인터·회전 가구·원형 가구가 같은 지형을 따른다", () => {
  const survey = {points:[[0,0,0],[2,0,0],[2,2,0],[0,2,0],[1,1,1]], faces:[[0,1,4],[1,2,4],[2,3,4],[3,0,4]]};
  const terrain = {boundary:box(0,0,2,2),level_m:0,survey};
  near(floorLevelAt([terrain],{x:.8,y:.5}),.5);
  near(floorLevelAt([terrain],{x:1,y:1}),1);
  near(surveyFootprintLevel(survey,[.5,.5],[.4,.4],0,true),.5+.2/Math.sqrt(2));
  near(surveyFootprintLevel(survey,[.5,.5],[.2,.2],45,false),.5+.1/Math.sqrt(2));
  near(surveyFootprintLevel(survey,[.9,1],[.3,.3],0,false),1);
  const ray = {origin:{x:-1,y:1.5,z:-1},direction:{x:1,y:-.5,z:0}};
  near(pickFloorSurface([terrain],ray)!.x,2/3);
});

test("경사면은 진행 방향으로 연속 변화하고 겹치는 데크는 가장 높은 면을 따른다", () => {
  const ramp = { boundary: box(4, 0, 10, 8), level_m: 0, slope: { heading_deg: 0, end_level_m: .6 } };
  const deck = { boundary: box(8, 2, 11, 4), level_m: .55 };
  for (const x of [4, 4.001, 5, 6.4, 7, 9.999, 10]) {
    near(floorLevelAt([ramp], { x, y: 6 }), (x - 4) / 10);
  }
  near(floorLevelAt([deck, ramp], { x: 8.1, y: 3 }), .55);
  const down = { ...ramp, slope: { heading_deg: 90, end_level_m: -.8 } };
  near(floorLevelAt([down], { x: 8, y: 3 }), -.3);
  near(floorLevelAt([down], { x: 5, y: 6 }), -.6);
  near(floorLevelAt([down], { x: 5, y: 8 }), -.8);
});

test("사선으로 가리킨 마우스가 경사·음수 바닥과 겹치는 데크에서 보이는 면을 선택한다", () => {
  const ramp = { boundary: box(4, 0, 10, 8), level_m: 0, slope: { heading_deg: 0, end_level_m: .6 } };
  const ray = { origin: { x: 4, y: 3.3, z: -4 }, direction: { x: 1, y: -1, z: 0 } };
  near(pickFloorSurface([ramp], ray)!.x, 7);
  near(pickFloorSurface([], ray)!.x, 7.3);
  const deck = { boundary: ramp.boundary, level_m: .8 };
  near(pickFloorSurface([ramp, deck], ray)!.x, 6.5);
  near(pickFloorSurface([{ ...deck, level_m: -.4 }], ray)!.x, 7.7);
  assert.equal(pickFloorSurface([ramp], { ...ray, direction: {x: 0, y: 1, z: 0} }), null);
});

test("보행자 발밑 높이는 단차 안에서만 바뀌고 겹친 단은 위쪽 면을 따른다", () => {
  const levels = [{ boundary: box(1, 1, 5, 5), level_m: -.2 }, { boundary: box(3, 3, 4, 4), level_m: .15 }];
  near(floorLevelAt(undefined, { x: 3, y: 3 }), 0);
  near(floorLevelAt(levels, { x: 0, y: 0 }), 0);
  near(floorLevelAt(levels, { x: 2, y: 2 }), -.2);
  near(floorLevelAt(levels, { x: 3.5, y: 3.5 }), .15);
});

/** 방 A [0,4]×[0,4], 벽 x∈[4,4.25], 방 B [4.25,8.25]×[0,4]. 문은 y 중심 2.0, 폭 doorWidth. */
function twoRooms(doorWidth: number): CollisionDoc {
  const lo = 2 - doorWidth / 2;
  const hi = 2 + doorWidth / 2;
  return {
    polygons: [
      {
        outer: [
          [0, 0],
          [4, 0],
          [4, lo],
          [4.25, lo],
          [4.25, 0],
          [8.25, 0],
          [8.25, 4],
          [4.25, 4],
          [4.25, hi],
          [4, hi],
          [4, 4],
          [0, 4],
        ],
      },
    ],
  };
}

test("벽 정지: 벽을 향해 곧장 가면 반경만큼 떨어져 멈춥니다", () => {
  const world = createWorld({ polygons: [{ outer: box(0, 0, 10, 6) }] });
  const r = moveCircle(world, { x: 5, y: 3 }, { x: 10, y: 0 });
  near(r.x, 10 - R);
  near(r.y, 3, 1e-9);
  assert.ok(r.hit);
});

test("벽 슬라이딩: 비스듬히 부딪히면 벽 방향 성분은 그대로 남습니다", () => {
  const world = createWorld({ polygons: [{ outer: box(0, 0, 10, 6) }] });
  const r = moveCircle(world, { x: 9, y: 2 }, { x: 2, y: 1.5 });
  near(r.x, 10 - R);
  near(r.y, 3.5);
});

test("오목한 모서리: 두 벽에 동시에 닿아도 두 벽 모두에서 반경만큼 떨어집니다", () => {
  const world = createWorld({ polygons: [{ outer: box(0, 0, 10, 6) }] });
  const r = moveCircle(world, { x: 9, y: 5 }, { x: 3, y: 3 });
  near(r.x, 10 - R);
  near(r.y, 6 - R);
  assert.ok(nearestWallDistance(world, r) >= R - 1e-3);
});

test("볼록한 모서리(기둥): 모서리에 걸쳐 지나가면 둥글게 밀려 옆면을 타고 지나갑니다", () => {
  const world = createWorld({ polygons: [{ outer: box(0, 0, 10, 6), holes: [box(4, 2, 5, 3)] }] });
  const blocked = moveCircle(world, { x: 3, y: 2.6 }, { x: 3, y: 0 });
  near(blocked.x, 4 - R);
  const slid = moveCircle(world, { x: 3, y: 3.2 }, { x: 3, y: 0 });
  assert.ok(slid.x > 5.8, `x=${slid.x}`);
  assert.ok(slid.y >= 3 + R - 1e-3 && slid.y < 3.45, `y=${slid.y}`);
});

test("문 통과: 0.9 m 문은 지나가고, 중심에서 0.15 m 비껴도 문틀에 밀려 들어갑니다", () => {
  const world = createWorld(twoRooms(0.9));
  const straight = moveCircle(world, { x: 2, y: 2 }, { x: 5, y: 0 });
  near(straight.x, 7);
  near(straight.y, 2);
  const offset = moveCircle(world, { x: 2, y: 1.85 }, { x: 5, y: 0 });
  assert.ok(offset.x > 6.5, `x=${offset.x}`);
  assert.ok(Math.abs(offset.y - 2) <= 0.1 + 1e-3, `y=${offset.y}`);
});

test("좁은 문: 0.6 m 문(지름 0.7 m보다 좁음)은 막힙니다", () => {
  const world = createWorld(twoRooms(0.6));
  const r = moveCircle(world, { x: 2, y: 2 }, { x: 5, y: 0 });
  assert.ok(r.x < 4, `x=${r.x}`);
  assert.ok(isInside(world, r));
});

test("높은 delta-time: 2초 프레임(이동 40 m)도 두께 2 cm 칸막이를 건너뛰지 않습니다", () => {
  const world = createWorld({ polygons: [{ outer: box(0, 0, 60, 6), holes: [box(5, 0.5, 5.02, 5.5)] }] });
  const r = moveCircle(world, { x: 2, y: 3 }, { x: 20 * 2.0, y: 0 });
  near(r.x, 5 - R);
  assert.ok(r.substeps > 1);
  const huge = moveCircle(world, { x: 2, y: 3 }, { x: 10_000, y: 0 });
  near(huge.x, 5 - R);
});

test("순간 이동: 벽에 붙은 목표는 안쪽으로 밀어내고, 영역 밖이면 거부합니다", () => {
  const world = createWorld({ polygons: [{ outer: box(0, 0, 10, 6) }] });
  const p = teleport(world, { x: 9.9, y: 0.1 });
  assert.ok(p);
  near(p.x, 10 - R);
  near(p.y, R);
  assert.equal(teleport(world, { x: 12, y: 3 }), null);
});

// 실제 공간 시험: apps/web/public/walkthrough/<번들>/collision.json(고객 자료, gitignore)이 있으면 돌립니다.
const bundles = fileURLToPath(new URL("../../../public/walkthrough/", import.meta.url));
const realCases = existsSync(bundles)
  ? readdirSync(bundles, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(bundles, d.name, "collision.json")))
      .map((d) => d.name)
  : [];

test("실제 번들 collision.json: 무작위 보행 3000걸음 동안 영역을 벗어나거나 벽에 반경 이상 파고들지 않습니다", { skip: realCases.length === 0 && "public/walkthrough/*/collision.json 없음(정적 번들)" }, () => {
  for (const name of realCases) {
    const doc = JSON.parse(readFileSync(join(bundles, name, "collision.json"), "utf-8")) as CollisionDoc;
    const world = createWorld(doc);
    if (doc.segment_count !== undefined) assert.equal(world.segments.length, doc.segment_count, name);
    const configPath = join(bundles, name, "viewer_config.json");
    const spawn = existsSync(configPath) ? (JSON.parse(readFileSync(configPath, "utf-8")).spawn.pos as [number, number]) : null;
    let p = spawn ? teleport(world, { x: spawn[0], y: spawn[1] }) : null;
    assert.ok(p, `${name}: 스폰 위치가 보행 영역 안이어야 합니다`);
    let seed = 12345;
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    for (let i = 0; i < 3000; i++) {
      const angle = rand() * Math.PI * 2;
      const step = rand() < 0.1 ? 3 : 0.4; // 가끔 큰 프레임
      const next = moveCircle(world, p, { x: Math.cos(angle) * step, y: Math.sin(angle) * step });
      assert.ok(isInside(world, next), `${name} 걸음 ${i}: 영역 밖 (${next.x}, ${next.y})`);
      assert.ok(nearestWallDistance(world, next) >= R - 0.02, `${name} 걸음 ${i}: 벽에 파고듦 ${nearestWallDistance(world, next)}`);
      p = next;
    }
  }
});


test("스크린을 볼 때 정면 기둥이 가장자리를 가리면 옆으로 이동한다", () => {
  const empty = createWorld({ polygons: [{ outer: box(0, 0, 16, 14), holes: [] }] });
  const hall = createWorld({ polygons: [{ outer: box(0, 0, 16, 14), holes: [box(9.7, 7.2, 10.3, 7.8)] }] });
  const front = screenViewpoint(empty, [8, 8], Math.PI / 2, 2, .45, 4.5);
  const side = screenViewpoint(hall, [8, 8], Math.PI / 2, 2, .45, 4.5);
  assert.ok(front && side);
  near(front.pos.y, 8);
  assert.ok(side.pos.y > 8);
  near(side.heading, Math.atan2(8 - side.pos.y, 8 - side.pos.x));
  assert.equal(screenViewpoint(empty, [1, 0], 0, 2, .45, 4), undefined);
});
