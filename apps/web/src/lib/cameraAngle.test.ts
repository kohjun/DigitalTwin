import { strict as assert } from "node:assert";
import { test } from "node:test";
import { photoAngle } from "./cameraAngle.ts";

function jpeg(mm = 19, little = true, orientation = 1) {
  const bytes = new Uint8Array(70);
  bytes.set([0xff, 0xd8, 0xff, 0xe1, 0, 64, 0x45, 0x78, 0x69, 0x66, 0, 0]);
  const tiff = new DataView(bytes.buffer, 12, 56);
  const word = (i: number, v: number) => tiff.setUint16(i, v, little);
  const long = (i: number, v: number) => tiff.setUint32(i, v, little);
  word(0, little ? 0x4949 : 0x4d4d);
  word(2, 42);
  long(4, 8);
  word(8, 2);
  word(10, 0x0112); word(12, 3); long(14, 1); word(18, orientation);
  word(22, 0x8769); word(24, 4); long(26, 1); long(30, 38);
  word(38, 1);
  word(40, 0xa405); word(42, 3); long(44, 1); word(48, mm);
  bytes.set([0xff, 0xd9], 68);
  return bytes;
}

test("JPEG 양쪽 바이트 순서와 부분 버퍼에서 35mm 환산 초점거리만 읽는다", () => {
  for (const little of [true, false]) {
    const bytes = jpeg(19, little);
    const padded = new Uint8Array(100);
    padded.set(bytes, 9);
    assert.equal(photoAngle(padded.subarray(9, 79), 3/2), 86.9);
    assert.equal(photoAngle(bytes, 16/9), 89.6);
    const withXmp = Uint8Array.of(0xff, 0xd8, 0xff, 0xe1, 0, 4, 0x58, 0x4d, ...bytes.slice(2));
    assert.equal(photoAngle(withXmp, 3/2), 86.9);
  }
});

test("EXIF 회전은 브라우저가 디코딩한 표시 비율로 한 번만 반영한다", () => {
  for (const orientation of [5, 6, 7, 8]) {
    assert.equal(photoAngle(jpeg(19, false, orientation), 9/16), 58.3);
    assert.equal(photoAngle(jpeg(19, true, orientation), 2/3), 64.6);
  }
});

test("손상된 길이·포인터·태그·잘린 파일은 추정값을 만들지 않는다", () => {
  const good = jpeg();
  for (let i = 0; i < 68; i++) assert.equal(photoAngle(good.slice(0, i), 3/2), undefined);
  for (const [i, value] of [[0, 1], [5, 1], [5, 60], [6, 0], [12, 0], [14, 0], [19, 255],
    [21, 255], [42, 8], [45, 255], [51, 255], [54, 4], [56, 2], [3, 0xda]]) {
    const broken = good.slice();
    broken[i] = value;
    assert.equal(photoAngle(broken, 3/2), undefined);
  }
  // Physical FocalLength (0x920A) cannot be used without sensor dimensions.
  good.set([0x0a, 0x92], 52);
  assert.equal(photoAngle(good, 3/2), undefined);
});

test("256KiB 범위 밖 메타데이터와 지원 범위를 벗어난 화각을 무시한다", () => {
  const bytes = new Uint8Array(270000);
  bytes.set([0xff, 0xd8]);
  let p = 2;
  for (let i = 0; i < 4; i++, p += 65537) bytes.set([0xff, 0xe2, 255, 255], p);
  bytes.set(jpeg().slice(2), p);
  assert.equal(photoAngle(bytes, 3/2), undefined);
  for (const mm of [0, 5, 300]) assert.equal(photoAngle(jpeg(mm), 3/2), undefined);
  for (const aspect of [NaN, 0, -1, Infinity]) assert.equal(photoAngle(jpeg(), aspect), undefined);
});
