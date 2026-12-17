import type { Floor, LayoutDoc, LayoutObject } from "../../lib/api";
import { insideRing } from "../walkthrough/collision.ts";

export type RoomDesign=NonNullable<LayoutDoc["room_interiors"]>[string];
export type Theme=RoomDesign["style"];
export const defaultDesigns:Record<Theme,RoomDesign>={
  natural:{style:"natural",brightness_pct:100,temperature_k:3200},
  modern:{style:"modern",brightness_pct:100,temperature_k:4200},
  lounge:{style:"lounge",brightness_pct:75,temperature_k:2700},
  gallery:{style:"gallery",brightness_pct:120,temperature_k:5000},
};

// Older projects recorded a room's palette only on its generated fixtures.
// Always use the original (unfiltered) space order for those IDs.
export function roomDesigns(floor:Floor,doc:LayoutDoc):Record<string,RoomDesign> {
  const result:Record<string,RoomDesign>=Object.create(null);
  for(const room of floor.spaces){
    const design=doc.room_interiors?.[room.id];
    if(room.kind!=="outdoor" && design && Object.hasOwn(defaultDesigns,design.style))result[room.id]=design;
  }
  for(const item of doc.objects??[]){
    const match=/^style_(\d+)_(natural|modern|lounge|gallery)_\d+$/.exec(item.id);
    if(!match)continue;
    const room=floor.spaces[Number(match[1])];
    if(room && room.kind!=="outdoor")result[room.id]??=defaultDesigns[match[2] as Theme];
  }
  return result;
}

export type ItemDesigns=Map<string,RoomDesign>;
export function itemDesigns(floor:Floor|undefined,doc:LayoutDoc):ItemDesigns {
  const result:ItemDesigns=new Map();
  if(!floor)return result;
  const designs=roomDesigns(floor,doc);
  const rooms=floor.spaces.filter(room=>designs[room.id]);
  if(!rooms.length)return result;
  for(const item of doc.objects??[]){
    if(item.model_asset_id || item.footprint.shape==="polygon")continue;
    const match=/^style_(\d+)_/.exec(item.id);
    const [x,y]=item.footprint.center;
    const owner=match ? floor.spaces[Number(match[1])] : rooms.find(s=>insideRing(s.boundary,{x,y},true));
    if(owner && designs[owner.id])result.set(item.id,designs[owner.id]);
  }
  return result;
}

export function isRoomLamp(item: Pick<LayoutObject,"model_preset">) {
  return ["pendant_lamp","flush_light","wall_sconce","cove_light","floor_lamp"].includes(item.model_preset??"");
}

// Artist-tuned lamp whites for the ink-and-wash renderer. Interpolate through
// neutral white without changing the global sun, exposure or a neighbour's sky.
const whites=[
  [2200,255,162,82],[2700,255,190,124],[3200,255,210,158],[4200,255,231,202],
  [5000,255,245,231],[5600,255,255,255],[6500,214,232,255],
];
const hex=(channels:number[])=>"#"+channels.map(c=>Math.max(0,Math.min(255,Math.round(c))).toString(16).padStart(2,"0")).join("");
function channels(k:number){
  const value=Math.max(2200,Math.min(6500,k));
  const i=Math.max(1,whites.findIndex(stop=>stop[0]>=value));
  const a=whites[i-1], b=whites[i], t=(value-a[0])/(b[0]-a[0]);
  return [1,2,3].map(n=>a[n]+(b[n]-a[n])*t);
}
export const lampWhite=(design:RoomDesign)=>hex(channels(design.temperature_k));

export function bouncedColor(base:string,design?:RoomDesign):string {
  if(!design || !/^#[0-9a-f]{6}$/i.test(base))return base;
  const gain=Math.max(0,Math.min(2,design.brightness_pct/100));
  const white=channels(design.temperature_k);
  return hex(white.map((channel,i)=>{
    const paint=parseInt(base.slice(1+i*2,3+i*2),16);
    return paint*(.79+gain*(.24+.52*(channel/255-1)));
  }));
}
