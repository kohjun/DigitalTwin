import * as THREE from "three";

/** A tapered ceramic planter and a fan of individually folded, arching leaves. */
export function plantGeometry(w: number, d: number, h: number) {
  const vertices: number[] = [], triangles: number[] = [];
  const radius = Math.min(w, d) * .5;
  const pot = new THREE.LatheGeometry([
    [0, 0], [.61, 0], [.66, .005], [.68, .022], [.67, .028], [.63, .028],
    [.61, .017], [.52, .017], [.53, .034], [.56, .041], [.64, .074],
    [.69, .201], [.71, .205], [.71, .218], [.69, .222], [.635, .222],
    [.627, .216], [.62, .198], [0, .198],
  ].map(([r, y]) => new THREE.Vector2(r * radius, y * h)), 32);
  const face = (a: number, b: number, c: number, d: number) => triangles.push(a, b, c, c, b, d);
  for (let i = 0; i < 17; i++) {
    // The inner leaves reach upward, while older outer leaves hang over the rim.
    const age = i / 16;
    const angle = i * 2.39996 + .3;
    const c = Math.cos(angle), s = Math.sin(angle);
    const base = .055 + .16 * age;
    const bend = .16 + .33 * age;
    const reach = .49 + .47 * Math.sqrt(age);
    const shoulder = .765 - age * .44 + .034 * Math.sin(i * 4);
    const twist = .44 * Math.sin(3.7 * i);
    const point = (r: number, y: number, side: number) =>
      vertices.push((c * r - s * side) * w / 2, y * h, (s * r + c * side) * d / 2);
    for (let j = 0; j <= 5; j++) {
      const t = j / 5, girth = .027 - .015 * t;
      const row = vertices.length / 3;
      for (let k = 0; k < 5; k++) {
        const phase = 2 * Math.PI * k / 5;
        point(base + (bend - base) * t*t + girth * Math.cos(phase),
          .195 + (shoulder - .195) * t, girth * Math.sin(phase));
        const a = row + k, b = row + (k + 1) % 5;
        if (j) face(a - 5, a, b - 5, b);
      }
    }
    // Give the reverse side its own normals for low camera angles.
    for (const reverse of [false, true]) {
      for (let j = 0; j <= 8; j++) {
        const t = j / 8;
        const width = .009 + (.245 + .044 * Math.sin(i * 4.1)) * Math.sin(Math.PI * t) ** .8;
        const r = bend + (reach - bend) * t;
        const y = shoulder + (.235 - .322 * age) * t + (.038 + .11 * age) * Math.sin(Math.PI * t);
        const row = vertices.length / 3;
        for (const v of [-1, -.38, 0, .38, 1]) {
          const edge = Math.abs(v);
          const fold = width * (v * twist + .14 * edge - .5 * edge * edge + .04 * Math.sin(j * 3 + i) * edge);
          point(r - .22 * v * width, y + fold * .18, v * width + twist * .12 * t);
        }
        if (j) for (let k = row; k < row + 4; k++) {
          if (reverse) face(k - 5, k, k - 4, k + 1);
          else face(k - 5, k - 4, k, k + 1);
        }
      }
    }
  }
  const foliage = new THREE.BufferGeometry();
  foliage.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
  foliage.setIndex(triangles);
  foliage.computeVertexNormals();
  return { foliage, pot };
}
