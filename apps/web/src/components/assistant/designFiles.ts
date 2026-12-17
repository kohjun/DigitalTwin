import type { DesignFloor } from "./designReport.ts";
import {entryIndex,type SurveyFloor} from "./designSurvey.ts";

export type Handoff={
  title:string;date:string;floors:DesignFloor[];images:string[];note:string;estimated:boolean;
  version?:number;survey?:SurveyFloor[];
};

export function csvCell(value:string|number|null|undefined){
  // Numeric coordinates may legitimately be negative. Text, including
  // whitespace-prefixed spreadsheet expressions, must stay literal.
  if(typeof value==="number")return String(value);
  const text=(value??"").replace(/\r\n?|\n/g,"\r\n").replaceAll('"','""');
  const protect=/^[\s\p{Cc}\p{Cf}]*[=+\-@＝＋－＠]/u.test(text);
  return '"'+(protect?"'":"")+text+'"';
}

export function designCsv(data:Handoff):string {
  const rows=[["시안명","작성일","추정 포함","층","공간","공간 스타일","바닥 마감","벽 마감","천장 마감",
    "밝기 (%)","색온도 (K)","집기명","수량","디자인","본체 재질","본체 색상","가로 × 깊이 × 높이 (mm)",
    "중심 X (m)","중심 Y (m)","회전각 (°)","인계 메모",...(data.version?["발행 버전"]:[]),
    ...(data.survey?["설치 번호","공간 근거","배치 근거","설치면에서 띄운 높이 (mm)","사진 확인 범위"]:[])].map(csvCell).join(",")];
  for(const [f,floor] of data.floors.entries()){
    const lookup=entryIndex(data.survey?.[f]);
    for(const [r,room] of floor.rooms.entries()){
      const values=[data.title,data.date,data.estimated?"예":"아니요",floor.name,room.name,room.style,
        room.floor,room.wall,room.ceiling,room.brightness,room.temperature];
      for(const [i,item] of (room.items.length?room.items:[null]).entries()){
        const entry=lookup(r,item?i:undefined);
        rows.push([...values,item?.name,item?.quantity,item?.style,item?.material,item?.color,
          item?.size,item?.x,item?.y,item?.rotation,data.note,...(data.version?["v"+data.version]:[]),
          ...(data.survey?[entry?.code,lookup(r)?.source,item?entry?.source:"",entry?.values["설치면에서 띄운 높이"],
            data.survey[f]?.coverage]:[])].map(csvCell).join(","));
      }
    }
  }
  return "\uFEFF"+rows.join("\r\n")+"\r\n";
}

// Project explicitly so that future preview fields and internal identifiers
// cannot accidentally become part of the downloadable specification.
export function designJson({title,date,estimated,note,floors,version,survey}:Handoff):string {
  return JSON.stringify({
    title,date,version,estimated,note,coordinate_space:"floor_local",
    floors:floors.map((floor,f)=>{
      const lookup=entryIndex(survey?.[f]);
      return {
      name:floor.name,
      photo_coverage:survey?.[f]?.coverage,
      checks:survey?.[f]?.entries.map(({code,source,name,room,values})=>({
        code,source,name,room:room==null?undefined:floor.rooms[room]?.name,planned_mm:values,
      })),
      rooms:floor.rooms.map((room,r)=>({
        name:room.name,style:room.style,code:lookup(r)?.code,
        finishes:{floor:room.floor,wall:room.wall,ceiling:room.ceiling},
        lighting:{brightness_pct:room.brightness,temperature_k:room.temperature},
        items:room.items.map(({name,quantity,style,material,color,size,x,y,rotation},i)=>{
          const dimensions=/^(\d+)\s*×\s*(\d+)\s*×\s*(\d+)\s*mm$/.exec(size);
          return {
            name,quantity,style,material,color,code:lookup(r,i)?.code,
            dimensions_mm:dimensions?{width:Number(dimensions[1]),depth:Number(dimensions[2]),height:Number(dimensions[3])}:null,
            center_m:{x,y},rotation_deg:rotation,
          };
        }),
      })),
    };}),
  },null,2);
}

export function designFilename(title:string,extension:"html"|"csv"|"json"|"svg",version?:number):string {
  // Limit code points before appending the extension so a multi-byte name
  // also fits filesystems with byte-based component limits.
  const clean=title.normalize("NFC").replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]+/gu,"_").replace(/^[\s.]+/u,"");
  let name=Array.from(clean).slice(0,version?56:60).join("").replace(/[\s.]+$/u,"") || "디자인 사양서";
  if(/^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|(?:com|lpt)[0-9¹²³])\s*(?:\.|$)/i.test(name))name="_"+name;
  return name+(version?"-v"+version:"")+"."+extension;
}
