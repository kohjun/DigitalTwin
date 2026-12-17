import type { LayoutDoc } from "../../lib/api";
import type { Surface } from "./interiorSurface.ts";
import { floorSurface } from "./interiorSurface.ts";
import { bouncedColor, type RoomDesign, type Theme } from "./roomDesign.ts";

export type RoomFinish = {surface: Surface; color: string; roughness: number};
export type FinishId = NonNullable<RoomDesign["floor_finish"]>;
type Family = "floor" | "walls" | "ceiling";
type Appearance = LayoutDoc["appearance"];
const roughness = { oak:.68, stone:.52, concrete:.87, grass:1 };

const defaults:Record<Theme,Record<Family,FinishId>>={
  natural:{floor:"oak",walls:"plaster",ceiling:"oak"},
  modern:{floor:"concrete",walls:"concrete",ceiling:"plaster"},
  lounge:{floor:"walnut",walls:"sand",ceiling:"walnut"},
  gallery:{floor:"stone",walls:"plaster",ceiling:"plaster"},
};
export function defaultFinish(style:Theme,family:Family):FinishId {
  return defaults[style][family];
}

// Use the same architectural maps and tint for the procedural and GLB versions.
const finishes:Record<Theme, Record<Family,RoomFinish>>={
  natural:{
    floor:{surface:"planks",color:"#e2c596",roughness:.68},
    walls:{surface:"plaster",color:"#fff5e7",roughness:.94},
    ceiling:{surface:"planks",color:"#f3dec0",roughness:.78},
  },
  modern:{
    floor:{surface:"concrete",color:"#b6c1c6",roughness:.82},
    walls:{surface:"concrete",color:"#dce3e6",roughness:.88},
    ceiling:{surface:"plaster",color:"#f9fcff",roughness:.96},
  },
  lounge:{
    floor:{surface:"planks",color:"#97715c",roughness:.58},
    walls:{surface:"plaster",color:"#d5b9a4",roughness:.89},
    ceiling:{surface:"planks",color:"#af8970",roughness:.72},
  },
  gallery:{
    floor:{surface:"stone",color:"#e2dfd8",roughness:.52},
    walls:{surface:"plaster",color:"#fffffe",roughness:.97},
    ceiling:{surface:"plaster",color:"#fffefa",roughness:.98},
  },
};

// Explicit finishes use the same samples across styles. Each sample uses
// the shell's existing 2.4 m projection, including panels on vertical walls.
const samples:Record<FinishId,RoomFinish>={
  oak:finishes.natural.floor,
  walnut:finishes.lounge.floor,
  stone:finishes.gallery.floor,
  concrete:finishes.modern.floor,
  plaster:finishes.gallery.walls,
  sand:finishes.lounge.walls,
};
const fields={floor:"floor_finish",walls:"wall_finish",ceiling:"ceiling_finish"} as const;

export function roomFinish(name:string, appearance?:Appearance, design?:RoomDesign): RoomFinish | undefined {
  if(design){
    const family=name==="columns"?"walls":name==="steps" || name==="floor_survey"?"floor":name;
    if(family==="floor" || family==="walls" || family==="ceiling"){
      const selected=design[fields[family]];
      const finish=selected ? samples[selected] : finishes[design.style][family];
      return {...finish,color:bouncedColor(finish.color,design)};
    }
  }
  switch (name) {
    case "walls": case "columns":
      return {surface:"plaster",color:appearance?.wall_color ?? "#f3ebdd",roughness:.94};
    case "ceiling":
      return {surface:"plaster",color:"#fff8ee",roughness:.98};
    case "floor": case "steps": case "terrace": case "floor_survey": {
      const outside=name==="terrace" || name==="floor_survey";
      const kind=appearance?.floor_finish ?? (outside?"grass":"oak");
      return {surface:floorSurface(kind),color:appearance?.floor_color ?? (outside?"#a3ae86":"#dfc29c"),roughness:roughness[kind]};
    }
  }
}
