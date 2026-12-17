import { strict as assert } from "node:assert";
import { test } from "node:test";
import { absoluteErrorChange, canStampNow, clockFromSeconds, editedInstant, elapsed, instantFromVenue, venueDateTime } from "./receptionTime.ts";

test("행사 현지 시각으로 편집하고 날짜 경계와 기기 시간대의 영향을 받지 않는다", () => {
  const utc = "2026-12-11T15:00:00.750Z";
  assert.equal(venueDateTime(utc, 540), "2026-12-12T00:00:00");
  assert.equal(venueDateTime(utc, -300), "2026-12-11T10:00:00");
  assert.equal(instantFromVenue("2026-12-12T00:00:01", 540), "2026-12-11T15:00:01.000Z");
  assert.equal(editedInstant("2026-12-12T00:00", utc, 540), utc);
  assert.equal(editedInstant("", utc, 540), null);
});

test("지난 행사와 미래의 연습 표본에 지금 시각이 섞이지 않는다", () => {
  const arrived = "2026-12-11T14:58:00Z";
  assert.equal(canStampNow(arrived, null, "2026-12-11T14:59:00Z", 540), true);
  assert.equal(canStampNow(arrived, null, "2026-12-11T15:01:00Z", 540), false);
  assert.equal(canStampNow(arrived, "2026-12-11T14:59:45Z", "2026-12-11T14:59:00Z", 540), false);
});

test("미완료, 대기 없음, 자정을 넘긴 접수와 도착 시각을 구분한다", () => {
  const start = "2026-12-11T14:59:45Z";
  assert.equal(elapsed(start, null), "—");
  assert.equal(elapsed(start, start), "0초");
  assert.equal(elapsed(start, "2026-12-11T15:00:50Z"), "1분 5초");
  assert.equal(clockFromSeconds(24 * 3600 + 5), "00:00:05");
});

test("보정 전후의 절대오차 변화량은 부호와 반올림에 관계없이 읽을 수 있다", () => {
  assert.equal(absoluteErrorChange(-4.6, 15.4), "10.8초 증가");
  assert.equal(absoluteErrorChange(11.7, 0), "11.7초 감소");
  assert.equal(absoluteErrorChange(350.2, 0), "5분 50.2초 감소");
  assert.equal(absoluteErrorChange(0, 59.99), "1분 증가");
  assert.equal(absoluteErrorChange(0, -0.1), "유사");
  assert.equal(absoluteErrorChange(null, 0), null);
  assert.equal(absoluteErrorChange(0, null), null);
});
