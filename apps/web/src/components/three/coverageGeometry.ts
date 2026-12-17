import * as THREE from "three";
import type { Floor, LayoutDoc, Point } from "@/lib/api";
import { doorFrame, edgeOf, rectCorners } from "../../lib/plan-geometry.ts";
import { doorIsOpen } from "../../lib/doors.ts";

/** Plan cut surfaces for coincident room edges and structural solids.
 * Opposite CCW edges can be split differently on each side of the same wall.
 */
export function planCutRings(floor: Floor, doc: LayoutDoc): Point[][] {
  const rings: Point[][] = [];
  for (const obj of [...(floor.columns??[]), ...(floor.fixed_objects??[]).filter(o=>o.kind==="partition")]) {
    const fp = obj.footprint;
    if (fp.shape==="rect") rings.push(rectCorners(fp));
    else if (fp.shape==="polygon") rings.push(fp.points as Point[]);
    else rings.push(Array.from({length:32}, (_,i):Point=>[
      fp.center[0]+fp.radius_m*Math.cos(i*Math.PI/16), fp.center[1]+fp.radius_m*Math.sin(i*Math.PI/16),
    ]));
  }
  const spaces = floor.spaces;
  if (spaces.length<2) return rings;
  const doors = (floor.openings??[]).flatMap(o=>{
    if (o.kind!=="door" || !o.connects_to || o.connects_to==="outside" || !doorIsOpen(o,doc)) return [];
    const room=spaces.find(s=>s.id===o.space_id);
    const frame=room && doorFrame(room.boundary as Point[],o);
    return frame ? [{frame, a:o.space_id, b:o.connects_to}] : [];
  });
  for (const [i,room] of spaces.entries()) {
    for (const [index,a] of (room.boundary as Point[]).entries()) {
      const [,b] = edgeOf(room.boundary as Point[],index);
      const length = Math.hypot(b[0]-a[0],b[1]-a[1]);
      if (length<.001) continue;
      const dx=(b[0]-a[0])/length, dy=(b[1]-a[1])/length;
      const along = ([x,y]:Point) => (x-a[0])*dx + (y-a[1])*dy;
      const inline = ([x,y]:Point) => Math.abs((y-a[1])*dx-(x-a[0])*dy)<.002;
      const at = (t:number, offset:number):Point => [a[0]+dx*t-dy*offset, a[1]+dy*t+dx*offset];
      const fill = (lo:number, hi:number) => {
        if (hi-lo>.001) rings.push([at(lo,-.07),at(hi,-.07),at(hi,.07),at(lo,.07)]);
      };
      for (const other of spaces.slice(i+1)) {
        for (const [j,c] of (other.boundary as Point[]).entries()) {
          if (!inline(c)) continue;
          const [,d] = edgeOf(other.boundary as Point[],j);
          if (!inline(d)) continue;
          let lo = Math.max(0,along(d));
          const hi = Math.min(length,along(c));
          if (lo>=hi) continue;
          const gaps = doors.filter(o=>((o.a===room.id && o.b===other.id) || (o.b===room.id && o.a===other.id))
            && inline(o.frame.start) && inline(o.frame.end))
            .map(({frame})=>[along(frame.start),along(frame.end)].sort((x,y)=>x-y))
            .sort((x,y)=>x[0]-y[0]);
          for (const [start,end] of gaps) {
            fill(lo,Math.min(hi,start));
            lo=Math.max(lo,end);
          }
          fill(lo,hi);
        }
      }
    }
  }
  return rings;
}

/** Metres in the layout XY plane. Keep the uncovered gaps between rooms empty. */
export function unseenGeometry(polygons: Point[][]) {
  const shapes = polygons.flatMap(ring => {
    if (ring.length < 3 || ring.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) return [];
    return [new THREE.Shape(ring.map(([x, y]) => new THREE.Vector2(x, y)))];
  });
  // ShapeGeometry triangulates each outline separately into one draw call.
  return new THREE.ShapeGeometry(shapes);
}

/** A floor annotation, repeated in world coordinates across adjacent polygons. */
export function unseenHatch(span: number) {
  const side = 32;
  const pixels = new Uint8Array(side*side*4);
  for (let y=0; y<side; y++) {
    for (let x=0; x<side; x++) {
      pixels.set((x-y+side)%side < 5 ? [150,84,24,166] : [255,211,137,83], (y*side+x)*4);
    }
  }
  const map = new THREE.DataTexture(pixels, side, side, THREE.RGBAFormat);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  const repeat = 1 / Math.max(.24, span/32);
  map.repeat.set(repeat, repeat);
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  return map;
}
