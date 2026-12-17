import type { ConversationMessage, ConversationOut, ConversationReceipt, ConversationSave, EventAssessment, EventScenario, PlacePreview, PlaceSketch } from "@/lib/api";
import { draftLinks, type LinkDraft, type Links, type SourceFile, type Yard } from "../archviz/connected-types.ts";

export type Draft = { sketch: PlaceSketch; id: string; level?:number; outdoor?:Yard };
export type Choice = {
  designFinal?: boolean;
  title: string; draft: Draft; model: PlacePreview; initial: Draft;
  layout_id?: string; revision?: number; modified?: boolean;
  scenario?: EventScenario; assessment?: EventAssessment;
  temporary?: boolean;
  media?: SourceFile[];
  links?: Links;
  pendingLinks?: LinkDraft;
  linksChanged?: boolean;
};
export type Project = Pick<ConversationOut,"name"|"venue_id"|"version"|"keep_messages">;
export type SaveOptions = { name: string; titles: Record<string,string>; keep: boolean; copy: boolean };
export const choiceLimit=12;
export const messageLimit=300;

export function draftOf(model: PlacePreview,id=String(crypto.randomUUID())):Draft {
  return {id,sketch:{place:model.place,reconstruction_id:model.reconstruction_id,omitted_decor:model.evidence?.omitted_decor}};
}

export function newChoice(title:string, model:PlacePreview, draft=draftOf(model)):Choice {
  return {title,model,draft,initial:draft};
}

// A missing storey also disconnects the storeys above it. Keep the original
// references for a retry and never bridge the gap with an invented flight.
export async function restoreConnections(connections:LinkDraft, load:(sketch:PlaceSketch)=>Promise<PlacePreview>)
  : Promise<Pick<Choice,"links"|"pendingLinks">> {
  const results=await Promise.allSettled(connections.levels.map(async level=>{
    const preview=await load(level.sketch);
    return {...level,floor:preview.floor,doc:preview.doc,preview};
  }));
  const levels:Links["levels"]=[];
  for(const result of results){
    if(result.status==="rejected")break;
    levels.push(result.value);
  }
  return {
    links:levels.length||connections.yard ? {levels,yard:connections.yard}:undefined,
    pendingLinks:levels.length<results.length?connections:undefined,
  };
}

export function openChoices(data:Pick<ConversationOut,"choices">):Choice[] {
  function yard(value:NonNullable<ConversationOut["choices"][number]["connections"]>["yard"]):Yard|undefined|null {
    if(!value)return value;
    const {kind,...settings}=value;
    return kind?{...settings,kind}:settings;
  }
  return data.choices.map(({key,title,preview,layout_id,revision,scenario,assessment,connections,design_final})=>({
    ...newChoice(title,preview,draftOf(preview,key)),layout_id,revision,
    ...(design_final?{designFinal:true}:{}),
    scenario:scenario??undefined,assessment:assessment??undefined,
    ...(connections ? {links:{yard:yard(connections.yard),levels:connections.levels.map(({kind,yard:outside,preview:upper,...rest})=>({
      ...rest,...(upper?{preview:upper}:{}),...(kind?{kind}:{}),...(outside?{yard:yard(outside)}:{}),
    }))}} : {}),
  }));
}

// Explicitly whitelist the persisted fields. Previews, raw files and undo stacks stay out of chat history.
export function saveBody(project:Project|undefined,choices:Choice[],selected:string,messages:ConversationMessage[],
  options:SaveOptions,workspace?:string|null):Omit<ConversationSave,"request_id"> {
  const updating=!!project && !options.copy;
  const included=choices.filter(c=>c.draft.id===selected || (updating && c.layout_id) || c.draft.id in options.titles);
  const keys=new Set(included.map(c=>c.draft.id));
  return {
    name:options.name.trim(),expected_workspace_id:workspace,venue_id:updating?project.venue_id:null,
    expected_version:updating?project.version:0,selected,keep_messages:options.keep,
    choices:included.map(({draft,title,layout_id,revision,modified,scenario,links,linksChanged,designFinal})=>({
      key:draft.id,title:(options.titles[draft.id]??title).trim(),
      ...(designFinal!==undefined?{design_final:designFinal}:{}),
      ...(linksChanged || (links && (!updating || !layout_id)) ? {connections:links?draftLinks(links):null}:{}),
      ...(scenario?{scenario:keys.has(scenario.base_key)?scenario:{...scenario,base_key:draft.id}}:{}),
      ...(updating && layout_id?{layout_id,revision}:{}),
      ...(!updating || !layout_id || modified ? {sketch:draft.sketch}:{}),
    })),
    messages:options.keep?messages.slice(-messageLimit).map(({role,text,choice_key,revision})=>({
      role,text,...(choice_key && keys.has(choice_key)?{choice_key,revision:updating?revision:null}:{}),
    })):[],
  };
}

export function markDesign(choices:Choice[],key?:string):Choice[] {
  if(key && !choices.some(c=>c.draft.id===key))throw Error("선택한 시안을 다시 확인해 주세요.");
  return choices.map(c=>c.draft.id===key ? {...c,designFinal:true,temporary:false} :
    c.designFinal ? {...c,designFinal:false} : c);
}

export function savedChoices(choices:Choice[],receipt:ConversationReceipt) {
  return receipt.choices.map(({key,title,layout_id,revision})=>{
    const item=choices.find(c=>c.draft.id===key)!;
    const retained=!item.scenario || receipt.choices.some(c=>c.key===item.scenario?.base_key);
    return {...item,title,layout_id,revision,modified:false,temporary:false,linksChanged:false,pendingLinks:undefined,
      scenario:retained?item.scenario:{...item.scenario!,base_key:key},
      assessment:!retained && item.assessment?{...item.assessment,extra_cost_krw:0}:item.assessment};
  });
}

export function savedMessages(messages:ConversationMessage[],receipt:ConversationReceipt) {
  const revisions=new Map(receipt.choices.map(c=>[c.key,c.revision]));
  return messages.map(m=>m.choice_key && m.revision==null?{...m,revision:revisions.get(m.choice_key)}:m);
}

export function changeSummary(latest:ConversationOut,choices:Choice[],selected:string) {
  const changed=latest.choices.flatMap(item=>{
    const before=choices.find(c=>c.layout_id===item.layout_id);
    if(!before)return [item.title+" 추가"];
    if(before.revision!==item.revision)return [item.title+" 버전 "+before.revision+" → "+item.revision];
    if(before.title!==item.title)return [before.title+" → "+item.title];
    return [];
  });
  if(latest.selected!==selected)changed.push("선택한 안 · "+latest.choices.find(c=>c.key===latest.selected)?.title);
  return changed.length ? changed.join(", ") : "대화 또는 저장 설정이 바뀌었습니다.";
}
