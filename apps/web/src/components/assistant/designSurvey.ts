import type {LayoutObject,Point,Space} from "@/lib/api";
import {doorFrame,dist} from "../../lib/plan-geometry.ts";
import {outline} from "../archviz/project-path.ts";
import type {Choice} from "./conversation.ts";
import {designLevels,designReport,dimensions,type DesignFloor} from "./designReport.ts";

const origins:Record<Space["source"],string>={
  drawing:"도면",measured:"실측",observed:"관찰",estimated:"추정",default:"미확인",
};
export type SurveyEntry={
  code:string;kind:"room"|"wall"|"opening"|"column"|"furniture"|"stair";
  room?:number;item?:number;name:string;source:string;points:Point[];
  values:Record<string,number>;
};
export type SurveyFloor={coverage:string;unseen:Point[][];entries:SurveyEntry[];alerts:string[]};
const mm=(v:number)=>Math.round(v*1000);

function placementSource(obj:LayoutObject){
  if(obj.id.startsWith("observed_") || /·\s*(자료|사진) 기반/.test(obj.label))return "사진 추정";
  if(/^(inferred_|supplement_|decor_)/.test(obj.id) || /·\s*추정/.test(obj.label))return "추정";
  return "설계값";
}

// Numbers are stable within an issued edition. Keep source details and internal
// keys out of the worksheet, including for private models and unmapped objects.
export function designSurvey(choice:Choice,floors:DesignFloor[]=designReport(choice)):SurveyFloor[]{
  return designLevels(choice).map(({level:{floor,doc},preview},i)=>{
    const report=preview?.report;
    const coverage=preview?.evidence?.coverage;
    const entries:SurveyEntry[]=[];
    const alerts:string[]=[];
    const counts=new Map<string,number>();
    function next(prefix:string){
      const n=(counts.get(prefix)??0)+1;
      counts.set(prefix,n);
      return (i+1)+"-"+prefix+String(n).padStart(2,"0");
    }
    const rooms=floors[i].rooms;
    for(const space of floor.spaces){
      const room=rooms.findIndex(r=>r.id===space.id);
      const source=origins[space.source]??"미확인";
      const outdoor=space.kind==="outdoor";
      entries.push({code:next("R"),kind:"room",room,name:outdoor?"야외":"천장",source,
        points:space.boundary,values:outdoor?{}:{"천장 높이":mm(space.ceiling_m)}});
      space.boundary.forEach((a,j)=>{
        const b=space.boundary[(j+1)%space.boundary.length];
        entries.push({code:next("W"),kind:"wall",room,name:(outdoor?"경계 ":"벽 ")+(j+1),source,
          points:[a,b],values:{"길이":mm(dist(a,b))}});
      });
      for(const op of floor.openings.filter(o=>o.space_id===space.id)){
        const frame=doorFrame(space.boundary,op);
        const code=next("D");
        entries.push({code,kind:"opening",room,name:(op.kind==="door"?"문":"창")+" · 벽 "+(op.edge_index+1),
          source:op.photo_candidate?"사진 추정":origins[op.source]??"미확인",points:frame?[frame.start,frame.end]:[],
          values:{"폭":mm(op.width_m),"높이":mm(op.height_m),"벽 시작점 거리":mm(op.offset_m)}});
        if(report?.door_sweeps?.find(s=>s.opening_id===op.id)?.leaves.some(l=>l.contacts.length))
          alerts.push(code+" 문이 열리는 범위의 간섭을 확인해 주세요.");
      }
    }
    for(const column of floor.columns){
      const {width,depth,x,y}=dimensions(column.footprint);
      entries.push({code:next("C"),kind:"column",name:"기둥",source:origins[column.source]??"미확인",
        points:outline(column.footprint),values:{"가로":mm(width),"깊이":mm(depth),"중심 X":mm(x),"중심 Y":mm(y)}});
    }
    const upper=choice.links?.levels[i];
    if(upper)entries.push({code:next("S"),kind:"stair",name:"위층 연결부",source:"설계값",points:[upper.bottom],
      values:{"층간 높이":mm(upper.rise),"폭":mm(upper.width)}});
    const objects=new Map(doc.objects.map(o=>[o.id,o]));
    rooms.forEach((r,room)=>r.items.forEach((entry,item)=>{
      const obj=objects.get(entry.id);
      const size=obj?dimensions(obj.footprint):null;
      const values:Record<string,number>={"중심 X":mm(entry.x),"중심 Y":mm(entry.y)};
      if(obj && size){
        values["가로"]=mm(size.width);values["깊이"]=mm(size.depth);values["높이"]=mm(obj.height_m);
        values["설치면에서 띄운 높이"]=mm(obj.mount_offset_m??0);
      }
      entries.push({code:next("F"),kind:"furniture",room,item,name:entry.name,
        source:obj?placementSource(obj):"미확인",points:obj?outline(obj.footprint):[[entry.x,entry.y]],values});
    }));
    if(report?.blocked)alerts.push("배치 검사에서 통행 또는 설치 제한이 발견됐어요.");
    if(report?.narrow_zones.length || report?.aisle_paths?.some(a=>a.status==="blocked" || a.meets_minimum===false))
      alerts.push("좁은 통로가 있어요. 현장에서 실제 통과 폭을 확인해 주세요.");
    return {entries,alerts,unseen:coverage?.unseen??[],
      coverage:coverage?.method==="floor"?"사진 미확인 "+ +(100-coverage.visible_percent).toFixed(1)+"%":
        coverage?.method==="plan"?"도면 기준 · 사진 범위 미확정":"사진 범위 미확정"};
  });
}

export function entryIndex(floor?:SurveyFloor){
  const items=new Map<string,SurveyEntry>();
  for(const entry of floor?.entries??[]){
    if(entry.kind==="room" || entry.kind==="furniture")items.set(entry.room+"-"+(entry.item??""),entry);
  }
  return (room:number,item?:number)=>items.get(room+"-"+(item??""));
}
