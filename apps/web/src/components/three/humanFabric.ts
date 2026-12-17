import * as THREE from "three";

// A seamless 32-thread weave. Sample the same height field for the albedo,
// tangent-space normals and roughness so that the threads catch light together.
const size = 128;
const tau = Math.PI * 2;
function weave(x: number, y: number) {
  const a = tau * x / 4, b = tau * y / 4;
  const over = .5 + .5 * Math.cos((a + b) / 2);
  return Math.cos(a)*over + Math.cos(b)*(1-over) + .13*Math.sin(3*a + b);
}

function pixels() {
  const albedo = new Uint8Array(size*size*4);
  const normals = new Uint8Array(albedo.length);
  const roughness = new Uint8Array(albedo.length);
  for (let y=0; y<size; y++) {
    for (let x=0; x<size; x++) {
      const i = (y*size+x)*4;
      const h = weave(x,y);
      const dx = (weave(x-1,y)-weave(x+1,y))*.092;
      const dy = (weave(x,y-1)-weave(x,y+1))*.092;
      const scale = 127/Math.hypot(dx,dy,1);
      const c = Math.round(244+8*h);
      const r = Math.round(221-21*h);
      albedo.set([c,c,c,255],i);
      normals.set([Math.round(128+dx*scale),Math.round(128+dy*scale),Math.round(128+scale),255],i);
      roughness.set([r,r,r,255],i);
    }
  }
  return { albedo, normals, roughness };
}

let tiles: ReturnType<typeof pixels> | undefined;

function tile(bytes: Uint8Array, colorSpace: THREE.ColorSpace) {
  const texture = new THREE.DataTexture(bytes, size, size, THREE.RGBAFormat);
  texture.colorSpace = colorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

/** Each owner releases its GPU maps. The original pixel arrays are shared. */
export function createHumanFabric() {
  tiles ??= pixels();
  const map = tile(tiles.albedo, THREE.SRGBColorSpace);
  const normalMap = tile(tiles.normals, THREE.NoColorSpace);
  const roughnessMap = tile(tiles.roughness, THREE.NoColorSpace);
  return { map, normalMap, roughnessMap, dispose() {
    map.dispose();
    normalMap.dispose();
    roughnessMap.dispose();
  } };
}
