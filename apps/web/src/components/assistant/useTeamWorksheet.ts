import {useEffect,useRef,useState} from "react";
import {ApiError} from "@/lib/api";
import {syncSheet,type SyncTarget,type SheetRecord} from "@/lib/projectSync";
import {decodeWorksheet,type Worksheet} from "./delivery";
import {applyCells,chooseCell,editCells,emptyDraft,hasEdits,legacySheetKey,reconcile,recoveries,sheetPrefix,
  type Recovery,type SheetDraft} from "./worksheetSync";

type State={
  record?:SheetRecord;
  draft:SheetDraft;
  conflicts:string[];
  copies:Recovery[];
  busy:""|"저장 중"|"불러오는 중";
  error:string;
  warning:string;
  cached:boolean;
  locked:boolean;
  local:Worksheet;
  raw:string|null;
};
const noCache="이 기기에 임시 저장하지 못했어요. 팀 저장을 확인하거나 CSV로 내려받으세요.";

function initial(legacyKey:string,team:boolean):State{
  const state:State={draft:emptyDraft(),conflicts:[],copies:[],busy:"",error:"",warning:"",
    cached:false,locked:false,local:{},raw:null};
  if(!team){
    try{
      state.raw=localStorage.getItem(legacyKey);
      state.local=decodeWorksheet(state.raw);
    }catch{state.warning="현장 기록을 읽을 수 없어 변경 내용을 저장할 수 없어요. CSV로 내려받으세요.";}
  }
  return state;
}

