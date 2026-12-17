type Station = {
  id: number; start: number; end: number; extracted: number;
  width: number; height: number; fx: number; fy: number; cx: number; cy: number;
  focus: number; offsets: number[][]; rotation: number[]; center: number[];
  path: number[][]; photoBytes: number;
  frames?: { rotation: number[]; photoBytes: number }[];
};
type Header = {
  version: number; count: number; previewCount: number;
  points: number; error: number; missing: number[]; cloud: number[][];
  stations: Station[]; links: { a: number; b: number; tracks: number }[];
};
const vector = (a: number[], n = 3) => Array.isArray(a) && a.length === n && a.every(Number.isFinite);
const integer = (n: number, min = 1, max = 2_000_000) => Number.isInteger(n) && n >= min && n <= max;
const clipId = (n: number) => integer(n, 1, 8);

export function decodeReconstruction(buffer: ArrayBuffer) {
  const invalid = new Error("복원 파일을 읽지 못했어요. 연결된 구간이 있는 .gmap 파일을 선택하세요.");
  const view = new DataView(buffer);
  if (buffer.byteLength < 12 || buffer.byteLength > 96 * 1024 ** 2 || view.getUint32(0) !== 0x474d5231) throw invalid;
  const start = 8 + view.getUint32(4, true);
  if (start > 8 + 2 ** 20 || start % 4 || start >= buffer.byteLength) throw invalid;
  let m: Header;
  try { m = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, start - 8))); }
  catch { throw invalid; }
  if (m?.version !== 1 || !integer(m.count, 0) || !integer(m.previewCount, 0, m.count) ||
      !integer(m.points) || !Number.isFinite(m.error) || m.error < 0 ||
      !Array.isArray(m.cloud) || !integer(m.cloud.length, 1, 8000) || !m.cloud.every(p => vector(p, 6)) ||
      !Array.isArray(m.missing) || !m.missing.every(clipId) ||
      !Array.isArray(m.links) || !integer(m.links.length, 1, 28) ||
      !Array.isArray(m.stations) || !integer(m.stations.length, 2, 8)) throw invalid;
  const ids = new Set<number>();
  let cursor = start + (m.count + m.previewCount) * 40;
  function readPhoto(size: number) {
    if (!integer(size, 4, 8_000_000) || cursor + size > buffer.byteLength ||
        view.getUint16(cursor) !== 0xffd8 || view.getUint16(cursor + size - 2) !== 0xffd9) throw invalid;
    cursor += size;
    return new Blob([new Uint8Array(buffer, cursor - size, size)], { type: "image/jpeg" });
  }
  const photos = m.stations.map(s => {
    if (!s || !clipId(s.id) || ids.has(s.id) || !integer(s.extracted, 3, 256) ||
        !vector(s.center) || !vector(s.rotation, 9) || !Array.isArray(s.path) ||
        !integer(s.path.length, 3, s.extracted) || !s.path.every(p => vector(p)) ||
        !Array.isArray(s.offsets) || s.offsets.length !== 2 || !s.offsets.every(p => vector(p)) ||
        ![s.start, s.end, s.fx, s.fy, s.cx, s.cy, s.focus].every(Number.isFinite) ||
        s.start < 0 || s.end <= s.start || Math.min(s.fx, s.fy, s.focus) <= 0 ||
        ![s.width, s.height].every(n => integer(n, 1, 4096))) throw invalid;
    ids.add(s.id);
    return readPhoto(s.photoBytes);
  });
  const sequences = m.stations.map(s => {
    if (s.frames === undefined) return [];
    if (!Array.isArray(s.frames) || s.frames.length !== s.path.length) throw invalid;
    return s.frames.map(f => {
      if (!f || !vector(f.rotation, 9)) throw invalid;
      return readPhoto(f.photoBytes);
    });
  });
  if (cursor !== buffer.byteLength || new Set([...ids, ...m.missing]).size !== ids.size + m.missing.length ||
      !m.links.every(l => l && ids.has(l.a) && ids.has(l.b) && l.a !== l.b && integer(l.tracks, 1, m.points))) throw invalid;
  const seen = new Set([m.stations[0].id]);
  for (let i = 0; i < ids.size; i++) for (const { a, b } of m.links) {
    if (seen.has(a) || seen.has(b)) { seen.add(a); seen.add(b); }
  }
  if (seen.size !== ids.size) throw invalid;
  return { ...m, photos, sequences, world: new Float32Array(buffer, start, (m.count + m.previewCount) * 10) };
}
export type Reconstruction = ReturnType<typeof decodeReconstruction>;

// Reproject at the measured pose. Only the full model is needed at a recorded stop.
export function stationScene(model: Reconstruction, index: number, frame?: number) {
  const s = model.stations[index], src = model.world;
  const pose = frame === undefined ? undefined : s.frames?.[frame];
  if (frame !== undefined && !pose) throw new RangeError("등록되지 않은 촬영 위치입니다.");
  const r = pose?.rotation ?? s.rotation, c = frame === undefined ? s.center : s.path[frame];
  const previewCount = pose ? 0 : model.previewCount;
  const n = model.count + previewCount;
  const output = new Float32Array(n * 10);
  const from = new Uint32Array(src.buffer, src.byteOffset, src.length);
  const to = new Uint32Array(output.buffer);
  const depth = new Float32Array(n);
  // Other clips can contain splats behind this camera. Exclude the entire
  // near slab for the full travel range so they cannot cross the pinhole.
  const near = (pose ? 0 : Math.max(0, ...s.offsets.map(offset => offset[2]))) + 0.2 * s.focus;
  const dot = (row: number, x: number, y: number, z: number) => r[row]*x + r[row+1]*y + r[row+2]*z;
  for (let i = 0; i < n; i++) {
    const k = i * 10;
    depth[i] = dot(6, src[k]-c[0], src[k+1]-c[1], src[k+2]-c[2]);
  }
  for (const [base, size] of [[0, model.count], [model.count, previewCount]]) {
    const order = Uint32Array.from({ length: size }, (_, i) => base + i);
    order.sort((a,b) => depth[b] - depth[a]);
    for (let j = 0; j < size; j++) {
      const i = order[j], k = i * 10, out = (base + j) * 10;
      if (depth[i] <= near) continue;
      const x = src[k]-c[0], y = src[k+1]-c[1], z = src[k+2]-c[2];
      const px = dot(0,x,y,z), py = dot(3,x,y,z);
      // Ellipses far outside this camera's frustum can project across the
      // entire image. Leave a margin for travel and edge contributions.
      const u = (s.fx * px / depth[i] + s.cx) / s.width;
      const v = (s.fy * py / depth[i] + s.cy) / s.height;
      if (u < -0.25 || u > 1.25 || v < -0.25 || v > 1.25) continue;
      output[out] = px;
      output[out+1] = py;
      output[out+2] = depth[i];
      // Upper triangular entries of R Σ Rᵀ.
      let field = out + 3;
      for (let row = 0; row < 9; row += 3) {
        const a = dot(row,src[k+3],src[k+4],src[k+5]);
        const b = dot(row,src[k+4],src[k+6],src[k+7]);
        const d = dot(row,src[k+5],src[k+7],src[k+8]);
        for (let col = row; col < 9; col += 3) output[field++] = dot(col,a,b,d);
      }
      to[out+9] = from[k+9];
    }
  }
  return { meta: { ...s, center: c, rotation: r, version: 1, count: model.count, previewCount },
    splats: new Uint8Array(output.buffer), photo: frame === undefined ? model.photos[index] : model.sequences[index][frame] };
}
