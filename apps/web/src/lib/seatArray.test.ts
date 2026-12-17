import assert from "node:assert/strict";
import test from "node:test";
import { distributeSeats, repeatSeats, type ArraySpec, type SeatBox } from "./seatArray.ts";

const seat: SeatBox = { id: "seat", x: 4, y: 3, width: .5, depth: .4, angle: 0 };
const spec: ArraySpec = { rows: 2, columns: 4, gapX: .1, gapY: .6, aisle: 1, direction: 1 };
const xy = (p: SeatBox) => [p.x, p.y];

test("원본을 빼고 중앙 열 사이 한 곳에만 통로 폭을 적용한다", () => {
  const copies = repeatSeats(seat, spec);
  assert.deepEqual(copies.map(xy), [
    [4.6, 3], [6.1, 3], [6.7, 3],
    [4, 4], [4.6, 4], [6.1, 4], [6.7, 4],
  ]);
  assert.equal(new Set([seat, ...copies].map(p => p.id)).size, 8);
  assert.deepEqual(xy(seat), [4, 3]);
});

test("홀수 열의 기준 가구 쪽에 한 석을 더 두고 좁은 통로는 기존 간격을 유지한다", () => {
  assert.deepEqual(repeatSeats(seat, { ...spec, columns: 3, rows: 1 }).map(xy), [[4.6, 3], [6.1, 3]]);
  assert.deepEqual(repeatSeats(seat, { ...spec, columns: 3, rows: 1, aisle: .02 }).map(xy),
    [[4.6, 3], [5.2, 3]]);
  assert.deepEqual(repeatSeats(seat, { ...spec, columns: 1, direction: -1 }).map(xy), [[4, 2]]);
});

test("90도 회전한 의자의 행 방향을 바꿔도 열 방향과 각도는 유지된다", () => {
  const source = { ...seat, angle: 90 };
  const copies = repeatSeats(source, { ...spec, columns: 2, direction: -1 });
  assert.deepEqual(copies.map(xy), [[4, 4.5], [5, 3], [5, 4.5]]);
  assert.ok(copies.every(copy => copy.angle === source.angle));
});

test("최대 60개를 복제하며 잘못된 행·열과 간격은 계산 전에 거절한다", () => {
  assert.equal(repeatSeats(seat, { ...spec, rows: 1, columns: 61 }).length, 60);
  for (const bad of [{ rows: 1, columns: 1 }, { rows: 2, columns: 31 }, { rows: 0 }, { columns: 1.25 },
    { rows: NaN }, { columns: Infinity }, { gapX: -.1 }, { gapY: NaN }, { aisle: Infinity }]) {
    assert.throws(() => repeatSeats(seat, { ...spec, ...bad }));
  }
  assert.throws(() => repeatSeats({ ...seat, depth: 0 }, spec));
  assert.throws(() => repeatSeats({ ...seat, angle: NaN }, spec));
});

test("수평 분배는 회전 후 폭이 다른 가구의 가장자리 간격을 맞추고 선택 순서를 보존한다", () => {
  const items = [
    { ...seat, id: "b", x: 1, depth: 2, angle: 90 },
    { ...seat, id: "d", x: 8, width: 2 },
    { ...seat, id: "a", x: 0, width: 1 },
    { ...seat, id: "c", x: 5, width: 1 },
  ];
  const positions = distributeSeats(items, "x");
  // Centre distance 8 m minus widths .5 + 2 + 1 + 1 leaves three equal gaps.
  assert.deepEqual(positions.map(p => p.x), [2.666666667, 8, 0, 5.333333333]);
  assert.deepEqual(positions.map(p => p.id), ["b", "d", "a", "c"]);
  assert.equal(positions[0].angle, 90);
  assert.equal(items[0].x, 1);
});

test("세로 분배는 딱 맞는 경우까지 허용하고 공간 부족·중복 선택·잘못된 크기를 거부한다", () => {
  const items = [0, .2, .8].map((y, i) => ({ ...seat, id: String(i), y }));
  assert.deepEqual(distributeSeats(items, "y").map(xy), [[4, 0], [4, .4], [4, .8]]);
  assert.throws(() => distributeSeats(items.slice(0, 2), "x"));
  assert.throws(() => distributeSeats(items, "x"), /겹쳐요/);
  assert.throws(() => distributeSeats([...items, items[0]], "y"), /서로 다른/);
  assert.throws(() => distributeSeats([...items, { ...seat, width: -1 }], "y"), /크기/);
});
