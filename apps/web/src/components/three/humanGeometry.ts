import * as THREE from "three";
import type { HumanKind } from "./humanProfiles.ts";

type Point = [x: number, y: number, z: number];
type Tint = number | [red: number, green: number, blue: number];
type Section = [height: number, halfWidth: number, halfDepth: number, z?: number, tint?: Tint, x?: number];
type Shape = (point: Point, row: number, side: number, front: number) => void;
type Detail = "full" | "distance";
type Contour = (x: number, y: number, z: number) => Point;

// Clothing fits the same moving shoulder and hip joints. Head and hair use a
// common deformation, so the skull remains inside the hairstyle in either LOD.
const proportions = {
  //             skull X/Z, face length, jaw, waist, chest, hip, hem drop
  boy:          [1.17, 1.12, 1.12, .96, 1.12, 1.01, 1.02, .026],
  girl:         [1.19, 1.14, 1.13, .91, 1.09, .97, 1.03, .044],
  teenBoy:      [1.04, 1.03, 1.02, .95, 1.04, 1.02, .99, .038],
  teenGirl:     [1.02, 1.01, 1.01, .89, .99, .96, 1.03, .027],
  man:          [1, 1, 1, 1, 1, 1, 1, 0],
  woman:        [.97, .98, .98, .88, .93, .95, 1.07, .065],
  olderMan:     [1.01, 1.02, 1.01, 1.05, 1.16, 1.03, 1.04, .041],
  olderWoman:   [.99, 1, 1, .94, 1.08, .99, 1.09, .084],
} satisfies Record<HumanKind, number[]>;

function skull(kind: HumanKind): Contour {
  const [width, depth, length, jaw] = proportions[kind];
  const child = kind === "boy" || kind === "girl";
  return (x, y, z) => {
    const jawWeight = Math.min(1, Math.max(0, (.16 - y) / .09));
    const nose = child && y < .18 ? Math.max(0, z - .106) * .44 : 0;
    return [x * width * (1 + (jaw - 1) * jawWeight), .33 - (.33 - y) * length, (z - nose) * depth];
  };
}

/** Surface rings and end caps use separate UV islands with welded shading normals. */
class Part {
  private positions: number[] = [];
  private colors: number[] = [];
  private uvs: number[] = [];
  private triangles: number[] = [];
  private welds = new Map<number, number>();
  private distant: boolean;

  constructor(detail: Detail) {
    this.distant = detail === "distance";
  }

  private vertex([x, y, z]: Point, tint: Tint, u = x * 3, v = y * 3) {
    this.positions.push(x, y, z);
    this.uvs.push(u, v);
    if (typeof tint === "number") this.colors.push(tint, tint, tint);
    else this.colors.push(...tint);
    return this.positions.length / 3 - 1;
  }

  loft(resolution: number, sections: Section[], shape?: Shape) {
    // Resample the same tailoring/anatomical contours at a lower angular resolution.
    const sides = this.distant ? Math.max(4, Math.ceil(resolution / 4) * 2) : resolution;
    const extent = (n: number) => Math.sin(Math.round(n / 4) * Math.PI * 2 / n);
    const widthScale = extent(resolution) / extent(sides);
    let previous = 0;
    sections.forEach(([y, width, depth, z = 0, tint = 1, x = 0], row) => {
      const start = this.positions.length / 3;
      const middle: Point = [0, 0, 0];
      const contour: Point[] = [];
      for (let i = 0; i < sides; i++) {
        // Back seam: keep the front uninterrupted. U repeats twice, V three times per metre.
        const angle = (i / sides - .5) * Math.PI * 2;
        const side = Math.sin(angle), front = Math.cos(angle);
        const p: Point = [x + width * side * widthScale, y, z + depth * front];
        shape?.(p, row, side, front);
        contour.push(p);
        this.vertex(p, tint, 2 * i / sides);
        for (let k = 0; k < 3; k++) middle[k] += p[k] / sides;
      }
      this.welds.set(this.vertex(contour[0], tint, 2), start);
      if (row) {
        for (let i = 0; i < sides; i++) {
          this.triangles.push(previous + i, previous + i + 1, start + i, previous + i + 1, start + i + 1, start + i);
        }
      }
      if (!row || row === sections.length - 1) {
        const cap = this.vertex(middle, tint, middle[0] * 3, middle[2] * 3);
        contour.forEach((p, i) => this.welds.set(this.vertex(p, tint, p[0] * 3, p[2] * 3), start + i));
        for (let i = 0; i < sides; i++) {
          const a = cap + 1 + i, b = cap + 1 + (i + 1) % sides;
          this.triangles.push(cap, row ? a : b, row ? b : a);
        }
      }
      previous = start;
    });
  }