export function useTeamWorksheet(editionId:string,target:SyncTarget|undefined,fields:ReadonlySet<string>){
  const legacyKey=legacySheetKey(editionId);
  const [state,setState]=useState(()=>initial(legacyKey,!!target));
  const latest=useRef(state);
  const live=useRef(false);
  const pending=useRef<Promise<void>|null>(null);
  const draftKey=useRef("");
  const imported=useRef<Recovery|null>(null);
  function publish(diff:Partial<State>){
    if(!live.current)return;
    const next={...latest.current,...diff};
    if(diff.draft && next.record?.can_edit){
      try{
        if(hasEdits(diff.draft)){
          draftKey.current ||= sheetPrefix(editionId,next.record.actor)+crypto.randomUUID();
          localStorage.setItem(draftKey.current,JSON.stringify(diff.draft));
          next.cached=true;
        }else{
          if(draftKey.current)localStorage.removeItem(draftKey.current);
          next.cached=false;
          const source=imported.current;
          if(source && localStorage.getItem(source.key)===source.raw){
            // Leave the original local-only file intact. A receipt for this
            // actor prevents importing the same copy again after a later edit.
            if(source.legacy)localStorage.setItem(source.key+":imported:"+next.record.actor,source.raw);
            else localStorage.removeItem(source.key);
          }
          imported.current=null;
        }
        if(next.warning===noCache)next.warning="";
      }catch{next.warning=noCache;next.cached=false;}
    }
    latest.current=next;setState(next);
  }
  function change(diff:Worksheet){
    const now=latest.current;
    if(!target){
      const local={...now.local,...diff};
      if(now.warning){publish({local});return;}
      try{
        if(localStorage.getItem(legacyKey)!==now.raw){
          publish({local,warning:"다른 탭에서 기록이 변경됐어요. CSV로 내려받은 후 다시 여세요."});
          return;
        }
        const raw=JSON.stringify(local);
        localStorage.setItem(legacyKey,raw);publish({raw,local});
      }catch{publish({local,warning:"저장 공간을 사용할 수 없어요. 닫기 전에 CSV로 내려받으세요."});}
      return;
    }
    if(!now.record?.can_edit || now.locked || now.conflicts.length)return;
    const draft=editCells(now.record.values,now.draft,diff);
    // A revert must still counteract a write that is already in flight.
    publish({draft:now.busy==="저장 중"?draft:reconcile(now.record.values,draft).draft});
  }
  function merge(record:SheetRecord,submitted?:Worksheet){
    const current=latest.current;
    if(current.record && current.record.actor!==record.actor){
      publish({locked:true,error:"로그인 계정이 바뀌었어요. 작업표를 닫고 다시 여세요."});
      return;
    }
    if(!record.can_edit){
      publish({record,locked:false,copies:[],draft:emptyDraft(),conflicts:[],
        warning:hasEdits(current.draft)?"편집 권한이 변경되어 팀에 저장하지 못했어요.":""});
      return;
    }
    let device={};
    if(!current.record || !current.record.can_edit){
      try{device=recoveries(localStorage,editionId,record.actor,record.values,fields);}
      catch{device={warning:noCache};}
    }
    publish({...device,record,locked:false,...reconcile(record.values,current.draft,submitted)});
  }

  // All actions share one in-flight operation. The second writer first fetches
  // the new revision. Retry only disjoint edits, never a contested cell.
  async function run(sync:SyncTarget,readFirst:boolean){
    publish({busy:readFirst?"불러오는 중":"저장 중",error:""});
    try{
      if(readFirst)merge(await syncSheet.read(sync));
      for(let attempt=0;attempt<2 && live.current;attempt++){
        const {record,conflicts,draft,locked}=latest.current;
        if(!record?.can_edit || locked || conflicts.length || !hasEdits(draft))return;
        const values=applyCells(record.values,draft);
        publish({busy:"저장 중"});
        try{
          const ack=await syncSheet.write(sync,{actor:record.actor,expected_revision:record.revision,values});
          merge(ack,values);
          return;
        }catch(e){
          if(!(e instanceof ApiError && e.status===409))throw e;
          merge(await syncSheet.read(sync));
          if(attempt && !latest.current.conflicts.length && hasEdits(latest.current.draft))
            throw Error("팀 작업표가 다시 변경됐어요. 최신 내용을 확인한 뒤 다시 저장하세요.");
        }
      }
    }catch(e){
      const blocked=e instanceof ApiError && [401,403,404,409].includes(e.status);
      publish({error:e instanceof Error && !(e instanceof TypeError)?e.message:"연결을 확인한 뒤 다시 시도하세요.",
        locked:blocked || latest.current.locked});
    }finally{publish({busy:""});}
  }
  function synchronize(readFirst=false){
    if(!target)return Promise.resolve();
    return pending.current??=run(target,readFirst).finally(()=>{pending.current=null;});
  }
  function recover(copy:Recovery){
    const {record,locked,draft,busy}=latest.current;
    if(!record?.can_edit || busy || locked || hasEdits(draft))return;
    try{
      if(localStorage.getItem(copy.key)!==copy.raw){
        publish({...recoveries(localStorage,editionId,record.actor,record.values,fields),
          warning:"이 기기 기록이 바뀌었어요. 최신 기록을 확인하세요."});
        return;
      }
    }catch{publish({warning:noCache});return;}
    imported.current=copy;
    publish({...reconcile(record.values,copy.draft),error:"",copies:latest.current.copies.filter(c=>c!==copy)});
  }
  function choose(key:string,mine:boolean){
    const {record,draft,conflicts}=latest.current;
    if(record?.can_edit && conflicts.includes(key))
      publish({...chooseCell(record.values,draft,key,mine),error:""});
  }
  function dirty(){return hasEdits(latest.current.draft);}
  async function close(){
    if(!target || !dirty())return true;
    if(!latest.current.conflicts.length && !latest.current.error)await synchronize();
    if(!dirty())return true;
    const question=latest.current.cached
      ?"팀에 저장되지 않은 변경이 있어요. 이 기기에 임시로 남기고 닫을까요? 다시 열면 미저장 기록을 불러올 수 있어요."
      :"변경을 저장하지 못했어요. 닫으면 사라져요. 그래도 닫을까요?";
    return window.confirm(question);
  }
  useEffect(()=>{
    live.current=true;
    const read=()=>{void synchronize(true);};
    const unload=(e:BeforeUnloadEvent)=>{if(dirty()){e.preventDefault();e.returnValue=true;}};
    if(target){
      read();
      window.addEventListener("online",read);
      window.addEventListener("beforeunload",unload);
    }
    return ()=>{
      live.current=false;
      window.removeEventListener("online",read);
      window.removeEventListener("beforeunload",unload);
    };
  },[editionId]);
  const dirtyNow=hasEdits(state.draft);
  useEffect(()=>{
    if(!dirtyNow || state.busy || state.error || state.conflicts.length)return;
    const id=setTimeout(()=>{void synchronize();},500);
    return ()=>clearTimeout(id);
  },[state,dirtyNow]);
  const values=target?applyCells(state.record?.values??{},state.draft):state.local;
  return {...state,values,dirty:dirtyNow,change,synchronize,choose,recover,close,
    editable:!target || (!!state.record?.can_edit && !state.locked && !state.conflicts.length)};
}
