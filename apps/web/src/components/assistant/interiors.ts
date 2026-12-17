import type { DraftAction, PlacePreview } from "@/lib/api";
import { roomDesigns, type RoomDesign } from "../three/roomDesign.ts";
import { finishNames, surfaces } from "./individualDesign.ts";

export type InteriorStyle = NonNullable<DraftAction["interior_style"]>;
export type LightSettings=Pick<RoomDesign,"brightness_pct"|"temperature_k">;
export const interiors = {
  natural: { label:"내추럴 우드", detail:"우드 펜던트와 리넨", finish:"오크 마루 · 아이보리 회벽 · 원목 천장", furniture:"둥근 모서리와 밝은 오크, 리넨" },
  modern: { label:"모던 미니멀", detail:"슬림한 등과 간접조명", finish:"콘크리트 바닥과 벽 · 흰 회벽 천장", furniture:"얇은 금속 프레임과 밝은 석재" },
  lounge: { label:"호텔 라운지", detail:"황동 펜던트와 벽등", finish:"월넛 마루 · 토프색 벽 · 월넛 천장", furniture:"월넛과 황동, 와인색 패브릭" },
  gallery: { label:"아트 갤러리", detail:"원형 천장등과 액자", finish:"밝은 석재 바닥 · 흰 회벽과 천장", furniture:"아이보리와 테라코타 포인트" },
} as const;
export const themes = Object.keys(interiors) as (keyof typeof interiors)[];

export function styleRooms(model:PlacePreview) {
  const designs=roomDesigns(model.floor,model.doc);
  // Use the original floor order, even when an outdoor area precedes the room.
  return model.floor.spaces.flatMap((room,index) => {
    if(room.kind==="outdoor")return [];
    const prefix="style_"+index+"_";
    const objects=(model.doc.objects??[]).filter(item=>item.id.startsWith(prefix));
    const design=designs[room.id];
    const ceiling=objects.filter(o=>o.model_preset==="pendant_lamp"||o.model_preset==="flush_light").length;
    const indirect=objects.filter(o=>o.model_preset==="cove_light").length;
    const wall=objects.filter(o=>o.model_preset==="wall_sconce").length;
    const props=objects.length-ceiling-indirect-wall;
    const summary=[ceiling && "천장등 "+ceiling+"개",indirect && "간접조명 "+indirect+"개",
      wall && "벽등 "+wall+"개",props && "소품 "+props+"개"].filter(Boolean).join(" · ");
    return [{room,style:design?.style,design,summary}];
  });
}

export function styleAction(space_id:string,interior_style:InteriorStyle,light?:LightSettings,onlyLighting=false):DraftAction {
  const common={space_id,count:1,dx_m:0,dy_m:0,rotation_deg:90,style:"open" as const};
  const values=light && {brightness_pct:light.brightness_pct,temperature_k:light.temperature_k};
  if(onlyLighting && values)return {...common,op:"lighting",...values};
  return {...common,op:"style",interior_style,...values};
}

export function assertInteriorChanged(before:Pick<PlacePreview,"doc">,after:Pick<PlacePreview,"doc">) {
  const state=({doc}:Pick<PlacePreview,"doc">)=>JSON.stringify([doc.room_interiors??{},doc.objects]);
  if(state(before)===state(after))throw Error("이미 적용된 설정이에요. 스타일이나 조명을 바꿔 보세요.");
}

export function styleReply(model:PlacePreview,action:DraftAction){
  const rooms=styleRooms(model);
  const target=action.space_id ? rooms.find(({room})=>room.id===action.space_id) : rooms[0];
  if(!target)return "공간에 적용된 인테리어를 확인해 주세요.";
  const name=target.room.name||target.room.id;
  if(action.op==="customize"){
    const details=action.finishes ? surfaces.map(({key,label})=>{
      const id=target.design?.[key];
      return label+" "+(id ? finishNames[id] : "기본");
    }) : [];
    if(action.furniture)details.push("가구 "+Object.keys(action.furniture).length+"개");
    return name+"의 상세 디자인을 변경했어요.\n"+details.join(" · ");
  }
  if(!target.style)return name+"의 마감과 가구를 원래대로 돌리고 자동으로 배치한 조명과 소품을 해제했어요.";
  const lighting="밝기 "+target.design.brightness_pct+"% · 색온도 "+target.design.temperature_k+" K";
  if(action.op==="lighting")return name+"의 조명을 조절했어요.\n"+lighting;
  return name+"에 ‘"+interiors[target.style].label+"’ 스타일을 적용했어요.\n"+[target.summary,lighting].filter(Boolean).join("\n");
}
