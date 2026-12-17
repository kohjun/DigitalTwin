import assert from "node:assert/strict";
import test from "node:test";
import { receptionStartNotice } from "./receptionHandoff.ts";

const schedule = {
  arrivals: [{ start: "18:10", count: 7 }, { start: "16:00", count: 0 }, { start: "17:30", count: 5 }],
  reception: [{ station: "입구 접수대" }],
  staff_shifts: [
    { station: "안내대", start: "17:00", end: "19:00" },
    { station: "입구 접수대", start: "18:00", end: "19:00" },
  ],
};

test("실제 접수대의 근무와 인원이 있는 첫 도착 구간을 대조한다", () => {
  assert.match(receptionStartNotice(schedule) ?? "", /17:30.*18:00.*30분/);
});

test("다른 접수대가 첫 도착 시각부터 열려 있거나 근무 정보가 없으면 안내를 생략한다", () => {
  assert.equal(receptionStartNotice({ ...schedule, reception: [...schedule.reception, { station: "안내대" }] }), null);
  assert.equal(receptionStartNotice({ ...schedule, staff_shifts: [] }), null);
  assert.equal(receptionStartNotice({ ...schedule, arrivals: [] }), null);
  assert.equal(receptionStartNotice({ ...schedule, staff_shifts: [{ station: "입구 접수대", start: "17:30", end: "19:00" }] }), null);
});
