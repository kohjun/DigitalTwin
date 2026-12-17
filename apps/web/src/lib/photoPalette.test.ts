import { test } from "node:test";
import { strict as assert } from "node:assert";
import { photoPalette } from "./photoPalette.ts";

function image(width: number, height: number, pixel: (x: number, y: number) => number[]) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rgba.set(pixel(x, y), (y * width + x) * 4);
  return rgba;
}

test("천장과 가구 색을 제외하고 벽과 바닥의 우세한 색을 반복해서 찾는다", () => {
  const rgba = image(96, 96, (x,y) => {
    if (y < 18 || x < 18) return [8, 16, 24, 255];
    if (x > 75) return [220, 5, 170, 255];
    return y < 55 ? [246, 239, 228, 255] : [156, 109, 69, 255];
  });
  const expected = { wall_color: "#F6EFE4", floor_color: "#9C6D45" };
  assert.deepEqual(photoPalette(rgba, 96, 96), expected);
  assert.deepEqual(photoPalette(rgba, 96, 96), expected);
});

test("투명한 픽셀을 건너뛰고 비슷한 색의 평균을 대문자 6자리로 표시한다", () => {
  const rgba = image(4, 2, x => x < 2 ? [230, 255, 192, 0] : [x * 2, 12, 255, 255]);
  assert.deepEqual(photoPalette(rgba, 4, 2), { wall_color: "#050CFF", floor_color: "#050CFF" });
});

test("한 구간 전체가 투명하거나 이미지 크기가 잘못되면 추천하지 않는다", () => {
  const rgba = image(12, 20, (_, y) => [0, 0, 0, y < 10 ? 255 : 0]);
  assert.throws(() => photoPalette(rgba, 12, 20), /불투명/);
  assert.throws(() => photoPalette(rgba, 12, 19), /픽셀/);
  assert.throws(() => photoPalette(new Uint8ClampedArray(), 0, 0), RangeError);
});
