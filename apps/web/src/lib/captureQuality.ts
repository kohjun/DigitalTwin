export type FrameMetric = {
  time: number;
  brightness: number;
  detail: number;
  pixels: Uint8Array;
};

export type CaptureReport = {
  segment: { start: number; end: number } | null;
  sampled: number;
  checks: {
    id: "resolution" | "duration" | "light" | "detail" | "motion";
    label: string;
    ok: boolean;
    message: string;
  }[];
};

/** Sample an approximately 160×90 thumbnail, with the long edge in either orientation. */
export function analyzeFrame(rgba: Uint8ClampedArray, width: number, height: number, time: number): FrameMetric {
  if (![width, height].every(n => Number.isInteger(n) && n >= 3) || rgba.length !== width * height * 4 ||
      !Number.isFinite(time) || time < 0) throw new RangeError("영상 프레임 크기와 시간을 확인해 주세요.");
  const pixels = new Uint8Array(width * height);
  let sum = 0;
  for (let i = 0; i < pixels.length; i++) {
    const k = i * 4;
    pixels[i] = (77 * rgba[k] + 150 * rgba[k + 1] + 29 * rgba[k + 2] + 128) >> 8;
    sum += pixels[i];
  }
  // Absolute Laplacian response is a texture cue, not a direct measurement of lens focus.
  let detail = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      detail += Math.abs(4 * pixels[i] - pixels[i - 1] - pixels[i + 1] - pixels[i - width] - pixels[i + width]);
    }
  }
  return { time, brightness: sum / pixels.length, detail: detail / ((width - 2) * (height - 2)), pixels };
}

// Compare centered luminance so auto-exposure alone does not count as camera movement.
// This measures visual continuity only. Parallax and camera poses require feature matching.
function transition(a: FrameMetric, b: FrameMetric) {
  if (a.pixels.length !== b.pixels.length || b.time <= a.time || b.time - a.time > 0.8) return 0;
  let aa = 0, bb = 0, ab = 0, difference = 0, changed = 0;
  for (let i = 0; i < a.pixels.length; i++) {
    const x = a.pixels[i] - a.brightness;
    const y = b.pixels[i] - b.brightness;
    aa += x * x;
    bb += y * y;
    ab += x * y;
    const delta = Math.abs(x - y);
    difference += delta;
    if (delta > 6) changed++;
  }
  const correlation = ab / Math.sqrt(aa * bb);
  const mean = difference / a.pixels.length;
  if (mean < 3 || changed < a.pixels.length * 0.09 || correlation > 0.997) return -1;
  if (mean > 43 || correlation < 0.32 || Math.abs(a.brightness - b.brightness) > 38) return 0;
  return correlation;
}

export function assessCapture(samples: FrameMetric[], duration: number, width: number, height: number): CaptureReport {
  const resolution = Math.min(width, height) >= 720;
  const enough = Number.isFinite(duration) && duration >= 3;
  // Samples keep their original timestamps when reviewing later windows of a long clip.
  const windowEnd = (samples[0]?.time ?? 0) + duration;
  const light = (f: FrameMetric) => f.brightness >= 42 && f.brightness <= 218;
  const detail = (f: FrameMetric) => f.detail >= 6;
  const wellLit = samples.filter(light).length > samples.length / 2;
  const textured = samples.filter(detail).length > samples.length / 2;
  const dark = samples.filter(f => f.brightness < 42).length > samples.length / 2;
  let segment: CaptureReport["segment"] = null;
  let best = 0, stationary = 0;
  const changes = samples.map((frame, i) => i ? transition(samples[i - 1], frame) : 0);
  for (const change of changes) if (change < 0) stationary++;

  // Do not bridge a cut, a gap in sampling, or an unusable frame. Limit the first trial
  // to a short continuous shot even when the source clip spans several rooms.
  for (let i = 0; enough && i < samples.length; i++) {
    const start = samples[i].time;
    let score = 0;
    for (let j = i; j < samples.length; j++) {
      const frame = samples[j];
      const length = frame.time - start;
      if (frame.time > windowEnd || length > 5 || !light(frame) || !detail(frame) || (j > i && changes[j] <= 0)) break;
      if (j === i) continue;
      score += changes[j] * (frame.time - samples[j - 1].time);
      if (j - i >= 4 && length >= 2 && score > best) {
        best = score;
        segment = { start, end: frame.time };
      }
    }
  }
  const still = stationary > (samples.length - 1) / 2;
  return {
    sampled: samples.length,
    segment,
    checks: [
      { id: "resolution", label: "해상도", ok: resolution, message: resolution
        ? "짧은 변이 720픽셀 이상이에요." : "카메라를 HD 이상으로 설정하고 원본을 사용하세요." },
      { id: "duration", label: "영상 길이", ok: enough, message: enough
        ? "구간을 비교할 만큼 길어요." : "한 장면을 3초 이상 끊지 않고 찍어 주세요." },
      { id: "light", label: "밝기", ok: wellLit, message: wellLit
        ? "대부분의 장면에서 밝기가 적당해요." : dark
          ? "조명을 켜고 어두운 구석을 밝게 해 주세요." : "창문이나 강한 조명이 화면을 채우지 않게 해 주세요." },
      { id: "detail", label: "윤곽", ok: textured, message: textured
        ? "여러 장면에서 윤곽이 보여요." : "초점을 맞추고 문틀이나 가구 모서리가 함께 보이게 찍어 주세요." },
      { id: "motion", label: "장면 연결", ok: !!segment, message: segment
        ? "화면의 변화가 이어지는 구간을 찾았어요." : still
          ? "같은 가구를 화면에 두고 옆으로 천천히 걸어 보세요."
          : "장면 전환을 피하고 같은 공간을 천천히 이어서 찍어 주세요." },
    ],
  };
}
