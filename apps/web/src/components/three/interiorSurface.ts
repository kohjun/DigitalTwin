import * as THREE from "three";
import type { LayoutDoc } from "@/lib/api";

type Finish = NonNullable<LayoutDoc["appearance"]>["floor_finish"];
type RoomSurface = Exclude<Finish, "oak"> | "planks" | "plaster";
export type Surface = RoomSurface | "oak" | "linen" | "metal" | "leather";

export function floorSurface(finish: Finish): RoomSurface {
  return finish === "oak" ? "planks" : finish;
}

export function interiorSurface(preset: string): Surface | undefined {
  switch (preset) {
    case "chair_wood": case "bar_stool": case "bookcase": case "partition_wall": case "bar_counter_oak":
    case "table": case "table_party": case "table_round": case "table_high_round":
      return "oak";
    case "armchair": case "sofa_3seat": case "beanbag": case "linen_curtain": case "woven_rug":
      return "linen";
  }
}

const tau = Math.PI * 2;
const clampByte = (n: number) => Math.max(0, Math.min(255, Math.round(n)));

// Both fields are periodic in u and v. The same relief drives color, roughness and normals.
function oak(u: number, v: number) {
  const x = tau * u, y = tau * v;
  const knot = Math.hypot(.58 * Math.sin((x - 2) / 2), 2.8 * Math.sin((y - 3.7) / 2));
  const growth = 17 * y + 2.6 * Math.sin(x + Math.sin(y * 2)) + 1.5 * Math.sin(x * 2 - y * 3)
    + .43 * Math.sin(x * 4 + y * 7) + 2.6 * Math.exp(-knot * 4);
  const pores = Math.pow(.5 + .5 * Math.cos(growth), 8);
  const fibers = Math.sin(4 * growth + Math.sin(y * 9 + x)) * .12 + Math.sin(7 * growth - x * 2) * .08;
  return .32 * Math.sin(growth) + fibers - .71 * pores + .17 * Math.sin(5 * y + Math.sin(x))
    + Math.exp(-knot * 6) * (.56 * Math.cos(knot * 70) - .65);
}

function linen(u: number, v: number) {
  const x = u * tau, y = v * tau;
  const warp = 32 * x + .22 * Math.sin(y * 4 + x * 7);
  const weft = 32 * y + .2 * Math.sin(x * 3 - y * 4);
  const over = .5 + .5 * Math.cos((warp + weft) * .5);
  return Math.cos(warp) * over + Math.cos(weft) * (1 - over) +
    .14 * Math.sin(7 * x + 3 * Math.sin(y)) + .09 * Math.cos(12 * y + Math.sin(x));
}

// Square 2.4 m room samples and smaller furniture swatches. Only joints need 512 px.
// Keep the swatches close to white: the user's base colour multiplies each map.
const finishes = {
  planks:   { size:512, base:238, contrast:23, rough:223, strength:.36 },
  stone:    { size:512, base:244, contrast:19, rough:218, strength:.27 },
  concrete: { size:256, base:240, contrast:21, rough:231, strength:.31 },
  grass:    { size:256, base:226, contrast:32, rough:235, strength:.46 },
  plaster:  { size:256, base:249, contrast:15, rough:239, strength:.18 },
  metal:    { size:256, base:235, contrast:29, rough:199, strength:.24 },
  leather:  { size:256, base:237, contrast:32, rough:222, strength:.42 },
} satisfies Record<Exclude<Surface,"oak"|"linen">, object>;

/** Smooth, periodic value noise. Each coordinate wraps inside its own lattice. */
function clouds(cols: number, rows: number, random: () => number) {
  const lattice = Float32Array.from({ length: cols * rows }, random);
  return (u: number, v: number) => {
    const x = u * cols, y = v * rows;
    const ix = Math.floor(x), iy = Math.floor(y);
    const x1 = (ix + 1) % cols, next = ((iy + 1) % rows) * cols;
    const dx = x - ix, dy = y - iy, offset = iy * cols;
    const a = dx * dx * (3 - 2 * dx), b = dy * dy * (3 - 2 * dy);
    const top = lattice[offset + ix] * (1 - a) + lattice[offset + x1] * a;
    const bottom = lattice[next + ix] * (1 - a) + lattice[next + x1] * a;
    return top * (1 - b) + bottom * b;
  };
}

