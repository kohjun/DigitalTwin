import * as THREE from "three";
import type { Floor, LayoutDoc, LayoutObject, Point } from "../../lib/api.ts";
import { nearestEdge } from "../../lib/plan-geometry.ts";
import { lampWhite, type ItemDesigns } from "./roomDesign.ts";

const wallPresets = new Set(["cove_light", "wall_sconce", "framed_art", "linen_curtain"]);
type Fixture = Pick<LayoutObject, "id" | "model_preset" | "model_asset_id" | "footprint">;

// Only generated fixtures carry a room palette. Leave manually placed lights
// and the regular catalog's material choices alone.
export function lampTint(id?: string) {
  switch(id?.match(/^style_\d+_([a-z]+)_\d+$/)?.[1]) {
    case "natural": return "#ffd09a";
    case "modern": return "#fff0dd";
    case "lounge": return "#ffb86f";
    case "gallery": return "#fff8ee";
  }
}

function styledWall(item: Fixture) {
  return !item.model_asset_id && item.id.startsWith("style_") && wallPresets.has(item.model_preset ?? "");
}

export function isFrontWallDecor(item: Fixture, cutFrontY?: number) {
  const fp = item.footprint;
  if (cutFrontY === undefined || fp.shape !== "rect" || !styledWall(item)) return false;
  return Math.abs(fp.center[1] - fp.size[1]/2 - cutFrontY) < .051 &&
    Math.cos((fp.rotation_deg ?? 0) * Math.PI / 180) < -.999;
}

// The generated GLB puts exterior walls outside the measured room. The tour
// shell straddles the survey line instead. Shift only the render copies of
// mounted items that would be buried in the tour's interior wall face.
export function tourWallDecor(floor: Floor, doc: LayoutDoc, thickness: number) {
  if (!doc.objects?.some(styledWall)) return doc;
  const rooms = floor.spaces.filter(room => room.kind !== "outdoor");
  const objects = doc.objects.map(item => {
    const fp = item.footprint;
    if (fp.shape !== "rect" || !styledWall(item)) return item;
    const edge = nearestEdge(rooms, fp.center);
    if (!edge) return item;
    const gap = edge.distance - fp.size[1]/2;
    const shift = thickness/2 + (item.model_preset === "linen_curtain" ? .05 : .012) - gap;
    if (shift <= .0001 || gap < -.001) return item;
    const angle = (fp.rotation_deg ?? 0)*Math.PI/180;
    const center: Point = [fp.center[0]+shift*Math.sin(angle), fp.center[1]-shift*Math.cos(angle)];
    return { ...item, footprint:{ ...fp, center } };
  });
  return { ...doc, objects };
}

type Bulb = {id:string; wall:boolean; position:[number,number,number]; color:string; intensity:number; distance:number};
type Bases = Record<string,number>;

