import {request} from "./api";
import type {components} from "@edt/api-types";
import type {SyncTarget} from "./projectScope";
import type {TourPath} from "../components/archviz/tour-path";

export type {SyncTarget} from "./projectScope";
export {syncSceneKey} from "./syncSceneKey";

type Schema=components["schemas"];
export type SheetRecord=Schema["WorksheetOut"];
// The API strips null optional camera coordinates when persisting a trace.
export type TourRecord=Omit<Schema["TourRecord"],"path"> & {path:TourPath};
export type TourIndex=Omit<Schema["TourLibrary"],"mine"|"team"> & {mine:TourRecord|null;team:TourRecord[]};

const root=(t:SyncTarget)=>"/studio/place-conversations/"+encodeURIComponent(t.venue);
function sheetUrl(target:SyncTarget){
  if(!target.edition)throw Error("발행 버전을 확인해 주세요.");
  return root(target)+"/editions/"+target.edition+"/worksheet";
}
function pathsUrl(target:SyncTarget,scene:string){
  const params=new URLSearchParams({scene});
  if(target.edition)params.set("edition",String(target.edition));
  else if((target.choice || target.layout) && target.revision!==undefined){
    if(target.choice)params.set("choice",target.choice);
    else params.set("layout",target.layout!);
    params.set("revision",String(target.revision));
  }else throw Error("저장한 배치 버전을 확인해 주세요.");
  return root(target)+"/tour-paths?"+params;
}
const read=():RequestInit=>({cache:"no-store",signal:AbortSignal.timeout(20000)});
const put=(body:unknown):RequestInit=>({...read(),method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
export const syncSheet={
  read:(t:SyncTarget)=>request<SheetRecord>(sheetUrl(t),read()),
  write:(t:SyncTarget,body:Schema["WorksheetWrite"])=>request<SheetRecord>(sheetUrl(t),put(body)),
};
export const syncPaths={
  read:(t:SyncTarget,scene:string)=>request<TourIndex>(pathsUrl(t,scene),read()),
  write:(t:SyncTarget,scene:string,body:Schema["TourWrite"])=>
    request<TourRecord>(pathsUrl(t,scene),put(body)),
};
