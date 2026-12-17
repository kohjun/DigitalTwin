type RGB = [number, number, number];

function distance(a: RGB, b: RGB) {
  return (a[0]-b[0]) ** 2 + (a[1]-b[1]) ** 2 + (a[2]-b[2]) ** 2;
}

function dominant(samples: RGB[]) {
  if (!samples.length) throw new RangeError("사진의 벽과 바닥 부분에 불투명한 색상이 필요합니다.");
  // Farthest-first seeds give repeatable results. Don't split a nearly
  // uniform surface into multiple groups just because of JPEG noise.
  const centers = [samples[0]];
  while (centers.length < 3) {
    let farthest: RGB | undefined;
    let max = 40 ** 2;
    for (const pixel of samples) {
      const d = Math.min(...centers.map(center => distance(pixel, center)));
      if (d > max) { farthest = pixel; max = d; }
    }
    if (!farthest) break;
    centers.push(farthest);
  }

  let largest = 0;
  for (let pass = 0; pass < 10; pass++) {
    const groups = centers.map(() => ({ sum: [0, 0, 0], count: 0 }));
    for (const pixel of samples) {
      let nearest = 0;
      for (let i = 1; i < centers.length; i++) {
        if (distance(pixel, centers[i]) < distance(pixel, centers[nearest])) nearest = i;
      }
      const group = groups[nearest];
      group.count++;
      for (let c = 0; c < 3; c++) group.sum[c] += pixel[c];
    }
    let moved = false;
    for (const [i, { sum, count }] of groups.entries()) {
      if (!count) continue;
      if (count > groups[largest].count) largest = i;
      const next: RGB = [sum[0]/count, sum[1]/count, sum[2]/count];
      if (distance(next, centers[i]) > .01) moved = true;
      centers[i] = next;
    }
    if (!moved) break;
  }
  return "#" + centers[largest].map(c => Math.round(c).toString(16).padStart(2, "0")).join("").toUpperCase();
}

/** Estimate visible colours in two bands of an upright interior photograph.
 * Each band uses at most 96 × 32 samples, including on full-size input. */
export function photoPalette(rgba: Uint8ClampedArray, width: number, height: number) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 2 || rgba.length !== width * height * 4) {
    throw new RangeError("사진의 크기와 픽셀 데이터를 확인하세요.");
  }
  function strip(top: number, bottom: number) {
    const samples: RGB[] = [];
    const start = Math.floor(height * top), end = Math.ceil(height * bottom);
    const rows = Math.min(end - start, 32), cols = Math.min(width, 96);
    for (let j = 0; j < rows; j++) {
      const y = start + Math.floor((j + .5) * (end - start) / rows);
      for (let i = 0; i < cols; i++) {
        const x = Math.floor((i + .5) * width / cols);
        const p = (y * width + x) * 4;
        if (rgba[p+3] >= 128) samples.push([rgba[p], rgba[p+1], rgba[p+2]]);
      }
    }
    return dominant(samples);
  }
  return { wall_color: strip(.2, .45), floor_color: strip(.78, .98) };
}
