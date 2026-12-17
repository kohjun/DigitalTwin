"use client";

import { useEffect, useMemo, useState } from "react";
import { assemble } from "../archviz/connect-levels";
import { api, type DraftAction, type EventBrief, type PlaceIntent, type PlacePreview, type Point, type WalkthroughOut } from "@/lib/api";
import { fromInput, sketchFor, type Option } from "@/lib/placeDraft";
import { choiceLimit, draftOf, markDesign, newChoice, type Draft, type Choice } from "./conversation";
import { useConversation } from "./useConversation";
import { detailCommand,isDetailRequest } from "./designCommand";
import type { Links } from "../archviz/connected-types";
import type { ReviewResult } from "./refinement";
import { changeFloor, floorLabel, ground, historyAt, onFloor, yardAt, type Focus } from "./levelEdits";
import { comparisonGroup, describePlan, keptChoices, mergeBrief, sameFurniture, summary } from "./eventPlanning";
import { assertInteriorChanged, interiors, styleAction, styleReply, styleRooms, type InteriorStyle, type LightSettings } from "./interiors";

export type Attachment = { file: File; plan: boolean };
const help = "장소명이나 지도 링크를 입력하거나 사진·도면을 첨부해 보세요. 공간을 만든 뒤에는 ‘의자 두 개 추가’, ‘오른쪽으로 20cm 옮겨줘’, ‘배치 비교’, ‘둘러보기’처럼 말해 주세요.";
const nouns = { chair:"의자", table:"테이블", sofa:"소파", plant:"화분", bench:"벤치", bed:"침대", bookcase:"책장", tv:"TV" };
const styles = { open:"중앙에 여유를 두는", social:"모임에 맞는", rows:"줄을 맞춘" };

export function dimensions(model: PlacePreview) {
  const { place, evidence } = model;
  return +(evidence?.room_width_m ?? place.width_m).toFixed(2)+" × "+ +(evidence?.room_depth_m ?? place.depth_m).toFixed(2)+"m";
}

export function basis(model: PlacePreview) {
  const e = model.evidence;
  if (e?.status !== "applied") return "유형별 추정";
  return e.sources?.some(s=>s.kind==="plan") ? "도면 기반" : e.sources?.some(s=>s.kind==="video") ? "영상 기반" : "사진 기반";
}

export function seats(model: PlacePreview) {
  return (model.doc.objects ?? []).reduce((sum,item)=>sum+(item.seat_count ?? 0),0);
}

function describe(model: PlacePreview, searched: boolean) {
  const e = model.evidence;
  const reason = e?.status==="applied" ? basis(model)+"으로 추정한 초안입니다. 현장에서 치수와 위치를 확인해 주세요."
    : !searched ? "입력한 조건과 공간 유형으로 가구를 배치했어요."
    : (e?.status==="busy" || e?.status==="unavailable" ? "지금은 공개 자료를 확인할 수 없어" : "확인된 실내 자료가 없어")+" 공간 유형으로 추정했어요. 사진이나 도면을 첨부해 다시 만들 수 있어요.";
  const name=[model.place.name, model.place.address, model.place.floor_label].filter(Boolean).join(" ");
  return name+" · "+dimensions(model)+" 공간을 만들었어요. "+reason;
}

function toAction(intent: PlaceIntent, op: DraftAction["op"]): DraftAction {
  const { kind, object_id, count, dx_m, dy_m, rotation_deg, style } = intent;
  return { op, kind, object_id, count, dx_m, dy_m, rotation_deg, style,
    ...(op==="style" && {interior_style:intent.interior_style}),
    ...((op==="style" || op==="lighting") && {space_id:intent.space_id,
      brightness_pct:intent.brightness_pct,temperature_k:intent.temperature_k}) };
}

