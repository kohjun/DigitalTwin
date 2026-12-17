import { test } from "node:test";
import assert from "node:assert/strict";
import { cameraOffset, decodeScene } from "./gaussianScene.ts";

const offsets = [[-2, 0, -1], [1, 2, 3]];

function example(extra = {}) {
  const metadata = new TextEncoder().encode(JSON.stringify({
    version: 1, width: 484, height: 862, fx: 610, fy: 610, cx: 242, cy: 431,
    offsets, count: 1, photoBytes: 4, ...extra,
  }));
  const bytes = new Uint8Array(8 + metadata.length + 40 + 4);
  bytes.set([71, 83, 67, 49]);
  new DataView(bytes.buffer).setUint32(4, metadata.length, true);
  bytes.set(metadata, 8);
  bytes.set([255, 216, 255, 217], bytes.length - 4);
  return bytes.buffer;
}

test("extracts the packed Gaussian buffer separately from the reference photo", () => {
  const scene = decodeScene(example());
  assert.equal(scene.splats.byteLength, 40);
  assert.equal(scene.photo.size, 4);
  assert.equal(scene.meta.fx, 610);
});

test("invalid camera, sizes and truncated scenes fail before GPU allocation", () => {
  for (const invalid of [example({ width: 99999 }), example({ count: 2 }), example({ previewCount: 1 }), example({ offsets: [[1]] }),
    example({ fx: 0 }), example().slice(0, -1), new ArrayBuffer(2)]) {
    assert.throws(() => decodeScene(invalid), /gscene/);
  }
});

test("translation is bounded by the two calibrated endpoints", () => {
  assert.deepEqual(cameraOffset({ offsets }, -150), offsets[0]);
  assert.deepEqual(cameraOffset({ offsets }, 50), [0.5, 1, 1.5]);
  assert.deepEqual(cameraOffset({ offsets }, 0), [0, 0, 0]);
  assert.deepEqual(cameraOffset({ offsets }, 120), offsets[1]);
});
