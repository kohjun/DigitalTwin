import type { PlacePreview, PlaceSketch, Refinement, api } from "@/lib/api";
import type { SourceFile } from "../archviz/connected-types.ts";
import { assemble } from "../archviz/connect-levels.ts";
import { flightKeepout } from "../archviz/flight-geometry.ts";
import { draftOf, type Choice } from "./conversation.ts";

export type Measures = {width?:number; depth?:number; ceiling?:number; wall?:number};
export type ReviewResult = {choices:Choice[]; model:PlacePreview; added:number; skipped:number; measured:boolean};
export type Region = NonNullable<Refinement["region"]>;
type Request = {measures:Measures; region?:Region; turn:Refinement["turn"]; observation?:PlaceSketch; media:SourceFile[]};

export function areaOf(model:PlacePreview):Region {
  const pts=model.floor.spaces.flatMap(s=>s.boundary);
  const x=pts.map(p=>p[0]),y=pts.map(p=>p[1]);
  return [[Math.min(...x),Math.min(...y)],[Math.max(...x),Math.max(...y)]];
}

export function section([[x,y],[endX,endY]]:Region,part:number):Region {
  if(!part)return [[x,y],[endX,endY]];
  const midX=(x+endX)/2,midY=(y+endY)/2;
  return [[part===2?midX:x,part===3?midY:y],[part===1?midX:endX,part===4?midY:endY]];
}

// Saved alternatives share one ground geometry. Preview every affected alternative
// before replacing any draft, and keep new photo-derived objects local to the selection.
export async function propose(choices:Choice[],active:Choice,index:number,request:Request,
  call:typeof api.refinePlace):Promise<ReviewResult>{
  const {width,depth,ceiling,wall}=request.measures;
  const measured=!!(width||depth||ceiling||wall);
  const next:Choice[]=[];
  let added=0,skipped=0,model:PlacePreview|undefined;
  for(const choice of choices){
    const selected=choice===active;
    if(!selected && (index || !measured)){
      next.push(!index && choice.scenario?.base_key===active.draft.id ? {...choice,assessment:undefined}:choice);
      continue;
    }
    if(choice.pendingLinks)throw Error("불러오지 못한 층을 먼저 복구해 주세요.");
    const links=choice.links,upper=links?.levels[index-1];
    const sketch={...(upper?.sketch??choice.draft.sketch)};
    if(width||depth){sketch.measured_width_m=width;sketch.measured_depth_m=depth;}
    const building=links && assemble(choice.model,links).building;
    const keepout=building?.flights.filter(f=>f.from===index||f.to===index)
      .flatMap(f=>flightKeepout(f,index,building.levels[index].offset));
    try{
      const result=await call({sketch,ceiling_m:ceiling,wall_thickness_m:wall,keepout,
        turn:request.turn,...(selected && request.observation ? {observation:request.observation,region:request.region}:{})});
      const preview=result.preview,draft=draftOf(preview,choice.draft.id);
      if(selected){model=preview;added=result.added;skipped=result.skipped;}
      const media=selected?request.media:choice.media;
      let updated:Choice;
      if(links && upper){
        const levels=links.levels.map((u,i)=>i!==index-1?u:{...u,preview,sketch:draft.sketch,
          floor:preview.floor,doc:preview.doc,media,initialSketch:measured?draft.sketch:u.initialSketch??u.sketch});
        updated={...choice,links:{...links,levels},linksChanged:true,temporary:false};
      }else{
        updated={...choice,draft,model:preview,media,modified:true,temporary:false,assessment:undefined,
          ...(measured?{initial:draft,layout_id:undefined,revision:undefined}:{})};
      }
      if(updated.links){
        const problem=assemble(updated.model,updated.links).errors[0];
        if(problem)throw Error(problem+" 층·야외 연결 설정을 확인해 주세요.");
      }
      next.push(updated);
    }catch(e){
      throw Error("‘"+choice.title+"’ "+(e instanceof Error && !(e instanceof TypeError)?e.message:"보정 요청에 실패했습니다."));
    }
  }
  if(!model)throw Error("현재 배치안을 다시 선택하세요.");
  return {choices:next,model,added,skipped,measured};
}