export function useSpaceAgent() {
  const conversation=useConversation();
  const {choices,setChoices,selectedChoice,setSelectedChoice,active,history,setHistory,
    lock,setBusy,say,setMessages,setDirty,clearProject,allowReplace}=conversation;
  const model=active?.model, current=active?.draft;
  const [focus,setFocus]=useState<Focus>(ground);
  const [overview,setOverview]=useState(false);
  const links=active?.links;
  const assembled=useMemo(()=>links && model?assemble(model,links):undefined,[model,links]);
  const index=links && focus.index<=links.levels.length?focus.index:0;
  const outside=!!(focus.outside && links && yardAt(links,index));
  const editModel=index?links?.levels[index-1]?.preview:model;
  const [pending,setPending] = useState<{options:Option[]; intent:PlaceIntent; prompt:string}>();
  const [selected,setSelected] = useState<string|null>(null);
  const [view,setView] = useState<"render"|"top">("render");
  const [walk,setWalk] = useState<WalkthroughOut["walkthrough"]>();
  const [opening,setOpening]=useState<"film"|"walk"|"edit"|"connect">("film");
  const [linking,setLinking]=useState(false);
  const [reviewing,setReviewing]=useState(false);
  const [designPanel,setDesignPanel]=useState<"compare"|"handoff"|"editions">();
  const [pair,setPair]=useState<[string,string]>();
  const [styling,setStyling]=useState<{theme?:InteriorStyle;roomId?:string;tab?:"finishes"|"furniture";itemId?:string} & Partial<LightSettings>>();
  const [cinema,setCinema]=useState<"film"|"walk"|false>(false);
  const {teamRequest}=conversation;
  useEffect(()=>{
    if(teamRequest?.edition)setDesignPanel("editions");
    else if(teamRequest?.choice)setCinema("walk");
  },[teamRequest]);
  const [eventDialog,setEventDialog]=useState<"brief"|"results">();
  const [returnTo,setReturnTo]=useState<string>();
  const [eventKey,setEventKey]=useState<string>();
  const eventBase=choices.find(c=>c.draft.id===eventKey)??active;
  const compared=eventBase?.assessment?comparisonGroup(choices,eventBase.scenario):[];
  const [feedback,setFeedback]=useState<{base:string;lines:string[]}>();

  function startOver(){
    if(lock.current || !allowReplace())return;
    setCinema(false);setLinking(false);setStyling(undefined);setFocus(ground);setOverview(false);
    clearProject();setDesignPanel(undefined);setSelected(null);setPending(undefined);setWalk(undefined);setView("render");
    setReturnTo(undefined);setEventKey(undefined);
  }

  function applyReview(result:ReviewResult){
    if(!active || lock.current)return;
    if(result.measured && !index && conversation.project)conversation.detachProject();
    if(result.measured){
      setHistory(list=>list.filter(h=>index ? (h.id!==selectedChoice || h.level!==index) : !!h.level));
    }else{
      const prior=index ? {id:selectedChoice,sketch:links!.levels[index-1].sketch,level:index} : active.draft;
      setHistory(list=>[...list.slice(-39),prior]);
    }
    setChoices(result.choices.map(c=>{
      const before=choices.find(old=>old.draft.id===c.draft.id);
      return c.designFinal && (before?.model!==c.model || before?.links!==c.links) ? {...c,designFinal:false} : c;
    }));setDirty(true);setReviewing(false);setWalk(undefined);
    setSelected(null);setEventKey(undefined);setReturnTo(undefined);setPending(undefined);
    const details=[result.measured?"실측값 반영":"",result.added?"가구 "+result.added+"개 추가":"",
      result.skipped?"겹치거나 구역을 벗어난 후보 "+result.skipped+"개 제외":""].filter(Boolean);
    say((links?floorLabel(links,index)+" · ":"")+details.join(" · ")+". "+
      (result.measured && !index && conversation.project?"저장한 원본은 유지됩니다. 새 프로젝트로 저장해 주세요.":"배치와 치수를 확인해 주세요."));
  }

  function applyLinks(links?:Links,edit=false,level=0,exterior=false){
    if(!active || lock.current)return;
    const open=links && edit && level>0 && links.levels[level-1]?.preview ? level:0;
    setChoices(list=>list.map(item=>item.draft.id===selectedChoice?
      {...item,links,pendingLinks:undefined,linksChanged:true,temporary:false,designFinal:false}:item));
    setLinking(false);setDirty(true);setWalk(undefined);
    setHistory(list=>list.filter(h=>h.id!==selectedChoice||(!h.outdoor && (!h.level ||
      links?.levels[h.level-1]?.sketch===active.links?.levels[h.level-1]?.sketch))));
    setSelected(null);setOverview(false);setFocus({index:open,outside:!!(links && exterior && yardAt(links,open))});
    setCinema(links&&!edit?"walk":false);
  }

  async function run(label:string,task:()=>Promise<void|false>,onError?:(message:string)=>void) {
    if(lock.current)return false;
    lock.current=true; setBusy(label);
    try { return await task()!==false; }
    catch(cause) {
      const message=cause instanceof Error && !(cause instanceof TypeError) ? cause.message : "연결을 확인한 뒤 다시 시도해 주세요.";
      if(onError)onError(message);else say(message,"error");
      return false;
    } finally { lock.current=false;setBusy(""); }
  }

  function show(next:PlacePreview,draft:Draft,previous?:Draft) {
    if(previous)setHistory(list=>[...list.slice(-39),previous]);
    setChoices(list=>list.map(item=>item.draft.id===draft.id?
      {...item,draft,model:next,modified:true,temporary:false,assessment:undefined,designFinal:false}:
      item.scenario?.base_key===draft.id?{...item,assessment:undefined}:item));
    setReturnTo(undefined);setEventKey(undefined);
    setSelected(null);setPending(undefined);setDirty(true);
  }
  const lastEdit=active && historyAt(history,active,{index,outside});

  async function loadFloor(choice:Choice,n:number){
    if(!n)return choice;
    const connected=choice.links!, upper=connected.levels[n-1];
    if(upper?.preview)return choice;
    if(!upper)throw Error("연결된 층을 선택해 주세요.");
    const preview=await api.previewPlace(upper.sketch);
    const levels=connected.levels.map((u,i)=>i!==n-1?u:{...u,preview,floor:preview.floor,doc:preview.doc});
    return {...choice,links:{...connected,levels}};
  }

  function selectFloor(n:number,out=false){
    if(!active || !links)return;
    return run("층을 여는 중…", async()=>{
      const next=await loadFloor(active,n);
      if(next!==active)setChoices(list=>list.map(c=>c===active?next:c));
      setFocus({index:n,outside:out});setSelected(null);setOverview(false);
    });
  }
  function chooseObject(id:string|null){
    if(id && links)setFocus({index,outside:id.startsWith("yard-")});
    setSelected(id);
  }
  function buildingView(){
    if(!links || lock.current)return;
    setSelected(null);setOverview(true);
  }

  async function editConnected(text:string, direct?:DraftAction, understood?:PlaceIntent){
    if(!active || !links)return;
    let choice=active, edits=history, target={index,outside:direct?.object_id ? direct.object_id.startsWith("yard-"):outside}, selectedId=selected;
    const replies:string[]=[];
    const parts=text.split(/(?:하고|그리고|[,，])\s*(?=(?:지상\s*)?\d+\s*층)/);
    if(parts.length>8)throw Error("층별 요청은 한 번에 8개까지 입력해 주세요.");
    let changed=false, showView:typeof view|undefined;
    for(const phrase of parts){
      const parsed=onFloor(links,phrase,target);
      if(parsed.index!==target.index || parsed.outside!==target.outside)selectedId=null;
      target={index:parsed.index,outside:parsed.outside};
      const location=floorLabel(links,target.index)+(target.outside?" 야외":"");
      choice=await loadFloor(choice,target.index);
      if(!direct && /^(?:보기|보여\s*줘|이동|편집|전환|선택|평면(?:도)?|3[Dd]|입체)?[.!]?$/.test(parsed.text)){
        if(parsed.text.includes("평면"))showView="top";
        if(/3d|입체/i.test(parsed.text))showView="render";
        replies.push(location+" 편집 화면을 열었어요.");continue;
      }
      const intent=direct?null:understood??await api.interpretPlace({text:parsed.text,active:true,selected:selectedId});
      if(intent && !["add","rotate","remove","move","arrange","alternative","undo","reset","style","lighting"].includes(intent.op)){
        if(!parsed.explicit && parts.length===1)return perform(intent);
        if(intent.op==="render" || intent.op==="top"){showView=intent.op;continue;}
        throw Error(intent.message||"층 번호와 함께 가구 종류와 작업을 입력해 주세요.");
      }
      const op=direct?.op??intent!.op;
      const command=op==="undo"||op==="reset"?op:direct??toAction(intent!,op as DraftAction["op"]);
      if(op==="style" || op==="lighting" || op==="customize"){
        if(target.outside)throw Error("실내 공간을 선택한 뒤 인테리어를 적용해 주세요.");
        showView="render";
      }
      const result=await changeFloor(choice,target,command,edits,api);
      choice=result.choice;edits=result.history;selectedId=result.selected;changed=true;
      const action=typeof command==="string"?undefined:command;
      if(action?.op==="style" || action?.op==="lighting" || action?.op==="customize"){
        const changedModel=target.index ? choice.links!.levels[target.index-1].preview! : choice.model;
        replies.push(location+" · "+styleReply(changedModel,action));
        continue;
      }
      const item=action?.kind?nouns[action.kind]:"가구";
      const qty=action?.count??1;
      const response=op==="undo"?"한 단계 되돌렸어요.":op==="reset"?"처음 배치로 돌아왔어요.":
        op==="add"?item+" "+qty+"개를 추가했어요.":op==="remove"?item+" "+qty+"개를 삭제했어요.":
        op==="rotate"?item+" 회전 각도를 "+action?.rotation_deg+"° 조정했어요.":op==="move"?item+" 위치를 옮겼어요.":"가구를 재배치했어요.";
      replies.push(location+" · "+response+(intent?.message?" "+intent.message:""));
    }
    setChoices(list=>list.map(c=>c===active?(changed?{...choice,designFinal:false}:choice):changed && c.scenario?.base_key===active.draft.id && choice.model!==active.model?
      {...c,assessment:undefined}:c));
    if(changed){setHistory(edits);setDirty(true);setReturnTo(undefined);setEventKey(undefined);}
    setSelected(selectedId);setFocus(target);setOverview(false);
    if(showView)setView(showView);
    if(replies.length)say(replies.join("\n"));
  }

  function quickAction(op:"add"|"rotate"|"remove",kind?:DraftAction["kind"]){
    if(!links || (!selected && op!=="add"))return;
    return run("배치를 확인하는 중…",()=>editConnected("",{op,kind,object_id:op==="add"?undefined:selected,
      count:1,rotation_deg:90,dx_m:0,dy_m:0,style:"open"}));
  }

  function applyInterior(action:DraftAction,onError:(message:string)=>void){
    return run(action.op==="lighting"?"조명을 조절하는 중…":"인테리어를 적용하는 중…",async()=>{
      if(!model || !current || !editModel || outside)return false;
      if(links)await editConnected("",action);
      else await edit(action,model,current);
      setStyling(undefined);
    },onError);
  }

  async function designVariant(reference:Choice,level:number,room:string,theme:keyof typeof interiors,onError:(message:string)=>void){
    let result:Choice|undefined;
    await run("새 인테리어 시안을 만드는 중…",async()=>{
      if(choices.length>=choiceLimit)throw Error("저장할 배치안을 정리한 뒤 다시 시도해 주세요.");
      if(reference.pendingLinks)throw Error("연결한 층을 모두 불러온 후 다시 시도해 주세요.");
      const origin=level ? await loadFloor(reference,level) : reference;
      const title=interiors[theme].label;
      let name:string=title, n=2;
      while(choices.some(c=>c.title===name))name=title+" "+n++;
      const copy={...newChoice(name,origin.model),links:origin.links,media:origin.media};
      const action=styleAction(room,theme);
      if(copy.links){
        const {choice}=await changeFloor(copy,{index:level,outside:false},action,[],api);
        result=choice;
      }else{
        const model=await api.applyPlaceAction(copy.draft.sketch,action);
        assertInteriorChanged(copy.model,model);
        result={...copy,model,draft:draftOf(model,copy.draft.id)};
      }
      setChoices([...choices,result]);setDirty(true);
      say("‘"+reference.title+"’을 복제해 ‘"+name+"’ 시안을 만들었어요.","agent",result.draft.id);
    },onError);
    return result;
  }

  function chooseDesign(choice?:Choice){
    if(lock.current)return;
    if(choice)selectChoice(choice,false);
    setChoices(list=>markDesign(list,choice?.draft.id));setDirty(true);
    say(choice?"‘"+choice.title+"’을 최종 인테리어로 선택했어요. 이 안을 수정하면 최종 표시가 해제돼요.":
      "최종안 선택을 해제했어요.","agent",choice?.draft.id??selectedChoice);
  }

  function forkEdition(source:Choice,title:string){
    if(lock.current || choices.length>=choiceLimit)return;
    const separate=JSON.stringify(source.model.floor)!==JSON.stringify(model?.floor);
    if(separate && !allowReplace())return;
    let name=title,n=1;
    while(choices.some(c=>c.title===name))name=title+" "+(++n);
    const copy={...newChoice(name,source.model),links:source.links};
    if(separate){
      // A conversation shares one base floor. Never pair an old floor with
      // today's geometry or discard unsaved edits when forking a past issue.
      clearProject();setChoices([copy]);selectChoice(copy,false);
      say("현재 프로젝트와 도면이 달라 별도 초안으로 열었어요. 새 프로젝트로 저장하세요.","agent",copy.draft.id);
    }else{
      setChoices([...choices,copy]);selectChoice(copy);
    }
    setDesignPanel(undefined);
    setCinema(false);setView("render");
  }

  function duplicate(){
    if(!active || lock.current || choices.length>=choiceLimit)return;
    const base=active.title.replace(/( 사본 \d+)+$/,"").slice(0,91);
    let number=1;
    while(choices.some(c=>c.title===base+" 사본 "+number))number++;
    const copy=newChoice(base+" 사본 "+number,active.model);
    copy.links=active.links;copy.media=active.media;
    setChoices([...choices,copy]);selectChoice(copy);
  }

  async function plan(brief:EventBrief,base:Choice,known:Choice[],fromForm=false) {
    const key=base.draft.id;
    const retained=keptChoices(known,key,selectedChoice);
    const available=choiceLimit-retained.length;
    if(!available){
      say("이 프로젝트에 이미 배치안이 12개 있어요. 새 프로젝트에서 비교해 주세요.","agent",key);
      return;
    }
    setBusy("행사 배치를 만들고 좌석 접근성과 통로 폭을 확인하는 중…");
    const response=await api.planEvent(base.draft.sketch,brief);
    const scenario={base_key:key,brief};
    const matched=new Map<string,Choice>();
    const added:Choice[]=[];
    for(const proposal of response.proposals){
      const old=retained.find(c=>c.draft.id!==key && c.scenario?.base_key===key && !c.modified &&
        sameFurniture(c.model,proposal.preview));
      if(old)matched.set(old.draft.id,{...old,scenario,assessment:proposal.assessment});
      else if(added.length<available)added.push({...newChoice(proposal.title,proposal.preview),
        scenario,assessment:proposal.assessment,temporary:true,links:base.links,media:base.media});
    }
    const results=[...matched.values(),...added];
    // Keep previous previews too if none satisfy the new request.
    const list=results.length?retained:known;
    const updated=list.map(c=>c.draft.id===key?{...c,scenario,assessment:response.baseline,temporary:false}:matched.get(c.draft.id)??c);
    setChoices([...updated,...added]);setDirty(true);setEventKey(key);
    setFeedback(results.length?undefined:{base:key,lines:response.guidance});
    if(known===choices && selectedChoice!==key){
      setReturnTo(selectedChoice);setSelectedChoice(key);setSelected(null);setFocus(ground);
    }
    if(results.length){setView("top");setFocus(ground);setSelected(null);setOverview(false);}
    say(describePlan(response,results),"agent",key);
    if(fromForm)setEventDialog("results");
  }

  function planFromForm(brief:EventBrief){
    if(!eventBase)return;
    return run("행사 조건을 확인하는 중…",async()=>{
      setEventDialog(undefined);
      say(summary(brief)+" 배치안 비교","user",eventBase.draft.id);
      await plan(brief,eventBase,choices,true);
    });
  }

  async function perform(intent:PlaceIntent, preview=model, draft=current) {
    const op=intent.op;
    if(op==="help"){say(intent.message || help);return;}
    if(!preview || !draft){say("먼저 공간을 만들어 주세요. "+help);return;}
    switch(op) {
      case "plan": {
        const known=preview===model?choices:[newChoice("원안",preview,draft)];
        const base=intent.option!=null?known[intent.option-1]:known.find(c=>c.draft.id===draft.id);
        if(!base || !intent.brief){say("조건을 적용할 배치안 번호를 확인해 주세요.");return;}
        await plan(mergeBrief(base.scenario?.brief,intent.brief),base,known);return;
      }
      case "top": case "render":
        setOverview(false);setView(op); say(op==="top"?"위에서 본 평면으로 전환했어요.":"입체 보기로 전환했어요.");return;
      case "walk":
        if(preview===model && active?.links){setCinema("walk");return;}
        setBusy("둘러보기 동선을 계산하는 중…");
        setWalk((await api.walkPlace(draft.sketch)).walkthrough);say("현재 배치로 둘러보기를 열었어요.","agent",draft.id);return;
      case "undo": case "reset": {
        if(op==="undo" && returnTo){
          const previous=choices.find(c=>c.draft.id===returnTo);
          if(previous){
            setSelectedChoice(returnTo);setReturnTo(undefined);setSelected(null);setEventKey(undefined);setDirty(true);
            say("‘"+previous.title+"’ 배치로 돌아왔어요.","agent",returnTo);return;
          }
        }
        const target=op==="undo" ? lastEdit : active?.initial;
        if(!target || target===draft){say("이전 배치가 없어요.");return;}
        show(await api.previewPlace(target.sketch),target,op==="reset"?draft:undefined);
        if(op==="undo")setHistory(h=>h.filter(d=>d!==target));
        say(op==="undo"?"한 단계 되돌렸어요.":"처음 배치로 돌아왔어요.");return;
      }
      case "compare": {
        setBusy("가구와 통로를 확인하며 배치안을 만드는 중…");
        const alternatives=await api.comparePlaces(draft.sketch);
        if(!alternatives.length){say("같은 가구로 통로를 확보할 수 있는 다른 배치를 찾지 못했어요. 가구 수를 줄여 보세요.");return;}
        const known=preview===model?choices: [newChoice("원안",preview,draft)];
        const footprints=new Set(known.map(c=>JSON.stringify(c.model.doc.objects)));
        const links=known.find(c=>c.draft.id===draft.id)?.links;
        const added=alternatives.filter(a=>!footprints.has(JSON.stringify(a.preview.doc.objects)))
          .slice(0,choiceLimit-known.length).map(a=>({...newChoice(a.title,a.preview),links,media:known.find(c=>c.draft.id===draft.id)?.media}));
        if(!added.length){say(known.length>=choiceLimit?"한 프로젝트에 배치안을 12개까지 보관할 수 있어요.":"이미 같은 배치안이 있어요.");return;}
        setChoices([...known,...added]);setDirty(true);
        setOverview(false);setFocus(ground);setSelected(null);setView("top");say("새 배치 "+added.length+"개를 추가했어요. ‘2번으로 바꿔줘’처럼 선택할 수 있어요.","agent",draft.id);return;
      }
      case "select": {
        const choice=choices[(intent.option??0)-1];
        if(!choice){say("표시된 배치안의 번호를 골라 주세요.");return;}
        selectChoice(choice);return;
      }
      case "search": case "generate": return;
      default: await edit(toAction(intent,op),preview,draft,intent.message);
    }
  }

  async function edit(action:DraftAction, preview:PlacePreview, draft:Draft, note="") {
    const next=await api.applyPlaceAction(draft.sketch,action);
    if(action.op==="style" || action.op==="lighting" || action.op==="customize"){
      assertInteriorChanged(preview,next);
      show(next,draftOf(next,draft.id),draft);
      setView("render");
      say(styleReply(next,action),"agent",draft.id);
      return;
    }
    const before = new Map(preview.doc.objects?.map(item=>[item.id,item]));
    const changed = action.op==="remove" ? before.get(action.object_id??"")
      : action.count===1 && action.op!=="arrange" && action.op!=="alternative"
        ? next.doc.objects?.find(o=>JSON.stringify(o.footprint)!==JSON.stringify(before.get(o.id)?.footprint)) : undefined;
    show(next,draftOf(next,draft.id),draft);
    const label=action.kind?nouns[action.kind]:changed?.label.split(" · ")[0] || "선택한 가구";
    const reply = action.op==="add" ? label+" "+action.count+"개를 추가했어요."
      : action.op==="remove" ? label+" "+action.count+"개를 삭제했어요."
      : action.op==="rotate" ? label+" 회전 각도를 "+action.rotation_deg+"° 조정했어요."
      : action.op==="move" ? label+" 위치를 옮겼어요."
      : styles[action.style]+" 배치로 바꿨어요.";
    if(changed && action.op!=="remove")setSelected(changed.id);
    say([reply,note].filter(Boolean).join(" "),"agent",draft.id);
  }

  function selectChoice(choice:Choice,announce=true) {
    if(choice.draft.id!==selectedChoice){
      setOverview(false);setFocus(ground);
      setReturnTo(choice.scenario && choice.draft.id!==choice.scenario.base_key?selectedChoice:undefined);
      setSelectedChoice(choice.draft.id);setSelected(null);setPending(undefined);setDirty(true);
      if(choice.temporary)setChoices(list=>list.map(c=>c===choice?{...c,temporary:false}:c));
    }
    setEventKey(undefined);setEventDialog(undefined);
    if(!announce)return;
    const blocked=choice.model.report.seat_access?.blocked;
    say("‘"+choice.title+"’ 배치를 선택했어요."+(blocked ? " 접근이 어려운 좌석이 "+blocked+"개 있어요. 가구 간격을 확인해 주세요." : ""),"agent",choice.draft.id);
  }

  async function created(result:PlacePreview,prompt:string,intent?:PlaceIntent,searched=false,media?:Attachment[]) {
    const draft=draftOf(result);
    setFocus(ground);setOverview(false);
    clearProject();setSelected(null);setPending(undefined);setView("render");setWalk(undefined);
    setReturnTo(undefined);setEventKey(undefined);
    setChoices([{...newChoice("원안",result,draft),media}]);setSelectedChoice(draft.id);setDirty(true);
    setMessages([{role:"user",text:prompt,choice_key:draft.id},{role:"agent",text:describe(result,searched),choice_key:draft.id}]);
    if(intent?.then)await perform({...intent,op:intent.then},result,draft);
    const preview=!intent?.then || intent.then==="add" || intent.then==="arrange";
    setLinking(preview && opening==="connect");
    setCinema(preview && (opening==="film"||opening==="walk") ? opening : false);
  }
  async function choose(item:Option,intent:PlaceIntent,prompt:string) {
    setBusy("공개 자료와 실내 구조를 확인하는 중…");
    await created(await api.reconstructPlace(sketchFor(item)),prompt,intent,true);
  }
  function send(text:string,attachments:Attachment[]=[]){
    if(active && !attachments.length && isDetailRequest(text)){
      return run("수정할 공간과 집기를 확인하는 중…",async()=>{
        say(text,"user");
        const label=text.match(/^\s*([a-l]|\d+)\s*안(?:의|에서|을|를)?\s*/i);
        const ordinal=label && (/\d/.test(label[1])?+label[1]-1:label[1].toUpperCase().charCodeAt(0)-65);
        const source=ordinal==null?active:choices[ordinal];
        if(!source || source.pendingLinks)throw Error("시안 번호와 층 연결을 확인해 주세요.");
        const phrase=text.slice(label?.[0].length??0).trim();
        const parsed=onFloor(source.links??{levels:[]},phrase,source===active?{index,outside}:ground);
        if(parsed.outside)throw Error("실내 공간의 가구와 마감을 선택해 주세요.");
        const base=await loadFloor(source,parsed.index);
        const model=parsed.index?base.links!.levels[parsed.index-1].preview!:base.model;
        const action=detailCommand(model,parsed.text,source===active && parsed.index===index?selected:null);
        if(source===active && !/복제|사본|비교|새\s*시안/.test(text)){
          if(source.links)await editConnected((parsed.index+1)+"층",action);
          else await edit(action,model,base.draft);
          return;
        }
        if(choices.length>=choiceLimit)throw Error("시안을 추가할 공간이 없어요.");
        const copy={...newChoice("수정안 "+(choices.length+1),base.model),links:base.links,media:base.media};
        let next:Choice;
        if(copy.links)next=(await changeFloor(copy,{index:parsed.index,outside:false},action,[],api)).choice;
        else{
          const result=await api.applyPlaceAction(copy.draft.sketch,action);
          assertInteriorChanged(copy.model,result);
          next={...copy,model:result,draft:draftOf(result,copy.draft.id)};
        }
        setChoices([...choices,next]);selectChoice(next,false);setFocus({index:parsed.index,outside:false});
        setPair([source.draft.id,next.draft.id]);setDesignPanel("compare");
        say("‘"+source.title+"’을 복제해 ‘"+next.title+"’에 반영했어요. 두 시안을 비교해 보세요.","agent",next.draft.id);
      });
    }
    if(model && !attachments.length && /^(?:최종\s*)?(?:시안\s*비교|사양서|발행\s*(?:기록|목록|이력|본))(?:\s*(?:보기|열어\s*줘|보여\s*줘|비교해\s*줘))?[.!]?$/u.test(text.trim())){
      if(text.includes("발행") && !conversation.project)say("저장한 프로젝트에서 발행 기록을 열 수 있어요.");
      else if(text.includes("사양서") && !choices.some(c=>c.designFinal && !c.pendingLinks)){
        say("시안 비교에서 모든 층을 확인하고 최종안을 선택하세요.");setDesignPanel("compare");
      }else setDesignPanel(text.includes("발행")?"editions":text.includes("사양서")?"handoff":"compare");
      return Promise.resolve(true);
    }
    if(editModel && !attachments.length && /^(?:인테리어(?:\s*스타일)?|스타일)(?:\s*(?:선택|보기|보여\s*줘|추천))?[.!]?$/.test(text.trim())){
      if(outside || !styleRooms(editModel).length)say("이 기능은 실내 공간에서 사용할 수 있어요.");
      else {setOverview(false);setStyling({});}
      return Promise.resolve(true);
    }
    if(editModel && !attachments.length && /^(?:사진\s*비교|원본\s*비교|실측\s*보정|공간\s*보정|사진\s*보정)(?:해\s*줘|하기)?[.!]?$/.test(text.trim())){
      setOverview(false);setFocus({index,outside:false});setReviewing(true);return Promise.resolve(true);
    }
    if(model && !attachments.length && /^(?:다음\s*층|\d*층|야외|계단|층·야외)\s*(?:연결|추가)(?:해\s*줘|하기)?[.!]?$/.test(text.trim())){
      setLinking(true);return Promise.resolve(true);
    }
    if(model && !attachments.length && /^(?:공간을?\s*)?(?:직접\s*둘러보|직접\s*걸어보|걸어\s*다니)(?:기|고\s*싶어|게\s*해\s*줘)?[.!]?$/i.test(text.trim())){
      setCinema("walk");
      return Promise.resolve(true);
    }
    if(model && !attachments.length && /^(?:40초\s*)?(?:공간\s*)?(?:투어|투어\s*영상|영상\s*투어|시네마틱)(?:\s*(?:재생|보기|보여\s*줘|시작|해\s*줘))*[.!]?$/i.test(text.trim())){
      setCinema("film");
      return Promise.resolve(true);
    }
    if(model && !attachments.length && /리허설|시뮬레이션|(?:대기\s*시간|혼잡도|병목).*(?:비교|예측|분석)/.test(text)
      && !/https?:|지도|검색|생성|만들어/.test(text)){
      conversation.rehearse();
      return Promise.resolve(true);
    }
    return run("요청을 확인하는 중…",async()=>{
      const prompt=[text,attachments.length?"첨부 자료 "+attachments.length+"개":""].filter(Boolean).join(" · ");
      if(links && !attachments.length && text.trim() && !/https?:|장소\s*검색|지도\s*링크/.test(text)){
        if(/^(?:전체\s*건물|건물\s*전체|조감도)(?:\s*(?:보기|보여\s*줘))?[.!]?$/.test(text.trim())){
          setOverview(true);setSelected(null);return;
        }
        const floorSpecific=/^(?:지상\s*)?\d+\s*층|^(?:실내|야외|옥상|테라스|마당|주차장)/.test(text.trim()) ||
          links.levels.some(u=>text.trim().startsWith(u.name));
        if(floorSpecific){
          say(prompt,"user");
          return editConnected(text.trim());
        }
      }
      const intent=text ? await api.interpretPlace({text,active:!!model && !attachments.length,selected:attachments.length?null:selected}) : undefined;
      const replacing=attachments.length || intent?.op==="generate" || intent?.op==="search";
      if(replacing && !allowReplace())return false;
      if(!replacing || !model)say(prompt,"user");
      if(attachments.length){
        if(intent?.op==="help" && /치수|80m|가로와 세로/.test(intent.message))throw new Error(intent.message);
        const data=new FormData();
        for(const a of attachments)data.append(a.plan?"plans":"files",a.file);
        if(intent?.op==="generate"){
          if(intent.width_m && intent.depth_m && /\d\s*(m|미터)?\s*(×|x|\*|✕|,?\s*세로)/i.test(text)){
            data.set("width_m",String(intent.width_m)); data.set("depth_m",String(intent.depth_m));
          }
          data.set("category",intent.category??"cafe");data.set("name",intent.name);
        } else if(intent?.op==="search" && !/https?:|\n/i.test(intent.query) && intent.query.length<=200)data.set("name",intent.query);
        setBusy("첨부 자료에서 공간 구조와 가구를 확인하는 중…");
        const follow = intent && ["walk","compare","add","arrange","plan"].includes(intent.op) ?
          {...intent,then:intent.op as PlaceIntent["then"]}:intent;
        await created(await api.importPlace(data),prompt,follow,false,attachments);return;
      }
      if(!intent)return;
      if((intent.op==="style" || intent.op==="lighting") && editModel && !outside && styleRooms(editModel).length>1){
        setOverview(false);setStyling({theme:intent.interior_style??undefined,
          brightness_pct:intent.brightness_pct??undefined,temperature_k:intent.temperature_k??undefined});return;
      }
      if(pending && intent.op==="select"){
        const item=pending.options[(intent.option??0)-1];
        if(item)await choose(item,pending.intent,pending.prompt);else say("목록에서 장소 번호를 골라 주세요.");return;
      }
      setPending(undefined);
      if(intent.op==="generate"){
        const place=sketchFor({name:intent.name,category:intent.category??"cafe",address:"",floor_label:"",
          source_label:"대화로 생성",width_m:intent.width_m,depth_m:intent.depth_m});
        await created(await api.previewPlace({place}),prompt,intent);
      } else if(intent.op==="search"){
        setBusy("장소를 찾는 중…");
        const found=await api.searchPlaces(intent.query);
        if(found.matches.length>1){
          setPending({options:found.matches,intent,prompt});return;
        }
        setBusy("공개 자료와 실내 구조를 확인하는 중…");
        const place=found.matches.length?sketchFor(found.matches[0]):fromInput(found);
        await created(await api.reconstructPlace(place),prompt,intent,true);
      } else if(links && (intent.op==="undo" && returnTo && !lastEdit)){
        await perform(intent);setFocus(ground);setOverview(false);
      } else if(links && ["add","rotate","remove","move","arrange","alternative","undo","reset","style","lighting"].includes(intent.op)){
        await editConnected(text.trim(),undefined,intent);
      } else await perform(intent);
    });
  }

  function move(id:string,center:Point) {
    const fp=editModel?.doc.objects?.find(o=>o.id===id)?.footprint;
    if(links){
      const pos=id.startsWith("yard-")?assembled?.building.levels[index]?.doc.objects?.find(o=>o.id===id)?.footprint:fp;
      if(!pos || pos.shape==="polygon")return Promise.resolve(false);
      return run("위치를 확인하는 중…",()=>editConnected("",{op:"move",object_id:id,
        dx_m:center[0]-pos.center[0],dy_m:center[1]-pos.center[1],count:1,rotation_deg:0,style:"open"}));
    }
    if(!fp || fp.shape==="polygon" || !model || !current)return Promise.resolve(false);
    return run("위치를 확인하는 중…",()=>edit({op:"move",object_id:id,dx_m:center[0]-fp.center[0],
      dy_m:center[1]-fp.center[1],count:1,rotation_deg:0,style:"open"},model,current));
  }

  return {...conversation,model,selected,setSelected:chooseObject,view,setView,walk,closeWalk:()=>setWalk(undefined),pending,send,
    index,outside,assembled,editModel,overview,buildingView,selectFloor,quickAction,styling,setStyling,applyInterior,
    opening,setOpening,cinema,setCinema,linking,setLinking,applyLinks,reviewing,setReviewing,applyReview,
    pick:(option:Option)=>pending && run("분석 중…",()=>choose(option,pending.intent,pending.prompt)),
    selectChoice,canUndo:!!lastEdit || !!returnTo,move,duplicate,startOver,designVariant,chooseDesign,
    designPanel,setDesignPanel,forkEdition,pair,setPair,
    compared,eventDialog,setEventDialog,eventBase,planFromForm,
    eventFeedback:feedback?.base===eventBase?.draft.id?feedback?.lines:undefined};
}

export type SpaceAgent = ReturnType<typeof useSpaceAgent>;
