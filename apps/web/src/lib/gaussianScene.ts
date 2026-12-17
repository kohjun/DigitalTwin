type Capture = {
  version: number;
  width: number;
  height: number;
  fx: number;
  fy: number;
  cx: number;
  cy: number;
  offsets: number[][];
  count: number;
  previewCount?: number;
  photoBytes: number;
  focus?: number;
};

export const maxSceneBytes = 96 * 1024 * 1024;

export function decodeScene(buffer: ArrayBuffer) {
  const invalid = new Error("지원하는 공간 파일이 아닙니다. .gscene 파일을 확인해 주세요.");
  const view = new DataView(buffer);
  if (buffer.byteLength > maxSceneBytes || buffer.byteLength < 8 || view.getUint32(0) !== 0x47534331) throw invalid;
  const end = 8 + view.getUint32(4, true);
  if (end > 16384 || end >= buffer.byteLength) throw invalid;
  let meta: Capture;
  try {
    meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, end - 8)));
  } catch { throw invalid; }
  if (meta?.version !== 1 ||
    (meta.focus !== undefined && (!Number.isFinite(meta.focus) || meta.focus <= 0)) ||
    ![meta.width, meta.height].every(n => Number.isInteger(n) && n > 0 && n <= 4096) ||
    ![meta.fx, meta.fy].every(n => Number.isFinite(n) && n > 0) ||
    ![meta.cx, meta.cy].every(Number.isFinite) ||
    !Array.isArray(meta.offsets) || meta.offsets.length !== 2 ||
    !meta.offsets.every(p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite)) ||
    !Number.isInteger(meta.count) || meta.count < 1 || meta.count > 2_000_000 ||
    !Number.isInteger(meta.photoBytes) || meta.photoBytes < 4 ||
    !Number.isInteger(meta.previewCount ?? 0) || (meta.previewCount ?? 0) < 0 ||
    end + (meta.count + (meta.previewCount ?? 0)) * 40 + meta.photoBytes !== buffer.byteLength) throw invalid;
  const start = end + (meta.count + (meta.previewCount ?? 0)) * 40;
  if (view.getUint16(start) !== 0xffd8 || view.getUint16(buffer.byteLength - 2) !== 0xffd9) throw invalid;
  return {
    meta,
    splats: new Uint8Array(buffer, end, start - end),
    photo: new Blob([buffer.slice(start)], { type: "image/jpeg" }),
  };
}

export function cameraOffset(meta: Pick<Capture, "offsets">, value: number) {
  const amount = Math.min(1, Math.abs(value) / 100);
  return meta.offsets[value < 0 ? 0 : 1].map(n => n * amount);
}
