import type { LayoutDoc, LayoutObject } from "@/lib/api";
import { findCatalogItem } from "../../lib/catalog.ts";
import { modelBounds } from "../../lib/plan-geometry.ts";
import { assemble } from "../archviz/connect-levels.ts";
import type { Level } from "../archviz/connected-types.ts";
import { bounds } from "../archviz/project-path.ts";
import { furnitureLook } from "../three/furnitureGeometry.ts";
import { interiorSurface, type Surface } from "../three/interiorSurface.ts";
import { roomDesigns, type RoomDesign } from "../three/roomDesign.ts";
import { defaultFinish, roomFinish } from "../three/roomSurface.ts";
import { insideRing } from "../walkthrough/collision.ts";
import type { Choice } from "./conversation.ts";
import { finishNames, materialNames, ownerOf, surfaces } from "./individualDesign.ts";
import { interiors } from "./interiors.ts";

export type DesignItem={
  id:string;name:string;style:string;material:string;color:string;size:string;
  x:number;y:number;rotation:number;quantity:number;
};
export type DesignRoom={
  id:string;name:string;style:string;floor:string;wall:string;ceiling:string;
  brightness:number|null;temperature:number|null;items:DesignItem[];
};
export type DesignFloor={name:string;rooms:DesignRoom[]};

const material:Record<Surface,string>={...materialNames,planks:"오크 마루",plaster:"회벽",grass:"잔디"};
const standard="기본";

// Keep only display labels. Import provenance, media and project metadata
// have no place in the handoff. IDs are local comparison keys, never labels.
function label(value:string,fallback:string){
  const text=value.replace(/\s*·\s*(?:추정|자료 기반|사진 기반).*$/u,"").trim();
  if(!text || /(?:\w+:\/\/|www\.|@|[\\/]|\d{2,4}[-. ]?\d{3,4}[-. ]?\d{4})/i.test(text))return fallback;
  return text;
}

export function dimensions(fp:LayoutObject["footprint"]){
  if(fp.shape!=="polygon"){
    const {center:[x,y],size:[width,depth],rotation_deg}=modelBounds(fp);
    return {x,y,width,depth,rotation:rotation_deg??0};
  }
  const {minX,minY,width,depth}=bounds(fp.points);
  return {x:minX+width/2,y:minY+depth/2,width,depth,rotation:0};
}

function itemDetails(item:LayoutObject,position:ReturnType<typeof dimensions>,design?:RoomDesign):DesignItem{
  const {x,y,width,depth,rotation}=position;
  const preset=item.model_preset||item.type;
  const builtIn=!item.model_asset_id && item.footprint.shape!=="polygon";
  const catalog=builtIn ? findCatalogItem(preset) : undefined;
  const look=builtIn ? furnitureLook(preset,design?.style,item.furniture_design) : undefined;
  const surface=look?.surface??(builtIn?interiorSurface(preset):undefined);
  // Report the selected base colour, before exposure and bounced light.
  const color=look?.body || item.color || (builtIn && preset==="bar_counter_oak"?"#986e50":catalog?.color);
  const style=look?.theme??(item.id.startsWith("style_")?design?.style:undefined);
  return {id:item.id,name:label(item.label,catalog?.label??"집기"),style:style?interiors[style].label:standard,
    material:surface?material[surface]:standard,color:color && /^#[0-9a-f]{6}$/i.test(color)?color.toLowerCase():standard,
    size:[width,depth,item.height_m].map(value=>Math.round(value*1000)).join(" × ")+" mm",
    x,y,rotation,quantity:1};
}

function finishes(doc:LayoutDoc,design?:RoomDesign){
  if(design)return surfaces.map(({family,key})=>{
    const choice=design[key];
    return choice ? finishNames[choice] : finishNames[defaultFinish(design.style,family)]+" · 기본";
  });
  return surfaces.map(({family})=>{
    const finish=roomFinish(family,doc.appearance)!;
    return material[finish.surface]+" "+finish.color;
  });
}

function floorDetails({floor,doc,yard}:Pick<Level,"floor"|"doc"|"yard">,name:string):DesignFloor {
  const designs=roomDesigns(floor,doc);
  const rooms:DesignRoom[]=floor.spaces.map((space,i)=>{
    const design=designs[space.id];
    const [floor,wall,ceiling]=finishes(doc,design);
    const outdoor=space.kind==="outdoor";
    const ground=yard && space.id==="walk-yard" ? yard.kind==="terrace"?"목재 데크":"콘크리트"
      : material[roomFinish("terrace",doc.appearance)!.surface];
    return {id:space.id,name:label(space.name,"공간 "+(i+1)),style:design?interiors[design.style].label:standard,
      floor:outdoor?ground:floor,wall:outdoor?"해당 없음":wall,ceiling:outdoor?"해당 없음":ceiling,
      brightness:design?.brightness_pct??null,temperature:design?.temperature_k??null,items:[]};
  });
  const byId=new Map(rooms.map(room=>[room.id,room]));
  const unassigned:DesignItem[]=[];
  for(const item of doc.objects){
    const pos=dimensions(item.footprint);
    const generated=/^style_(\d+)_/.exec(item.id);
    const owner=(generated?floor.spaces[Number(generated[1])]?.id:ownerOf(floor,item))
      ?? floor.spaces.find(space=>insideRing(space.boundary,pos,true))?.id;
    const room=owner===undefined?undefined:byId.get(owner);
    (room?.items??unassigned).push(itemDetails(item,pos,room && designs[room.id]));
  }
  if(unassigned.length)rooms.push({id:"",name:"공간 미지정",style:standard,floor:standard,wall:standard,
    ceiling:standard,brightness:null,temperature:null,items:unassigned});
  return {name,rooms};
}

export function designLevels(choice:Choice){
  const {model,links}=choice;
  if(!links)return [{level:model,name:label(model.floor.name,"1층"),preview:model}];
  // Connected views attach outdoor objects in each floor's local coordinates.
  // A broken stair may truncate the walk, but must not drop the floor's plan.
  const levels=links.yard || links.levels.some(level=>level.yard) ? assemble(model,links).building.levels : [];
  return [model,...links.levels].map((source,i)=>({
    level:levels[i]??source,preview:i?links.levels[i-1].preview:model,
    name:i?label(links.levels[i-1].name,(i+1)+"층"):"1층",
  }));
}

export function designReport(choice:Choice):DesignFloor[]{
  return designLevels(choice).map(({level,name})=>floorDetails(level,name));
}

export function changedItems(a:DesignRoom,b:DesignRoom):number{
  const remaining=new Map(a.items.map(item=>[item.id,item]));
  let changes=0;
  for(const item of b.items){
    const old=remaining.get(item.id);
    if(!old || old.name!==item.name || old.style!==item.style || old.material!==item.material ||
      old.color!==item.color || old.size!==item.size || old.quantity!==item.quantity ||
      old.x!==item.x || old.y!==item.y || old.rotation!==item.rotation)changes++;
    remaining.delete(item.id);
  }
  return changes+remaining.size;
}