  /** Small convex details face the viewer, even when mirrored about the centerline. */
  detail(tint: Tint, ...points: Point[]) {
    if (this.distant) return;
    const ids = points.map(p => this.vertex(p, tint));
    const [a, b, c] = points;
    if ((b[0] - a[0]) * (c[1] - a[1]) < (b[1] - a[1]) * (c[0] - a[0])) ids.reverse();
    for (let i = 2; i < ids.length; i++) this.triangles.push(ids[0], ids[i - 1], ids[i]);
  }

  // Deform every welded copy before normal generation. Preserve authored UVs
  // and index order for a single instanced crowd with shared morph targets.
  finish(warp?: Contour, start = 0) {
    if (warp) {
      for (let i = start; i < this.positions.length; i += 3) {
        const [x, y, z] = warp(this.positions[i], this.positions[i+1], this.positions[i+2]);
        this.positions[i] = x;
        this.positions[i+1] = y;
        this.positions[i+2] = z;
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(this.colors, 3));
    geometry.setAttribute("uv", new THREE.Float32BufferAttribute(this.uvs, 2));
    geometry.setIndex(this.triangles.map(index => this.welds.get(index) ?? index));
    geometry.computeVertexNormals();
    const n = geometry.attributes.normal;
    for (const [index, base] of this.welds) n.setXYZ(index, n.getX(base), n.getY(base), n.getZ(base));
    geometry.setIndex(this.triangles);
    return geometry;
  }

  get offset() { return this.positions.length; }
}

function torso(detail: Detail, kind: HumanKind) {
  const part = new Part(detail);
  const [, , , , waist, chest, hip, drop] = proportions[kind];
  const pullover = kind === "boy" || kind === "girl" || kind === "teenBoy" || kind === "teenGirl";
  part.loft(16, [
    [-.036, .159, .109, -.004, .55], [-.029, .166, .114, -.004, .8],
    [-.008, .166, .114, -.004], [.023, .163, .111, -.004, .93],
    [.102, .15, .102, -.004], [.185, .144, .101, -.003, .93],
    [.277, .154, .104, .002], [.36, .171, .114, .004],
    [.431, .185, .107, .002], [.47, .204, .093],
    [.499, .181, .08], [.522, .083, .071, 0, .94], [.525, .055, .05, 0, .57],
  ], (p, row, side, front) => {
    // The hem surrounds two moving hips, so it is rounder at the corners than the waist.
    if (row < 4) {
      const fullness = row === 3 ? .25 : .36;
      p[0] *= 1 + fullness * front * front;
      p[1] += .008 * side * side;
      p[2] += .113 * fullness * front * side * side;
    }
    if (row > 2 && row < 8) p[2] += .003 * Math.sin(13 * side + row * .35) * front;
  });
  // Turned collar, front fastening and two small tonal buttons.
  part.loft(12, [[.505, .078, .074, 0, .56], [.536, .07, .066, 0, .91], [.54, .064, .062, 0, .74]],
    (p, row, _, front) => {
      if (pullover) {
        // Rolled collar with a gathered hood on the back.
        const back = Math.max(0, -front);
        p[0] *= 1.24;
        p[1] += back * (row ? .044 : -.08);
        p[2] -= back * (row === 2 ? .049 : .089);
      } else if (kind === "olderWoman" || kind === "olderMan") {
        p[0] *= 1.14;
        p[1] += row * .009;
      }
    });
  for (const s of [-1, 1]) {
    part.detail(.72, [.004 * s, .501, .091], [.058 * s, .54, .04],
      [.094 * s, .506, .074], [.062 * s, .457, .104]);
    part.detail(.52, [.004 * s, .501, .091], [.062 * s, .457, .104], [.012 * s, .471, .108]);
  }
  part.detail(.75, [-.011, .462, .103], [.011, .462, .103], [.011, .354, .123], [-.011, .354, .123]);
  for (const [y, z] of [[.432, .111], [.383, .12]]) {
    part.detail(.33, [-.005, y, z], [0, y - .005, z + .001], [.005, y, z], [0, y + .005, z - .001]);
  }
  return part.finish((x, y, z) => {
    const bottom = Math.max(0, 1 - Math.max(0, y) / .16);
    const middle = Math.max(0, 1 - Math.abs(y - .18) / .18);
    const upper = Math.max(0, 1 - Math.abs(y - .36) / .11);
    const scale = 1 + bottom * (hip-1) + middle * (waist-1) + upper * (chest-1);
    return [x * scale, y - bottom * drop, z * scale + (kind === "olderMan" ? middle * .015 : 0)];
  });
}

function head(detail: Detail, kind: HumanKind) {
  const part = new Part(detail);
  part.loft(10, [[-.044, .064, .057, 0, .72], [.012, .05, .051, -.006, .82],
    [.062, .049, .056, -.008, .74], [.11, .062, .065, -.01, .65]]);
  const face = part.offset;
  // A defined chin transitions into a broader cheek plane and a gently recessed eye line.
  part.loft(16, [
    [.056, .026, .039, .038, .81], [.069, .05, .064, .03, .94],
    [.095, .069, .094, .007], [.128, .081, .103, 0],
    [.157, .088, .106, -.004], [.178, .088, .104, -.005, .94],
    [.195, .089, .109, -.005], [.226, .088, .106, -.006],
    [.259, .078, .089, -.008, .9], [.284, .058, .056, -.008, .82], [.294, .032, .032, -.008, .74],
  ], (p, row, _, front) => {
    if (front > 0 && row < 9) p[2] += .038 * front * (1 - front);
  });
  const blush: Tint = [1, .76, .69];
  part.loft(8, [[.13, .009, .008, .101, blush], [.139, .016, .017, .108, blush],
    [.148, .013, .019, .11], [.171, .009, .011, .101], [.195, .009, .01, .095]]);
  if (detail === "distance") return part.finish(skull(kind), face);
  for (const s of [-1, 1]) {
    part.loft(6, [[.124, .009, .01, -.002, blush, s * .086],
      [.148, .016, .019, -.006, blush, s * .087], [.172, .013, .015, -.007, .96, s * .087],
      [.18, .007, .009, -.01, .94, s * .086]]);
    part.detail([.11, .08, .065], [s * .021, .176, .1], [s * .033, .182, .098],
      [s * .047, .179, .092], [s * .038, .17, .098], [s * .027, .17, .1]);
    part.detail(.94, [s * .029, .179, .101], [s * .033, .18, .101],
      [s * .034, .176, .101], [s * .03, .175, .101]);
    part.detail([.18, .12, .095], [s * .016, .192, .105], [s * .04, .199, .099],
      [s * .058, .193, .088], [s * .04, .194, .1]);
    part.detail([.58, .24, .18], [0, .105, .106], [s * .024, .111, .103], [0, .112, .106]);
  }
  return part.finish(skull(kind), face);
}

function hair(detail: Detail, kind: HumanKind) {
  const part = new Part(detail);
  const bob = kind === "girl" || kind === "woman";
  const tied = kind === "teenGirl" || kind === "olderWoman";
  const cropped = kind === "olderMan" || kind === "boy";
  // Shape the lower contour around the ears and nape. Offset the upper sections for a side part.
  part.loft(20, [
    [.16, .084, .099, -.009, .54], [.177, .094, .114, -.006, .78],
    [.24, .098, .117, -.006, .88], [.279, .091, .103, -.002, .97, .004],
    [.304, .073, .083, .001, 1, .011], [.321, .047, .055, .007, .94, .016],
    [.33, .018, .024, .011, .91, .018],
  ], (p, row, side, front) => {
    const sweep = front > 0 ? front * (.088 - .04 * side + .01 * Math.sin(5 * side)) : .077 * front;
    if (row <= 1) p[1] += sweep;
    if (row === 2) p[1] += .4 * sweep;
    if (row > 0 && row < 5 && front > 0) {
      const parting = Math.exp(-Math.pow((side + .51 - row * .054) * 7, 2));
      p[2] += front * (.01 - .011 * parting);
      p[1] -= .006 * parting;
    }
    if (row <= 2) {
      const blend = row === 2 ? .19 : row === 1 ? .67 : 1;
      const fringe = Math.max(0,front);
      const back = Math.max(0,-front);
      if (bob) {
        // The lower hair rings wrap the nape, then rise to uncover the face.
        const fall = kind === "girl" ? .108 : .166;
        const forward = Math.max(0,1 - 1.55 * fringe);
        const curl = Math.sin(12 * side) * .009;
        p[0] *= 1 + blend * forward * (kind === "girl" ? .27 : .34);
        p[2] -= back * blend * (.024 + curl);
        p[1] += blend * (forward * (curl * (1 - back) - fall + back * .052)
          - fringe * (kind === "girl" ? .033 - side * .035 : .007 + side * .018));
      } else if (tied) {
        p[1] += blend * (.017 * fringe + .025 * back + .021 * side * fringe);
        p[2] -= blend * back * .02;
      } else if (kind === "teenBoy") {
        p[1] -= blend * fringe * (.024 - .057 * side + .013 * Math.cos(9 * side));
        p[0] *= 1 + .07 * blend;
      } else if (cropped) {
        p[1] += blend * (kind === "olderMan" ? .028 * fringe + .03 * side * side : -.023 * fringe);
      }
    }
    if (cropped || tied) p[0] -= Math.max(0,row-2) * .004;
    if (kind === "olderMan") p[2] -= (row > 1 ? .021 : .013) * Math.max(0, front);
  });
  // One additional loft becomes a high ponytail, a low bun, or a lock over
  // the crown. The styling changes only the vertex positions.
  const lock: Section[] = kind === "teenGirl" ? [
    [-.057,.02,.018,-.158,.79,.017], [.006,.035,.033,-.172,.9,.012],
    [.144,.042,.043,-.164,1], [.245,.042,.05,-.125,.96], [.274,.031,.034,-.091,.85],
  ] : kind === "olderWoman" ? [
    [.049,.021,.02,-.123,.79], [.066,.048,.05,-.124,.9],
    [.106,.061,.06,-.126,1], [.147,.051,.051,-.124,.96], [.166,.026,.027,-.126,.85],
  ] : [
    [.254,.037,.028,.051,.79,-.024], [.276,.048,.044,.06,.9,-.023],
    [.291,.049,.039,.055,1,-.02], [.308,.032,.028,.046,.96,-.013],
    [.317,.015,.015,.034,.85,-.006],
  ];
  part.loft(6, lock, (p, _, side) => {
    if (kind === "olderMan") {
      p[2] -= .092;
      p[0] += .028;
    } else if (kind === "teenBoy") {
      p[0] += .024;
      p[2] -= .008;
      p[1] += .002;
    } else if (kind === "boy" || bob) {
      p[1] -= .015;
      p[2] += .009 * side;
    }
  });
  return part.finish(skull(kind));
}

function arm(detail: Detail) {
  const part = new Part(detail);
  // A relaxed sleeve bends back at the elbow and tapers into the shirt cuff.
  part.loft(10, [
    [-.425, .033, .036, 0, .69], [-.414, .038, .04, -.003, .91],
    [-.391, .038, .041, -.006, .84], [-.385, .036, .04, -.006, .66],
    [-.356, .043, .047, -.01], [-.297, .049, .052, -.02],
    [-.252, .047, .05, -.027, .82], [-.23, .05, .054, -.028, .94],
    [-.15, .054, .057, -.019], [-.064, .058, .065, -.005],
    [-.021, .061, .07], [.011, .047, .055], [.025, .021, .032],
  ]);
  return part.finish();
}

function hand(detail: Detail) {
  const part = new Part(detail);
  part.loft(8, [
    [-.115, .01, .014, .014, .87], [-.104, .018, .03, .012],
    [-.078, .022, .038, .008], [-.05, .025, .041, .007],
    [-.026, .026, .036, .004], [.004, .026, .03, 0, .91], [.019, .024, .025, -.001, .8],
  ]);
  part.loft(6, [[-.07, .008, .01, .048, .93], [-.059, .013, .014, .047],
    [-.039, .015, .017, .037], [-.018, .014, .012, .022]]);
  return part.finish();
}

function thigh(detail: Detail) {
  const part = new Part(detail);
  part.loft(10, [
    [-.398, .035, .039, .007, .8], [-.374, .054, .062, .008], [-.337, .058, .065, .006],
    [-.287, .059, .07, .002, .94], [-.21, .065, .078, .003],
    [-.136, .073, .086, 0], [-.078, .079, .089, -.004], [-.014, .076, .076, -.004, .86],
    [.035, .056, .049, -.003, .74],
  ]);
  return part.finish();
}

function shin(detail: Detail) {
  const part = new Part(detail);
  part.loft(10, [
    [-.365, .042, .046, 0, .58], [-.325, .044, .046, 0, .74],
    [-.318, .049, .051, -.002, .9], [-.306, .05, .054, 0],
    [-.278, .045, .048, 0, .85], [-.215, .049, .056, -.008],
    [-.13, .056, .068, -.013], [-.081, .054, .063, -.009, .96],
    [-.034, .051, .06, 0, .89], [.005, .054, .061, .006], [.038, .035, .04, .004],
  ]);
  // Broad rounded toe box, slimmer heel, a raised instep and a contrasting welt.
  const shoe: Shape = (p, _, side, front) => {
    p[0] *= (1 + .13 * front) * (1.16 - .16 * side * side);
    p[2] += .017 * front * (1 - Math.abs(front));
  };
  part.loft(12, [[-.425, .052, .109, .047, .19], [-.416, .056, .114, .047, .34],
    [-.404, .056, .114, .047, .91]], shoe);
  part.loft(12, [[-.405, .055, .112, .047, .28], [-.384, .054, .111, .047, .35],
    [-.369, .052, .094, .032, .43], [-.349, .049, .068, .012, .49],
    [-.334, .046, .053, 0, .3]], shoe);
  for (let i = 0; i < 3; i++) {
    const y = -.365 + i * .0055, z = .12 - i * .013;
    part.detail(.85, [-.024, y, z], [.024, y, z], [.023, y + .003, z - .006], [-.023, y + .003, z - .006]);
  }
  return part.finish();
}

/** One set per rig/batch, owned and disposed by the caller. Y up, +Z forward, metres. */
export function humanGeometry(detail: Detail = "full", kind: HumanKind = "man") {
  return {
    torso: torso(detail, kind), head: head(detail, kind), hair: hair(detail, kind), arm: arm(detail),
    hand: hand(detail), thigh: thigh(detail), shin: shin(detail),
  };
}