function reliefField(surface: keyof typeof finishes) {
  let seed = 73;
  const random = () => {
    seed = (1664525 * seed + 1013904223) >>> 0;
    return seed / 2147483648 - 1;
  };
  const broad = clouds(5, 5, random);
  const fine = clouds(23, 23, random);
  if (surface === "metal") {
    // Long, parallel passes of the brush with fine scratches across each pass.
    const grain = clouds(4, 184, random), hairlines = clouds(1, 256, random);
    return (u:number,v:number) => .54*grain(u,v) + .29*hairlines(u,v) + .14*broad(u,v);
  }
  if (surface === "leather") {
    // A periodic field of offset cells. The two closest centres are almost
    // equidistant along the fine creases between the raised grains.
    const n=26;
    const cells=Array.from({length:n*n},()=>[.5+.39*random(),.5+.39*random()]);
    return (u:number,v:number) => {
      const x=u*n,y=v*n;
      let nearest=Infinity,second=Infinity;
      for(let row=Math.floor(y)-1;row<=Math.floor(y)+1;row++){
        for(let col=Math.floor(x)-1;col<=Math.floor(x)+1;col++){
          const p=cells[((row+n)%n)*n+(col+n)%n];
          const d=(col+p[0]-x)**2+(row+p[1]-y)**2;
          if(d<nearest){second=nearest;nearest=d;}
          else if(d<second)second=d;
        }
      }
      return .29*fine(u,v)+.17*random()-.84*Math.max(0,1-6*(second-nearest));
    };
  }
  if (surface === "planks") {
    const grain = clouds(8, 80, random);
    return (u: number, v: number) => {
      const row = Math.floor(v * 16);
      // 150 mm boards with staggered end joints on a 1.2 m module.
      const along = (u * 2 + row * .37) % 2;
      if (v * 16 - row < 16 / finishes.planks.size || along % 1 < 2 / finishes.planks.size) return -2.55;
      const shade = ((row * 19 + Math.floor(along) * 13) % 31 - 15) * .027;
      const wave = tau * (v * 89 + .48 * grain(u, v) + .15 * fine(u, v)) + row;
      return shade + .22 * Math.sin(wave) + .09 * Math.sin(2 * wave) + .12 * random();
    };
  }
  if (surface === "stone") {
    return (u: number, v: number) => {
      // 600 mm tiles. Narrow mineral veins bend through the mottling.
      if ((u * 4) % 1 < 4 / finishes.stone.size || (v * 4) % 1 < 4 / finishes.stone.size) return -2.6;
      const tile = Math.floor(u * 4) + 4 * Math.floor(v * 4);
      const flecks = .13 * random() + .21 * fine(u, v);
      const field = broad(u, v);
      const vein = Math.max(0, 1 - 13 * Math.abs(field + .12 * flecks - .35));
      return .29 * field + flecks - .46 * vein + ((tile * 7 % 13) - 6) * .036;
    };
  }
  if (surface === "grass") {
    const blades = clouds(196, 61, random);
    return (u: number, v: number) =>
      .41 * broad(u, v) + .23 * fine(u, v) + .59 * blades(u, v) + .44 * random();
  }
  if (surface === "concrete") {
    return (u: number, v: number) => {
      const grit = random();
      return .56 * broad(u, v) + .22 * fine(u, v) + (grit < -.96 ? -1.54 : .31 * grit);
    };
  }
  const trowel = clouds(16, 44, random);
  return (u: number, v: number) => .24 * broad(u, v) + .2 * trowel(u, v) + .34 * random();
}

