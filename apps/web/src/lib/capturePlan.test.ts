import { test } from "node:test";
import assert from "node:assert/strict";
import { capturePlan, clipIssue } from "./capturePlan.ts";

const source = { name: "메인 홀.mp4", size: 1200, lastModified: 20 };
const a = { source, start: 6.6, end: 7.6 };
const b = { source, start: 7.6, end: 8.5 };
const c = { ...a, source: { ...source, name: "복도.mp4" } };

test("adjacent ranges and distinct recordings preserve order and export only basenames and seconds", () => {
  assert.equal(clipIssue([a], b, 10), "");
  assert.equal(clipIssue([a, b], c, 10), "");
  assert.deepEqual(capturePlan([a, b, c]), { version: 1, clips: [
    { file: source.name, start: 6.6, end: 7.6 }, { file: source.name, start: 7.6, end: 8.5 },
    { file: "복도.mp4", start: 6.6, end: 7.6 },
  ] });
});

test("repeated or overlapping timestamps and ambiguous source names cannot produce extra ties", () => {
  for (const range of [a, { ...b, start: 7.5 }, { ...a, start: 5, end: 8 }]) {
    assert.match(clipIssue([a], range, 10), /겹쳐/);
  }
  assert.match(clipIssue([a], { ...b, source: { ...source, size: 21 } }, 10), /이름/);
  assert.match(clipIssue([], { ...a, source: { ...source, name: "../one.mp4" } }, 10), /이름/);
});

test("reject out-of-file, invalid and over-budget ranges, allow exact 0.8 seconds", () => {
  for (const [start, end] of [[0, 0.7], [0, 30.1], [-1, 1], [4, 2], [39, 41], [NaN, 14]]) {
    assert.ok(clipIssue([], { source, start, end }, 40));
  }
  assert.equal(clipIssue([], { source, start: 7.6, end: 8.4 }, 10), "");
  assert.match(clipIssue(Array(8).fill(a), b, 10), /8개/);
});
