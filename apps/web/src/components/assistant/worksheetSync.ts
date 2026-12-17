import {decodeWorksheet,type Worksheet} from "./delivery.ts";

// Only edited fields are persisted on this device. A missing cell has the
// same meaning as a blank input. A blank edit explicitly clears a value.
export type SheetDraft={before:Worksheet;edits:Worksheet};
export const emptyDraft=():SheetDraft=>({before:{},edits:{}});
export const hasEdits=(draft:SheetDraft)=>Object.keys(draft.edits).length>0;

export function editCells(team:Worksheet,draft:SheetDraft,diff:Worksheet):SheetDraft{
  const before={...draft.before};
  for(const key of Object.keys(diff)){
    if(!Object.hasOwn(before,key))before[key]=team[key]??"";
  }
  return {before,edits:{...draft.edits,...diff}};
}

export function applyCells(team:Worksheet,{edits}:SheetDraft){
  const values={...team};
  for(const [key,value] of Object.entries(edits)){
    if(value==="")delete values[key];
    else values[key]=value;
  }
  return values;
}

// On a successful write the submitted values are the new common ancestor,
// even if the user edited or erased the same input again during the request.
// After a 409 keep the original ancestor until that particular cell is resolved.
export function reconcile(team:Worksheet,draft:SheetDraft,submitted?:Worksheet){
  const next=emptyDraft();
  const conflicts:string[]=[];
  for(const [key,mine] of Object.entries(draft.edits)){
    const theirs=team[key]??"";
    const was=submitted ? submitted[key]??"" : draft.before[key];
    if(mine===theirs || mine===was)continue;
    if(theirs!==was)conflicts.push(key);
    next.before[key]=was;
    next.edits[key]=mine;
  }
  return {draft:next,conflicts};
}

export function chooseCell(team:Worksheet,draft:SheetDraft,key:string,mine:boolean){
  const theirs=team[key]??"";
  return reconcile(team,{before:{...draft.before,[key]:theirs},edits:{...draft.edits,[key]:mine?draft.edits[key]:theirs}});
}

export const legacySheetKey=(editionId:string)=>"dreyfusslab:delivery:1:"+editionId;
export const sheetPrefix=(editionId:string,actor:string)=>"dreyfusslab:delivery:2:"+editionId+":"+actor+":";

export type Recovery={key:string;raw:string;draft:SheetDraft;legacy:boolean};
export function parseRecovery(raw:string,legacy:boolean):SheetDraft{
  // A legacy worksheet has no common server revision. Only nonempty entries
  // are candidates for import. Different existing team values always conflict.
  const json=JSON.parse(raw);
  const read=(value:unknown)=>{
    if(!value || typeof value!=="object" || Array.isArray(value))throw Error("작업표 형식을 확인하세요.");
    const cells=decodeWorksheet(JSON.stringify(value));
    if(Object.entries(cells).some(([k,v])=>!k || Object.hasOwn(Object.prototype,k) || v.includes("\0")))
      throw Error("작업표 항목을 확인하세요.");
    return cells;
  };
  if(legacy){
    const changes=Object.fromEntries(Object.entries(read(json)).filter(([,v])=>v!==""));
    return editCells({},emptyDraft(),changes);
  }
  const edits=read(json.edits),before=read(json.before);
  if(Object.keys(edits).some(key=>!Object.hasOwn(before,key)))throw Error("작업표의 이전 값이 누락됐어요.");
  return {before,edits};
}

type StorageView=Pick<Storage,"getItem"|"length"|"key">;

// Called only after the server has verified the actor and editing permission.
// Each tab owns a different draft. Never let one save clear another tab's draft.
export function recoveries(storage:StorageView,editionId:string,actor:string,team:Worksheet,fields?:ReadonlySet<string>){
  const prefix=sheetPrefix(editionId,actor),legacyKey=legacySheetKey(editionId);
  const copies:Recovery[]=[];
  let warning="";
  for(let i=0;i<storage.length;i++){
    const key=storage.key(i);
    if(!key || (key!==legacyKey && !key.startsWith(prefix)))continue;
    const raw=storage.getItem(key);
    if(!raw)continue;
    try{
      const legacy=key===legacyKey;
      if(legacy && storage.getItem(key+":imported:"+actor)===raw)continue;
      const draft=parseRecovery(raw,legacy);
      if(fields && Object.keys(draft.edits).some(key=>!fields.has(key))){
        warning="이 발행본에 없는 항목이 포함된 기록은 이 기기에 그대로 두었어요.";
        continue;
      }
      if(hasEdits(reconcile(team,draft).draft))copies.push({key,raw,draft,legacy});
    }catch{warning="이 기기의 일부 기록을 읽을 수 없어 그대로 두었어요.";}
  }
  return {copies,warning};
}
