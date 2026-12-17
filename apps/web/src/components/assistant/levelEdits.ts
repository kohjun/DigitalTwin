import type {DraftAction, PlacePreview, PlaceSketch, Point} from "@/lib/api";
import type {Links, Yard} from "../archviz/connected-types.ts";
import {assemble} from "../archviz/connect-levels.ts";
import {flightKeepout} from "../archviz/flight-geometry.ts";
import {editYard} from "../archviz/yard-items.ts";
import {draftOf, type Choice, type Draft} from "./conversation.ts";
import {assertInteriorChanged} from "./interiors.ts";

export type Focus={index:number;outside:boolean};
export const ground:Focus={index:0,outside:false};

export function floorLabel(links:Links,index:number) {
  return index?links.levels[index-1].name:"1층";
}
export function yardAt(links:Links,index:number) {
  return index?links.levels[index-1]?.yard:links.yard;
}
export function onFloor(links:Links,text:string,focus:Focus){
  let rest=text.trim(),{index,outside}=focus;
  const named=links.levels.map(({name},i)=>({name,i:i+1})).sort((a,b)=>b.name.length-a.name.length)
    .find(({name})=>rest.startsWith(name) && /^(?:$|에|으로|에서|의|\s)/.test(rest.slice(name.length)));
  const numbered=rest.match(/^(?:지상\s*)?(\d+)\s*층/);
  if(named || numbered){
    index=named?.i??(Number(numbered![1])-1); outside=false;
    if(index<0||index>links.levels.length)throw Error("연결되지 않은 층입니다. 먼저 ‘층·야외 연결’에서 자료를 올려 주세요.");
    rest=rest.slice((named?.name??numbered![0]).length).replace(/^(?:에서|에|으로|로|의|을|를)?\s*/,"");
  }
  const area=rest.match(/^(실내|야외|마당|주차장|테라스|옥상)(?:에서|에|으로|로|의|을|를)?\s*/);
  if(area){
    outside=area[1]!=="실내";
    rest=rest.slice(area[0].length);
  }
  if(outside && !yardAt(links,index))throw Error(floorLabel(links,index)+"에 연결된 야외가 없습니다. ‘층·야외 연결’에서 먼저 설정해 주세요.");
  if(outside && area && area[1]!=="야외"){
    const kind=yardAt(links,index)?.kind??(index?"terrace":"yard");
    const label={yard:"마당",terrace:"테라스",parking:"주차장",roof:"옥상"}[kind];
    if(area[1]!==label)throw Error(floorLabel(links,index)+"에 연결된 야외는 "+label+"입니다. 구역 이름을 확인해 주세요.");
    rest=rest.replace(/^야외\s+/,"");
  }
  return {index,outside,text:rest,explicit:!!(named||numbered||area)};
}

export function historyAt(history:Draft[],choice:Choice,focus:Focus){
  return history.findLast(h=>h.id===choice.draft.id && (h.level??0)===focus.index && !!h.outdoor===focus.outside);
}
type Service={
  previewPlace:(s:PlaceSketch)=>Promise<PlacePreview>;
  applyPlaceAction:(s:PlaceSketch,a:DraftAction,keepout?:Point[][])=>Promise<PlacePreview>;
};
type Change=DraftAction|"undo"|"reset";
function replaceYard(links:Links,index:number,yard:Yard):Links{
  if(!index)return {...links,yard};
  return {...links,levels:links.levels.map((u,i)=>i===index-1?{...u,yard}:u)};
}

// Compute a candidate first so a failed edit never changes the current
// furniture, link anchors, chat history or another layout's upper floor.
export async function changeFloor(choice:Choice,focus:Focus,command:Change,history:Draft[],service:Service){
  const {index,outside}=focus;
  const links=choice.links!;
  const upper=links.levels[index-1];
  const source=index?upper:choice.model;
  const sketch=index?upper.sketch:choice.draft.sketch;
  const id=choice.draft.id;
  const yard=yardAt(links,index);
  const prior:Draft={id,sketch,level:index,...(outside && yard?{outdoor:yard}:{})};
  const undo=command==="undo"?historyAt(history,choice,focus):undefined;
  if(command==="undo"&&!undo)throw Error("이 층에서 되돌릴 편집이 없어요.");
  const {building}=assemble(choice.model,links);
  const level=building.levels[index];
  const before=outside?yard?.items:source.doc.objects;
  let next={...choice,temporary:false};
  if(outside){
    if(!yard || !level?.yard)throw Error("먼저 야외 구역을 연결해 주세요.");
    const edited=typeof command==="string" ? undo?.outdoor??{...yard,items:[]} : editYard(level,yard,command);
    next.links=replaceYard(links,index,edited);
    next.linksChanged=true;
  }else{
    const reserved=building.flights.filter(f=>f.from===index||f.to===index).flatMap(f=>flightKeepout(f,index,level.offset));
    const preview=typeof command==="string" ? await service.previewPlace(undo?.sketch??
      (index?(upper.initialSketch??upper.sketch):choice.initial.sketch)) :
      await service.applyPlaceAction(sketch,command,reserved);
    const draft=draftOf(preview,id);
    if(typeof command!=="string" && (command.op==="style" || command.op==="lighting" || command.op==="customize")){
      assertInteriorChanged(source,preview);
    }
    if(index){
      const item={...upper,initialSketch:upper.initialSketch??upper.sketch,
        sketch:draft.sketch,preview,floor:preview.floor,doc:preview.doc};
      next.links={...links,levels:links.levels.map((u,i)=>i===index-1?item:u)};
      next.linksChanged=true;
    }else next={...next,model:preview,draft,modified:true,assessment:undefined};
  }
  const checked=assemble(next.model,next.links!);
  if(checked.errors.length)throw Error(checked.errors[0]);
  const after=outside?yardAt(next.links!,index)?.items:(index?next.links!.levels[index-1].doc:next.model.doc).objects;
  const selected=typeof command==="string" || ["remove","style","lighting","customize"].includes(command.op) ? null :
    command.object_id??after?.find(o=>!before?.some(old=>old.id===o.id))?.id??null;
  const updated=undo?history.filter(h=>h!==undo):[...history.slice(-39),prior];
  return {choice:next,history:updated,selected};
}
