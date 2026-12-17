import { test } from "node:test";
import assert from "node:assert/strict";
import { GroupTalkIndex } from "./groupTalk.ts";

const index = new GroupTalkIndex([{ start_s: 9, end_s: 21, members: [0, 1, 2] }]);
const xy = new Float32Array([1, 2, 3, 2, NaN, NaN]);
const states = new Uint8Array([4, 4, 4]);

test("일행이 서로를 향하고 시간 이동과 종료 경계를 지킨다", () => {
  for (const t of [20, 9, 13]) {
    const frame = index.at(t, xy, states, 4);
    const progress = (t - 9) / 12;
    assert.deepEqual(frame.get(0), { heading: Math.PI / 2, progress });
    assert.deepEqual(frame.get(1), { heading: -Math.PI / 2, progress });
    assert.equal(frame.size, 2);
  }
  for (const t of [8, 21]) assert.equal(index.at(t, xy, states, 4).size, 0);
});

test("혼자 남거나 대화 기록이 없는 기존 재생에서는 방향을 유지한다", () => {
  assert.equal(index.at(10, xy, new Uint8Array([4, 3, 4]), 4).size, 0);
  assert.equal(new GroupTalkIndex().at(10, xy, states, 4).size, 0);
});
