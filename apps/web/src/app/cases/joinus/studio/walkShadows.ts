import * as THREE from "three";
import type { Furniture } from "./studioLayout";

// Metres in the Joinus floor plan. The texture's top left is the venue origin.
// Alpha stores occlusion, so a missing / empty mask leaves the floor untouched.
export const shadowExtent = 26;
const scale = 64;

export function makeContactMap() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = scale * shadowExtent;
  const texture = new THREE.CanvasTexture(canvas);
  texture.flipY = false;
  return texture;
}

// Rebuild only when a layout is mounted or edited, never on camera motion.
export function paintContacts(texture: THREE.CanvasTexture, items: Furniture[], group: THREE.Group) {
  const canvas = texture.image as HTMLCanvasElement;
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const shade = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  shade.addColorStop(0, "black");
  shade.addColorStop(.42, "rgba(0,0,0,.77)");
  shade.addColorStop(1, "transparent");
  function pool(x:number, y:number, w:number, d:number, angle:number, strength:number) {
    ctx.save();
    ctx.translate(x*scale, y*scale);
    ctx.rotate(angle*Math.PI/180);
    ctx.scale(w*scale, d*scale);
    ctx.globalAlpha = strength;
    ctx.fillStyle = shade;
    ctx.fillRect(-1,-1,2,2);
    ctx.restore();
  }
  // A penumbra follows the oriented footprint, including catalog replacements.
  for (const {x,y,width,depth,angle,catalogId} of items) {
    pool(x, y, width*.72+.17, depth*.72+.17, angle, .5);
    if (catalogId) pool(x, y, width*.56, depth*.56, angle, .46);
  }
  // Merged native meshes already contain world-space vertices. Deduplicate
  // contacts so tessellation density cannot darken individual feet.
  const cells = new Set<number>();
  for (const mesh of group.children) {
    if (!(mesh instanceof THREE.Mesh)) continue;
    const p = mesh.geometry.getAttribute("position");
    for (let i=0; i<p.count; i++) {
      if (p.getY(i)>.075) continue;
      const x=p.getX(i), y=-p.getZ(i);
      const cell=Math.round(x*16)+Math.round(y*16)*shadowExtent*16;
      if (cells.has(cell)) continue;
      cells.add(cell);
      pool(x,y,.097,.097,0,.23);
      pool(x,y,.038,.038,0,.57);
    }
  }
  texture.needsUpdate = true;
}
