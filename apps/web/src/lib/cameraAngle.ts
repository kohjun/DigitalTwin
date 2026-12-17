// Read only the primary image's ExifIFD. Never follow thumbnail, MakerNote
// or GPS pointers. All TIFF offsets must fit inside this one APP1 segment.
function focalLength(tiff: DataView): number | undefined {
  if (tiff.byteLength < 8) return;
  const order = tiff.getUint16(0);
  if (order !== 0x4949 && order !== 0x4d4d) return;
  const little = order === 0x4949;
  const word = (p: number) => tiff.getUint16(p, little);
  const long = (p: number) => tiff.getUint32(p, little);
  if (word(2) !== 42) return;
  function scalar(offset: number, tag: number, type: 3 | 4) {
    if (offset < 8 || offset + 2 > tiff.byteLength) return;
    const count = word(offset);
    if (offset + 2 + count * 12 + 4 > tiff.byteLength) return;
    for (let i = 0; i < count; i++) {
      const p = offset + 2 + i * 12;
      if (word(p) !== tag) continue;
      if (word(p + 2) !== type || long(p + 4) !== 1) return;
      return type === 3 ? word(p + 8) : long(p + 8);
    }
  }
  const primary = long(4);
  const exif = scalar(primary, 0x8769, 4);
  if (exif == null || exif === primary) return;
  return scalar(exif, 0xa405, 3);
}

/** Horizontal field of view in degrees. Pass the decoded image's displayed
 * width/height, so a 90° EXIF rotation is already reflected exactly once. */
export function photoAngle(bytes: Uint8Array, aspect: number): number | undefined {
  const end = Math.min(bytes.byteLength, 256 * 1024);
  if (!Number.isFinite(aspect) || aspect <= 0 || end < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return;
  let p = 2;
  while (p < end) {
    if (bytes[p] !== 0xff) return;
    while (p < end && bytes[p] === 0xff) p++;
    if (p >= end) return;
    const marker = bytes[p++];
    if (marker === 0 || marker === 0xda || marker === 0xd9 || marker === 0xd8) return;
    if (marker === 1 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (p + 2 > end) return;
    const size = bytes[p] * 256 + bytes[p + 1];
    if (size < 2 || p + size > end) return;
    if (marker === 0xe1 && size >= 16 && bytes[p+2] === 0x45 && bytes[p+3] === 0x78 &&
        bytes[p+4] === 0x69 && bytes[p+5] === 0x66 && bytes[p+6] === 0 && bytes[p+7] === 0) {
      const mm = focalLength(new DataView(bytes.buffer, bytes.byteOffset + p + 8, size - 8));
      if (!mm) return; // Zero means unknown. The physical focal length is not equivalent.
      const sensorWidth = Math.hypot(36, 24) * (aspect / Math.hypot(1, aspect));
      const angle = 360 / Math.PI * Math.atan(sensorWidth / (2 * mm));
      return angle >= 20 && angle <= 120 ? Math.round(angle * 10) / 10 : undefined;
    }
    p += size;
  }
}