export function fixtureLights(doc: LayoutDoc, bases?: Bases, cutFrontY?: number, designs?:ItemDesigns): Bulb[] {
  const gain = doc.appearance?.light === "evening" ? 1.45 : doc.appearance?.light === "warm" ? 1.2 : .85;
  const lights: Bulb[] = [];
  for (const item of doc.objects ?? []) {
    const fp = item.footprint, preset = item.model_preset;
    if (item.model_asset_id || fp.shape !== "rect" || isFrontWallDecor(item, cutFrontY)) continue;
    const cove = preset === "cove_light", wall = preset === "wall_sconce", disk = preset === "flush_light";
    const design=designs?.get(item.id);
    const standing=design && preset==="floor_lamp";
    if (!(cove || wall || disk || standing || preset === "pendant_lamp") || design?.brightness_pct===0) continue;
    const [x,y] = fp.center, heading = (fp.rotation_deg ?? 0)*Math.PI/180;
    const front = cove ? .14 : wall ? fp.size[1]/2+.09 : 0;
    const base = bases?.[item.id] ?? item.mount_offset_m ?? 0;
    const height = base + (cove ? item.height_m+.095 : wall ? item.height_m*.5 : standing ? item.height_m*.84 : -.04);
    lights.push({ id:item.id, wall:cove||wall, position:[x+front*Math.sin(heading), height, -y+front*Math.cos(heading)],
      color:design ? lampWhite(design) : lampTint(item.id) ?? (cove ? "#ffbd73" : disk ? "#ffe7c1" : "#ffdaaa"),
      distance:cove ? 1.55 : wall ? 2.1 : 3.8,
      intensity:gain*(design ? design.brightness_pct/100 : 1)*(cove ? .23 : wall ? .24 : disk ? 1.7 : 1.55) });
  }
  // Keep a ceiling source even when the installer added many wall lights last.
  // All remaining fixtures still have an emissive lens or a reflected strip.
  if (lights.length <= 4 || !lights.some(light => light.id.startsWith("style_"))) return lights.slice(-4);
  const ceiling = lights.filter(light => !light.wall);
  const wall = lights.filter(light => light.wall);
  const quota = Math.min(ceiling.length, Math.max(2, 4-wall.length));
  const spread = (items: Bulb[], count: number) =>
    Array.from({length:count}, (_,i) => items[Math.floor((i+.5)*items.length/count)]);
  return [...spread(ceiling, quota), ...spread(wall, 4-quota)];
}

// One front-facing strip per concealed light, batched into a single surface.
// Local +Z points into the room. The gradient ends below the ceiling so it
// remains inside the wall even in cutaway views.
export function coveWashGeometry(doc: LayoutDoc, bases?: Bases, cutFrontY?: number, designs?:ItemDesigns) {
  const vertices:number[]=[], colors:number[]=[], uv:number[]=[], indices:number[]=[];
  for (const item of doc.objects ?? []) {
    const fp=item.footprint;
    if (fp.shape!=="rect" || item.model_asset_id || item.model_preset!=="cove_light" ||
      isFrontWallDecor(item,cutFrontY)) continue;
    const [x,y]=fp.center, [w,d]=fp.size;
    const angle=(fp.rotation_deg ?? 0)*Math.PI/180;
    const sin=Math.sin(angle), cos=Math.cos(angle);
    const low=(bases?.[item.id] ?? item.mount_offset_m ?? 0)+item.height_m*.87;
    const design=designs?.get(item.id);
    if(design?.brightness_pct===0)continue;
    const tint=new THREE.Color(design ? lampWhite(design) : lampTint(item.id) ?? "#ffca8f");
    const brightness=(design?.brightness_pct??100)/100;
    const start=vertices.length/3;
    for (const v of [0,1]) for (const u of [0,1]) {
      const along=(u-.5)*(w+.24+.28*v);
      vertices.push(x+cos*along-sin*d*.5, low+v*.32, -y-sin*along-cos*d*.5);
      colors.push(tint.r,tint.g,tint.b,brightness);
      uv.push(u,v);
    }
    indices.push(start,start+1,start+2,start+2,start+1,start+3);
  }
  if (!indices.length) return null;
  const mesh=new THREE.BufferGeometry();
  mesh.setAttribute("position",new THREE.Float32BufferAttribute(vertices,3));
  mesh.setAttribute("color",new THREE.Float32BufferAttribute(colors,4));
  mesh.setAttribute("uv",new THREE.Float32BufferAttribute(uv,2));
  mesh.setIndex(indices);
  mesh.computeVertexNormals();
  return mesh;
}

export function coveGradient() {
  const size=64, pixels=new Uint8Array(size*size*4);
  for (let j=0;j<size;j++) for (let i=0;i<size;i++) {
    const x=Math.abs(2*i/(size-1)-1), y=j/(size-1);
    const alpha=(1-x**6) * (1-y)**1.45;
    pixels.set([255,255,255,Math.round(255*alpha)],4*(j*size+i));
  }
  const map=new THREE.DataTexture(pixels,size,size,THREE.RGBAFormat);
  map.magFilter=map.minFilter=THREE.LinearFilter;
  map.needsUpdate=true;
  return map;
}
