import { strict as assert } from "node:assert";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { createWorld, DEFAULT_RADIUS, isInside, moveCircle, nearestWallDistance, teleport, type CollisionDoc, type Ring } from "./collision.ts";

const R = DEFAULT_RADIUS;
const near = (actual: number, expected: number, tol = 1e-3) => assert.ok(Math.abs(actual - expected) <= tol, `${actual} ≉ ${expected} (±${tol})`);

const box = (x0: number, y0: number, x1: number, y1: number): Ring => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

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
