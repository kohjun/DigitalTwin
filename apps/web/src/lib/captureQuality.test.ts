import { strict as assert } from "node:assert";
import { test } from "node:test";
import { analyzeFrame, assessCapture } from "./captureQuality.ts";

function frame(time: number, shift = 0, exposure = 0, invert = false) {
  const rgba = new Uint8ClampedArray(90 * 160 * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    const x = i / 4 % 90 + shift;
    const y = Math.floor(i / 360);
    const dark = (Math.floor(x / 8) + Math.floor(y / 13)) % 2 === 0;
    const value = (dark !== invert ? 75 : 165) + exposure;
    rgba.set([value, value, value, 255], i);
  }
  return analyzeFrame(rgba, 90, 160, time);
}

const sequence = (n: number) => Array.from({ length: n }, (_, i) => frame(i / 2, i));

test("두 번째 점검 구간에서도 원본 영상의 시각으로 추천한다", () => {
  const second = sequence(7).map(f => ({ ...f, time: 30 + f.time }));
  assert.deepEqual(assessCapture(second, 3.5, 1920, 1080).segment, { start: 30, end: 33 });
});

test("세로 영상에서 연속된 이동 구간을 찾아 5초 이내로 제한한다", () => {
  const report = assessCapture(sequence(25), 12.2, 1080, 1920);
  assert.equal(report.sampled, 25);
  assert.equal(report.checks.every(c => c.ok), true);
  assert.ok(report.segment);
  assert.equal(report.segment.end - report.segment.start, 5);
  assert.ok(report.segment.end <= 12.2);
});

test("카메라가 고정된 영상은 노출이 오르내려도 이동 구간으로 선택하지 않는다", () => {
  const report = assessCapture(Array.from({ length: 9 }, (_, i) => frame(i / 2, 0, i * 4)), 4.1, 720, 1280);
  assert.equal(report.segment, null);
  assert.equal(report.checks.find(c => c.id === "motion")?.ok, false);
});

test("장면 전환과 샘플 누락을 가로질러 추천하지 않는다", () => {
  const before = sequence(4);
  const after = Array.from({ length: 6 }, (_, i) => frame(2 + i / 2, i + 4, 0, true));
  assert.deepEqual(assessCapture([...before, ...after], 5, 1280, 720).segment, { start: 2, end: 4.5 });
  assert.equal(assessCapture([...before, frame(2.5, 4), frame(3, 5)], 4, 1280, 720).segment, null);
});

test("어둡거나 질감이 없는 장면, 짧은 영상에는 복원 후보를 내지 않는다", () => {
  const blank = Array.from({ length: 9 }, (_, i) => analyzeFrame(new Uint8ClampedArray(4 * 4 * 4), 4, 4, i / 2));
  const report = assessCapture(blank, 4, 540, 960);
  assert.equal(report.segment, null);
  assert.deepEqual(report.checks.filter(c => c.ok).map(c => c.id), ["duration"]);
  assert.equal(assessCapture(sequence(6), 2.8, 1920, 1080).segment, null);
  assert.equal(assessCapture([], 0, 0, 0).segment, null);
  assert.throws(() => analyzeFrame(new Uint8ClampedArray(3), 4, 4, 0), RangeError);
});
