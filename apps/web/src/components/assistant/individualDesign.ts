import type { DraftAction, Floor, LayoutObject, PlacePreview } from "@/lib/api";
import type { RoomDesign } from "../three/roomDesign.ts";
import { insideRing } from "../walkthrough/collision.ts";

export type Finishes=NonNullable<DraftAction["finishes"]>;
export type Piece=NonNullable<LayoutObject["furniture_design"]>;
export type Pieces=Record<string,Piece>;
export const surfaces=[
  {key:"floor_finish",family:"floor",label:"바닥"},
  {key:"wall_finish",family:"walls",label:"벽"},
  {key:"ceiling_finish",family:"ceiling",label:"천장"},
] as const;
export const finishNames={oak:"오크",walnut:"월넛",stone:"밝은 석재",concrete:"콘크리트",plaster:"흰 회벽",sand:"모래색 회벽"} as const;
export const materialNames={oak:"오크",linen:"리넨",leather:"가죽",stone:"석재",concrete:"콘크리트",metal:"금속"} as const;
const presets=new Set(["chair_wood","banquet_chair","bar_stool","armchair","sofa_3seat","table","table_party",
  "table_round","banquet_round","table_high_round","bar_counter_oak"]);

export function ownerOf(floor:Floor,item:LayoutObject) {
  if(item.footprint.shape==="polygon" || item.model_asset_id || !presets.has(item.model_preset||item.type))return;
  const [x,y]=item.footprint.center;
  return floor.spaces.find(s=>s.kind!=="outdoor" && insideRing(s.boundary,{x,y},true))?.id;
}
export function roomFurniture(model:Pick<PlacePreview,"floor"|"doc">,spaceId:string) {
  return model.doc.objects.filter(item=>ownerOf(model.floor,item)===spaceId);
}
export function finishesOf({floor_finish,wall_finish,ceiling_finish}:RoomDesign):Finishes {
  return {floor_finish,wall_finish,ceiling_finish};
}
export function samePiece(a?:Piece|null,b?:Piece|null) {
  return (a?.color?.toLowerCase()??null)===(b?.color?.toLowerCase()??null)
    && (a?.material??null)===(b?.material??null) && (a?.style??null)===(b?.style??null);
}
export function customAction(id:string,base:RoomDesign,values:Finishes,items:LayoutObject[],changes:Pieces):DraftAction|undefined {
  const finishesChanged=surfaces.some(({key})=>(base[key]??null)!==(values[key]??null));
  const edits=items.filter(item=>Object.hasOwn(changes,item.id) && !samePiece(item.furniture_design,changes[item.id]));
  if(!finishesChanged && !edits.length)return;
  return {op:"customize",space_id:id,count:1,dx_m:0,dy_m:0,rotation_deg:90,style:"open",
    ...(finishesChanged && {finishes:values}),
    ...(edits.length && {furniture:Object.fromEntries(edits.map(i=>[i.id,changes[i.id]]))})};
}

export function previewCustom(doc:PlacePreview["doc"],id:string,base:RoomDesign,finishes:Finishes,changes:Pieces){
  return {...doc,room_interiors:{...doc.room_interiors,[id]:{...base,
    floor_finish:finishes.floor_finish,wall_finish:finishes.wall_finish,ceiling_finish:finishes.ceiling_finish}},
    objects:!Object.keys(changes).length?doc.objects:doc.objects.map(item=>{
      if(!Object.hasOwn(changes,item.id))return item;
      const piece=changes[item.id];
      return {...item,furniture_design:samePiece(piece,{}) ? undefined : piece};
    })};
}
