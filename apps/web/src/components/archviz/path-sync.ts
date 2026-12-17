import type {SyncTarget,TourRecord} from "@/lib/projectSync";
import {readPath,type TourPath} from "./tour-path.ts";

export type PathDraft={path:TourPath;expected_revision:number;imported?:string};

export function pathScope(target:SyncTarget,scene:string){
  return JSON.stringify([target.venue,target.edition,target.layout??target.choice,target.revision,scene]);
}

// A role or account change must never pick up another person's unsent trace.
// The server verifies the same actor when handling the conditional update.
export function draftKey(scope:string,actor:string){
  return "dreyfusslab:walk:draft:1:"+actor+":"+scope;
}

export function parseDraft(raw:string|null,levels:number):PathDraft|undefined {
  if(!raw || raw.length>1_501_000)return;
  try{
    const data=JSON.parse(raw);
    const expected=data.expected_revision;
    if(!Number.isSafeInteger(expected) || expected<0)return;
    const path=readPath(JSON.stringify(data.path),levels);
    if(path)return {expected_revision:expected,path,...(typeof data.imported==="string"?{imported:data.imported}:{})};
  }catch{return;}
}

export function samePath(a:TourPath,b:TourPath){
  if(a===b)return true;
  if(a.duration!==b.duration || a.frames.length!==b.frames.length)return false;
  return a.frames.every((f,i)=>{
    const g=b.frames[i],p=f.point,q=g.point;
    return f.time===g.time && f.heading===g.heading && f.pitch===g.pitch &&
      !!f.cut===!!g.cut && !!f.mark===!!g.mark && p.level===q.level &&
      p.x===q.x && p.y===q.y && p.height===q.height &&
      p.pathHeading===q.pathHeading && p.stairProgress===q.stairProgress;
  });
}

// A lost response does not mean the save failed. Object field order and
// omitted false flags can change on the server, but each camera sample matters.
export function compareDraft(draft:PathDraft,record:Pick<TourRecord,"revision"|"path"|"shared">|null){
  if(record && !record.shared && record.revision>draft.expected_revision && samePath(draft.path,record.path))return "saved";
  return (record?.revision??0)===draft.expected_revision?"pending":"conflict";
}

type DraftStorage=Pick<Storage,"getItem"|"removeItem"|"setItem">;

function serialize({expected_revision,path:{duration,frames},imported}:PathDraft){
  return JSON.stringify({expected_revision,path:{duration,frames},imported});
}

// A late response must not delete a newer draft belonging to another tab.
export function persistDraft(storage:DraftStorage,key:string,old:PathDraft|undefined,next:PathDraft|undefined){
  const current=storage.getItem(key);
  if(current!==null && (!old || current!==serialize(old)))return false;
  if(next)storage.setItem(key,serialize(next));
  else if(current!==null)storage.removeItem(key);
  return true;
}

export function finishImport(storage:DraftStorage,key:string,draft:PathDraft){
  if(draft.imported!==key)return;
  const raw=storage.getItem(key);
  const earlier=readPath(raw,Number.MAX_SAFE_INTEGER);
  if(earlier && samePath(draft.path,earlier) && storage.getItem(key)===raw)storage.removeItem(key);
}
