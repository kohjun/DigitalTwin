import { changes, restore, type Furniture } from "./studioLayout.ts";

export const colors = {
  oak:"#C59560", walnut:"#72462F", stone:"#ABA9A3", ivory:"#E9DDC7",
  sage:"#789783", clay:"#B87359", charcoal:"#343A3D",
};
export const floors = ["original","oak","walnut","stone"] as const;
export const walls = ["original","ivory","sage","clay"] as const;
export const finishes = ["oak","walnut","ivory","sage","charcoal"] as const;
export type Look = {
  floor:typeof floors[number];
  wall:typeof walls[number];
  furniture:Record<string,typeof finishes[number]>;
  brightness:number;
  warmth:number;
  accent:number;
};
export type Design = { items:Furniture[]; look:Look };
export const defaults:Look={floor:"original",wall:"original",furniture:{},brightness:100,warmth:4000,accent:100};
export function isDefault(l:Look) {
  return l.floor==="original" && l.wall==="original" && !Object.keys(l.furniture).length &&
    l.brightness===100 && l.warmth===4000 && l.accent===100;
}
function record(value:unknown):value is Record<string,unknown> {
  return !!value && typeof value==="object" && !Array.isArray(value);
}
function range(value:unknown,min:number,max:number) {
  if(typeof value!=="number" || !Number.isInteger(value) || value<min || value>max) throw Error("조명 범위 오류");
  return value;
}
function member<T extends string>(value:unknown,allowed:readonly T[]) {
  const match=allowed.find(v=>v===value);
  if(!match) throw Error("지원하지 않는 마감입니다.");
  return match;
}
export function parseLook(raw:unknown,items:Furniture[]):Look {
  if(!record(raw) || !record(raw.furniture) || Object.keys(raw).some(k=>!Object.hasOwn(defaults,k)))
    throw Error("잘못된 공간 설정");
  const ids=new Set(items.map(i=>i.id));
  const furniture:Look["furniture"]={};
  for(const id of Object.keys(raw.furniture).sort()) {
    if(!ids.has(id)) throw Error("현재 배치에 없는 가구입니다.");
    furniture[id]=member(raw.furniture[id],finishes);
  }
  return {
    floor:member(raw.floor,floors),wall:member(raw.wall,walls),furniture,
    brightness:range(raw.brightness,50,150),warmth:range(raw.warmth,2700,6500),accent:range(raw.accent,0,150),
  };
}

// Keep existing layout-only saves and render comparisons byte-compatible.
export function serialize(design:Design,original:Furniture[]) {
  const items=changes(design.items,original);
  return JSON.stringify(isDefault(design.look)?items:{items,look:parseLook(design.look,design.items)});
}
export function readDesign(original:Furniture[],raw:unknown):Design {
  if(Array.isArray(raw)) return {items:restore(original,raw),look:defaults};
  if(!record(raw)) throw Error("잘못된 배치");
  const items=restore(original,raw.items);
  return {items,look:parseLook(raw.look,items)};
}
export function requestBody(data:string) {
  const saved=JSON.parse(data);
  return JSON.stringify({version:1,...(Array.isArray(saved)?{items:saved}:saved)});
}
