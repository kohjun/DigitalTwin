import { analyzeFrame, assessCapture, type FrameMetric } from "./captureQuality";

export const windowSeconds = 30;

function ready(video: HTMLVideoElement, event: "loadeddata" | "seeked", signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const finish = (error?: Error) => {
      clearTimeout(timer);
      video.removeEventListener(event, done);
      video.removeEventListener("error", fail);
      signal.removeEventListener("abort", cancel);
      if (error) reject(error); else resolve();
    };
    const done = () => finish();
    const cancel = () => finish(signal.reason);
    const fail = () => finish(new Error("영상 장면을 읽지 못했어요. 이 브라우저에서 재생되는 MP4나 WebM을 선택해 주세요."));
    const timer = window.setTimeout(fail, 12000);
    video.addEventListener(event, done);
    video.addEventListener("error", fail);
    signal.addEventListener("abort", cancel, { once: true });
  });
}

// Decode a bounded interval separately so scrubbing the visible player never changes the sample.
export async function inspectCapture(file: File, start: number, signal: AbortSignal, progress: (n: number) => void) {
  signal.throwIfAborted();
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  const url = URL.createObjectURL(file);
  try {
    const loaded = ready(video, "loadeddata", signal);
    video.src = url;
    await loaded;
    const { videoWidth: width, videoHeight: height, duration } = video;
    if (!width || !height || !Number.isFinite(duration) || duration <= start) {
      throw new Error("영상 길이를 확인할 수 없어요. 원본을 MP4로 저장해 다시 시도해 주세요.");
    }
    const end = Math.min(duration, start + windowSeconds);
    const canvas = document.createElement("canvas");
    canvas.width = width >= height ? 160 : 90;
    canvas.height = width >= height ? 90 : 160;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("이 기기에서 영상 점검을 시작하지 못했어요.");
    const samples: FrameMetric[] = [];
    const previews: string[] = [];
    const count = Math.max(1, Math.ceil((end - start) * 2));
    for (let i = 0; i < count; i++) {
      signal.throwIfAborted();
      const t = start + i * 0.5;
      if (t !== video.currentTime) {
        const sought = ready(video, "seeked", signal);
        video.currentTime = t;
        await sought;
      }
      signal.throwIfAborted();
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      samples.push(analyzeFrame(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height, t));
      previews.push(canvas.toDataURL("image/jpeg", 0.8));
      progress(Math.round(100 * (i + 1) / count));
    }
    const report = assessCapture(samples, end - start, width, height);
    const segment = report.segment;
    const frames = segment ? [segment.start, (segment.start + segment.end) / 2, segment.end].map(time => {
      const i = Math.min(count - 1, Math.max(0, Math.round((time - start) * 2)));
      return { time: samples[i].time, url: previews[i] };
    }) : [];
    return { ...report, frames, width, height, duration, start, end };
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

export type Inspection = Awaited<ReturnType<typeof inspectCapture>>;
