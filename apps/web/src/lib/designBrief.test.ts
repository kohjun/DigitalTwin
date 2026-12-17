import { test } from "node:test";
import assert from "node:assert/strict";
import { designBrief } from "./designBrief.ts";

test("행사 설명에서 인원과 좌석, 예산을 구분한다", () => {
  assert.deepEqual(designBrief("50명 규모의 기업 네트워킹 파티, 32석, 45만원"), {
    participants: 50, seat_target: 32, kind: "party", budget: 450000,
  });
  assert.equal(designBrief("전시회 1,000명 1,500,000원").budget, 1500000);
  assert.equal(designBrief("30석").participants, undefined);
  assert.equal(designBrief("실내 행사").kind, undefined);
});