function makeMaps(surface: Surface) {
  const wood = surface === "oak";
  const finish = wood || surface === "linen" ? undefined : finishes[surface];
  const size = finish?.size ?? (wood ? 256 : 128);
  const relief = new Float32Array(size * size);
  const albedo = new Uint8Array(size * size * 4);
  const normals = new Uint8Array(albedo.length);
  const roughness = new Uint8Array(albedo.length);
  const field = wood ? oak : surface === "linen" ? linen : reliefField(surface);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) relief[y * size + x] = field(x / size, y / size);
  }
  const at = (x: number, y: number) => relief[((y + size) % size) * size + (x + size) % size];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4, h = at(x, y);
      const dx = (at(x - 1, y) - at(x + 1, y)) * (wood ? .13 : .2);
      const dy = (at(x, y - 1) - at(x, y + 1)) * (wood ? .36 : .2);
      const scale = 127 / Math.sqrt(dx * dx + dy * dy + 1);
      const color = finish ? finish.base + h * finish.contrast : 241 + h * (wood ? 30 : 16);
      const rough = clampByte(finish ? finish.rough - h * 23 : (wood ? 207 : 237) - h * (wood ? 38 : 15));
      // Write packed pixels in place, avoiding three short-lived arrays per texel.
      albedo[i + 1] = clampByte(color);
      albedo[i] = wood ? clampByte(color + 5) : albedo[i + 1];
      albedo[i + 2] = wood ? clampByte(color - 6) : albedo[i + 1];
      normals[i] = clampByte(128 + dx * scale);
      normals[i + 1] = clampByte(128 + dy * scale);
      normals[i + 2] = clampByte(128 + scale);
      roughness[i] = roughness[i + 1] = roughness[i + 2] = rough;
      roughness[i + 3] = normals[i + 3] = albedo[i + 3] = 255;
    }
  }
  function tile(bytes: Uint8Array, colorSpace: THREE.ColorSpace) {
    const map = new THREE.DataTexture(bytes, size, size, THREE.RGBAFormat);
    map.colorSpace = colorSpace;
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    map.minFilter = THREE.LinearMipmapLinearFilter;
    map.magFilter = THREE.LinearFilter;
    map.generateMipmaps = true;
    map.anisotropy = 4;
    map.needsUpdate = true;
    return map;
  }
  const strength = finish?.strength ?? (wood ? .3 : .46);
  return {
    map: tile(albedo, THREE.SRGBColorSpace), normalMap: tile(normals, THREE.NoColorSpace),
    roughnessMap: tile(roughness, THREE.NoColorSpace), normalScale: new THREE.Vector2(strength, strength),
  };
}

// Lazy immutable sets shared across placements and views. Never dispose per mesh.
const cache: Partial<Record<Surface, ReturnType<typeof makeMaps>>> = {};
export function surfaceMaps(surface: Surface) {
  return cache[surface] ??= makeMaps(surface);
}

/** Project in model metres before placement. Split at triangle boundaries to avoid smearing at corners. */
export function projectedSurface(source: THREE.BufferGeometry, surface: Surface, transform?: THREE.Matrix4, draped = false) {
  const geometry = source.index ? source.toNonIndexed() : source.clone();
  const positions = geometry.attributes.position;
  const uv = new THREE.Float32BufferAttribute(new Float32Array(positions.count * 2), 2);
  const points = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const a = new THREE.Vector3(), b = new THREE.Vector3();
  const width = surface==="oak" ? 1.36 : surface==="metal" ? .48 :
    surface==="linen" || surface==="leather" ? .16 : 2.4;
  const depth = surface==="oak" ? .42 : surface==="metal" ? .18 : width;
  for (let i = 0; i < positions.count; i += 3) {
    for (let j = 0; j < 3; j++) {
      points[j].fromBufferAttribute(positions, i + j);
      if (transform) points[j].applyMatrix4(transform);
    }
    const normal = a.subVectors(points[1], points[0]).cross(b.subVectors(points[2], points[0]));
    const nx = Math.abs(normal.x), ny = Math.abs(normal.y), nz = Math.abs(normal.z);
    for (let j = 0; j < 3; j++) {
      const { x, y, z } = points[j];
      if (draped || nz >= Math.max(nx, ny)) uv.setXY(i + j, x / width, y / depth);
      else if (ny >= nx) uv.setXY(i + j, x / width, -z / depth);
      else uv.setXY(i + j, -z / width, y / depth);
    }
  }
  geometry.setAttribute("uv", uv);
  return geometry;
}

/** Only our own untextured catalog meshes qualify. Authored maps and uploads stay untouched. */
export function catalogSurface(id: string, url: string, material: THREE.Material | THREE.Material[]) {
  if (url !== `/assets/props/${id}.glb` || !(material instanceof THREE.MeshStandardMaterial) ||
      Object.values(material).some(value => value instanceof THREE.Texture)) return;
  if (id === "cafe_party_table" || id === "cafe_chair_wood" || id === "bar_counter_oak") return "oak";
  if (id === "lounge_sofa_linen") return "linen";
}
