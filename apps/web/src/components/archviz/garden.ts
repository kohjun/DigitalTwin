import * as THREE from "three";
import { surfaceMaps } from "../three/interiorSurface.ts";

const tau = Math.PI * 2;
const ground = -.25;
const up = new THREE.Vector3(0, 1, 0);
const round = (i: number) => new THREE.Quaternion().setFromAxisAngle(up, i);

/** Bent, double-sided leaves. Darken the base of each blade and the underside of each crown. */
function foliage(rand: () => number, count: number, grass = false) {
  const points: number[] = [], colors: number[] = [], index: number[] = [];
  for (let i = 0; i < count; i++) {
    const a = i * 2.39996 + rand() * .25, c = Math.cos(a), s = Math.sin(a);
    const radius = Math.sqrt(rand());
    const r = grass ? .22 * radius : radius * (.58 + .29 * rand());
    const length = grass ? .15 + .63 * radius : .21 + .17 * rand();
    const h = grass ? 0 : (.29 + .52 * rand()) * (1 - .64 * radius ** 2);
    const lift = grass ? .76 + .42 * rand() : .08 + rand() * .28;
    const tilt = grass ? .7 * radius : .04 + .47 * rand() * radius;
    const width = grass ? .015 + rand() * .03 : .057 + .089 * rand();
    const shade = (.64 + .52 * rand()) * (grass ? 1 : .6 + h);
    const point = (t: number, side: number) => {
      const d = r + length * (grass ? t * t : t);
      points.push(c * d - s * side, h + t * (lift - t * tilt) + side * .43, s * d + c * side);
      const v = shade * (.42 + .71 * t);
      colors.push(v, v, v * .94);
    };
    const j = points.length / 3;
    point(0, 0);
    point(.47, -width);
    point(.51, width);
    point(1, 0);
    index.push(j, j + 1, j + 2, j + 1, j + 3, j + 2);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

function map(size: number, pixel: (u: number, v: number) => number[], color = false) {
  const bytes = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const u = (i % size) / size, v = Math.floor(i / size) / size;
    bytes.set(pixel(u, v), i * 4);
  }
  const texture = new THREE.DataTexture(bytes, size, size, THREE.RGBAFormat);
  texture.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

/** Independent landscaped plinth. Everything, including the pool, follows the garden transform. */
export function buildGarden() {
  const garden = new THREE.Group();
  garden.name = "Garden";
  // Stable silhouettes and lighting when the scene is rebuilt or scrubbed backwards.
  let seed = 93284;
  const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const batches: (() => void)[] = [], meshes: THREE.InstancedMesh[] = [];
  function batch(name: string, geo: THREE.BufferGeometry, material: THREE.Material, cast = false) {
    const matrices: THREE.Matrix4[] = [], colors: THREE.Color[] = [];
    batches.push(() => {
      const mesh = new THREE.InstancedMesh(geo, material, matrices.length);
      mesh.name = name;
      mesh.castShadow = cast;
      mesh.receiveShadow = !material.transparent;
      for (let i = 0; i < matrices.length; i++) {
        mesh.setMatrixAt(i, matrices[i]);
        mesh.setColorAt(i, colors[i]);
      }
      meshes.push(mesh);
      garden.add(mesh);
    });
    return (color: string | THREE.Color, x: number, y: number, z: number, w: number, h: number,
            d: number, rotation = new THREE.Quaternion()) => {
      matrices.push(new THREE.Matrix4().compose(new THREE.Vector3(x,y,z), rotation, new THREE.Vector3(w,h,d)));
      colors.push(new THREE.Color(color));
    };
  }

  const mottling = map(256, (u, v) => {
    const coarse = Math.sin(37 * u + 2 * Math.sin(39 * v)) + Math.sin(26 * v + 1.8 * Math.sin(22 * u));
    const k = 229 + 7 * coarse + rand() * 12;
    return [k, k, k, 255];
  }, true);
  const fade = map(64, (u, v) => [255, 255, 255, 255 * Math.max(0, 1 - 4 * ((u-.5)**2 + (v-.5)**2))**2]);
  const ripples = map(256, (u, v) => {
    const swell = Math.cos(91 * v + Math.sin(u * 51)) + Math.sin(41 * u + Math.cos(v * 69));
    const dx = Math.sin(u * 165 + v * 63 + 1.6 * swell) * .035;
    const dz = Math.sin(v * 122 + u * 23 + 2 * swell) * .085 + .031 * swell;
    return [128 + 127 * dx, 128 + 127 * dz, 254, 255];
  });
  const stone = batch("Limestone", new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({
    map: mottling, roughness: .85,
  }), true);
  const boards = batch("Teak deck", new THREE.BoxGeometry(),
    new THREE.MeshStandardMaterial({ ...surfaceMaps("oak"), roughness: .81 }), true);
  const brass = batch("Path lighting", new THREE.BoxGeometry(),
    new THREE.MeshStandardMaterial({ metalness: .53, roughness: .36 }), true);
  const lit = batch("Amber diffusers", new THREE.BoxGeometry(),
    new THREE.MeshStandardMaterial({ emissive: "#ffb454", emissiveIntensity: 2.2 }));
  const shade = batch("Ground contact", new THREE.PlaneGeometry().rotateX(-Math.PI/2),
    new THREE.MeshBasicMaterial({ map: fade, transparent: true, opacity: .53, depthWrite: false }));
  const halo = batch("Lamp pools", new THREE.PlaneGeometry().rotateX(-Math.PI/2),
    new THREE.MeshBasicMaterial({ map: fade, blending: THREE.AdditiveBlending, transparent: true, opacity: .51, depthWrite: false }));
  const branches = batch("Branches", new THREE.CylinderGeometry(.52, 1, 1, 7),
    new THREE.MeshStandardMaterial({ roughness: .94 }), true);
  const leaves = () => new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, vertexColors: true, roughness: .91 });
  const crown = batch("Tree canopies", foliage(rand, 126), leaves(), true);
  const blades = batch("Sedges", foliage(rand, 28, true), leaves());
  const rock = batch("Weathered basalt", new THREE.IcosahedronGeometry(1, 0),
    new THREE.MeshStandardMaterial({ roughness: .96 }), true);
  const water = batch("Reflecting pool", new THREE.PlaneGeometry().rotateX(-Math.PI/2),
    new THREE.MeshStandardMaterial({
      normalMap: ripples, roughness: .15, metalness: .24, envMapIntensity: 1.16,
      emissive: "#0b3741", emissiveIntensity: .34,
    }));

  // A honed stone reveal beneath the lawn, and a terrace at both living-room thresholds.
  stone("#d7c9af", 0, -.405, 0, 20, .29, 17);
  stone("#87905e", 0, -.255, 0, 19.93, .01, 16.93);
  stone("#64503c", .65, -.175, 4.76, 13.8, .215, 1.58);
  for (let i = 0; i < 10; i++) {
    for (let k = 0; k < 4; k++) {
      boards(["#b48459","#c39263","#b98352","#b78b62"][(i+3*k)%4],
        -4.525 + 3.45*k, -.048, 4.049 + i * .158, 3.442, .04, .151);
    }
  }
  // Quiet water court with a pale coping and an inner shadow line at the water's edge.
  stone("#e1d5bc", 4.18, -.172, 6.76, 6.74, .19, 2.42);
  stone("#34464a", 4.18, -.076, 6.76, 6.44, .012, 2.12);
  water("#4b9495", 4.18, -.066, 6.76, 6.4, 1, 2.08);
  for (const sign of [-1,1]) {
    stone("#f1e5ce", 4.18, -.055, 6.76 + sign * 1.135, 6.74, .072, .15);
    stone("#f1e5ce", 4.18 + sign * 3.295, -.055, 6.76, .15, .072, 2.12);
  }
  for (let i=0; i<5; i++) {
    const y = -.052 - Math.min(i, 3) * .055, z = 5.83 + .588 * i;
    stone("#e5dac4", -2, y - .036, z, 2.35, .072, .556);
    stone("#796550", -2, y - .103, z, 2.23, .085, .48);
    if (i < 3) lit("#ffe7ad", -2, y - .078, z+.24, 2.16, .013, .015);
  }
  // A stepping-stone path continues around the blind side and the rear elevation.
  for (let i=0; i<11; i++) stone("#c9c1ae", -6.72, -.236, -5.28 + i * .918, 1.04, .055, .79);
  for (let i=0; i<14; i++) stone("#dad2bc", -5.73 + i * .97, -.236, -5.28, .86, .055, .88);
  for (let i=0; i<10; i++) stone("#d4ccbb", 6.86, -.236, -4.32 + i * .87, 1.05, .055, .76);

  function light(x: number, z: number) {
    brass("#4a4031", x, -.03, z, .094, .46, .094);
    lit("#ffeabd", x, .258, z, .081, .116, .081);
    brass("#4a4031", x, .327, z, .125, .028, .125);
    halo("#ffb65d", x, ground+.006, z, 1.35, 1, 1.35);
  }
  for (const x of [-3.34, -.66]) for (const z of [5.77, 7.78]) light(x, z);
  for (const x of [-7.58, 7.73]) for (const z of [-5.29, -.5, 3.5]) light(x, z);
  for (const x of [-3, 3]) light(x, -5.99);

  function branch(a: THREE.Vector3, b: THREE.Vector3, radius: number) {
    const dir = b.clone().sub(a), length = dir.length();
    const mid = a.clone().lerp(b, .5);
    branches("#76604b", mid.x, mid.y, mid.z, radius, length + radius*.4, radius,
      new THREE.Quaternion().setFromUnitVectors(up, dir.normalize()));
  }
  function tree(x: number, z: number, height: number, spread: number, tint: string) {
    const root = new THREE.Vector3(x, ground, z);
    const fork = root.clone().add(new THREE.Vector3((rand()-.5)*.32, height*.28, (rand()-.5)*.32));
    branch(root, fork, height*.027);
    shade("#302820", x, ground+.002, z, spread*1.85, 1, spread*1.45);
    for (let i=0; i<6; i++) {
      const a = i*2.39996 + .51, reach = spread*(.79 - .085*i);
      const elbow = fork.clone().add(new THREE.Vector3(.4*reach*Math.cos(a), height*(.15 + .033*i), .4*reach*Math.sin(a)));
      const head = new THREE.Vector3(x + reach*Math.cos(a), height*(.5 + .058*i), z + reach*Math.sin(a));
      branch(fork, elbow, height*.016);
      branch(elbow, head, height*.009);
      // Three uneven branch tips per scaffold. Keep the leaf clusters asymmetric and airy.
      for (let j=0; j<3; j++) {
        const angle = a + j * tau/3 + rand()*.4;
        const width = spread * (.31 + .25*rand());
        const tip = head.clone().add(new THREE.Vector3(Math.sin(angle)*.61*width, rand()*.51*width, Math.cos(angle)*.61*width));
        branch(head, tip, height*.005);
        crown(new THREE.Color(tint).multiplyScalar(.69+.54*rand()+.043*i),
          tip.x, tip.y - .14*width, tip.z, width, .82*width, .9*width, round(angle));
      }
    }
  }
  tree(-8.04, 3.12, 5.65, 1.47, "#af673b");
  tree(-8.25, -2.97, 4.75, 1.29, "#87975e");
  tree(-4.77, -6.44, 4.2, 1.42, "#899f75");
  tree(2.7, -6.53, 5.3, 1.4, "#808856");
  tree(8.17, -4.35, 4.1, 1.24, "#b79249");
  tree(8.02, 1.86, 4.25, 1.4, "#73895d");
  tree(8.58, 6.48, 2.38, .92, "#9e944a");

  // Drift planting in curved ribbons, lower at the front to keep the facade visible.
  const shrub = batch("Shrubs", foliage(rand, 62), leaves());
  const olive = ["#85915c", "#718950", "#97a162", "#5d7957", "#718767"];
  function bed(x: number, z: number, radius: number) {
    shade("#393127", x, ground+.004, z, 2.55*radius, 1, 2.3*radius);
    const tint = olive[Math.floor(rand()*olive.length)];
    for (let i=0; i<4; i++) {
      const a = i * 2.4, r = radius * (.52 + .31 * rand());
      const px = x + Math.cos(a)*radius*.44, pz = z + Math.sin(a)*radius*.39;
      shrub(tint, px, ground-.03, pz, r, r*1.26, r, round(a));
      blades(i % 2 ? "#b4ac70" : "#8b965a", x + Math.sin(a)*radius*.78, ground,
        z + Math.cos(a)*radius*.74, r*.82, r*1.36, r*.82, round(a));
    }
    if (rand() < .62) rock("#918276", x, ground, z, radius*.54, radius*.43, radius*.58, round(rand()*tau));
  }
  for (const side of [-1,1]) {
    for (let i=0; i<15; i++) bed(side*(8.60+.27*Math.cos(i)), -7.22 + i*1.03, .48+.31*rand());
  }
  for (let i=0; i<14; i++) bed(-7.43+i*1.13, -7.10+.24*Math.sin(i), .57+.24*rand());
  for (let i=0; i<7; i++) bed(-7.7+.6*i, 7.19+.38*Math.cos(.76*i), .42+.23*rand());
  for (let i=0; i<4; i++) bed(.054, 5.99+i*.63, .39+.09*rand());
  for (const make of batches) make();
  return {
    garden,
    dispose() {
      // Release GPU resources without detaching nodes on React's development effect replay.
      for (const mesh of meshes) {
        mesh.dispose();
        mesh.geometry.dispose();
        if (!Array.isArray(mesh.material)) mesh.material.dispose();
      }
      // Oak maps come from the shared scene cache and outlive individual placements.
      for (const tex of [mottling, fade, ripples]) tex.dispose();
    },
  };
}
