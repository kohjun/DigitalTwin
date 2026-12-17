import {useEffect,useRef,useState} from "react";
import {ApiError} from "@/lib/api";
import {syncPaths,type SyncTarget,type TourIndex} from "@/lib/projectSync";
import {compareDraft,draftKey,finishImport,parseDraft,pathScope,persistDraft,type PathDraft} from "./path-sync";
import {readPath,type TourPath} from "./tour-path";

function message(e:unknown){
  return e instanceof ApiError?e.message:"연결을 확인하고 다시 시도해 주세요.";
}

export function useTourPaths(target:SyncTarget|undefined,scene:string,legacy:string,levels:number){
  // TourSession remounts when the project, edition or scene changes.
  const [local,setLocal]=useState(()=>{
    if(target)return;
    try{return readPath(localStorage.getItem(legacy),levels);}catch{return;}
  });
  const [index,setIndex]=useState<TourIndex>();
  const [pending,setPending]=useState<PathDraft>();
  const [busy,setBusy]=useState(!!target);
  const [warning,warn]=useState("");
  const [hasLegacy,offer]=useState(false);
  const token=useRef(0);
  const actor=useRef<string|undefined>(undefined);
  const scope=target?pathScope(target,scene):"";
  const mine=index?.mine??null;
  const saved=pending?.path??mine?.path??local;
  const conflict=!!pending && compareDraft(pending,mine)==="conflict";

  function store(actor:string,previous:PathDraft|undefined,next?:PathDraft){
    try{return persistDraft(localStorage,draftKey(scope,actor),previous,next);}
    catch{return false;}
  }

  function acknowledge(actor:string,draft:PathDraft){
    store(actor,draft);
    if(draft.imported){
      try{
        finishImport(localStorage,legacy,draft);
        return !!localStorage.getItem(legacy);
      }catch{/* The server copy is already durable. */}
    }
  }

  function denyAccess(){
    setIndex(undefined);setPending(undefined);offer(false);
  }

  async function refresh(keep=pending,notice=""){
    if(!target)return;
    const current=++token.current;
    setBusy(true);warn("");
    try{
      const value=await syncPaths.read(target,scene);
      if(current!==token.current)return;
      actor.current??=value.actor;
      if(actor.current!==value.actor){
        // Cookies may now refer to another account in this same workspace.
        denyAccess();
        warn("계정이 바뀌었어요. 투어를 닫고 프로젝트를 다시 열어 주세요.");
        return;
      }
      let draft=keep;
      try{
        const raw=localStorage.getItem(draftKey(scope,value.actor));
        draft??=parseDraft(raw,levels);
        if(raw && !draft)notice="이 기기의 임시 경로를 읽지 못했어요.";
        // This unowned key predates sign-in. Never show or upload it without
        // confirmation from the person using this device.
        offer(!!readPath(localStorage.getItem(legacy),levels));
      }catch{
        notice="이 기기에서 임시 경로를 읽을 수 없어요. 서버 저장 상태를 확인하세요.";
      }
      if(draft && compareDraft(draft,value.mine)==="saved"){
        const previous=acknowledge(value.actor,draft);
        if(previous!==undefined)offer(previous);
        draft=undefined;
        notice="";
      }
      setIndex(value);setPending(draft);warn(notice);
    }catch(e){
      if(current!==token.current)return;
      if(e instanceof ApiError && [401,403,404].includes(e.status))denyAccess();
      warn("경로를 불러오지 못했어요. "+message(e));
    }finally{
      if(current===token.current)setBusy(false);
    }
  }

  useEffect(()=>{
    if(target)void refresh();
    return ()=>{token.current++;};
  },[scope]);

  async function write(path:TourPath,shared:boolean,draft?:PathDraft){
    if(!target || !index?.can_edit || busy)return;
    const current=++token.current;
    setBusy(true);warn("");
    const durable=!draft || store(index.actor,pending,draft);
    if(draft)setPending(draft);
    try{
      const saved=await syncPaths.write(target,scene,{
        actor:index.actor,expected_revision:mine?.revision??0,path,shared,
      });
      // Even if the tour was closed while the request was in flight, remove
      // this exact draft after acknowledgement. A newer trace wins locally.
      const previous=draft && acknowledge(index.actor,draft);
      if(current!==token.current)return;
      if(previous!==undefined)offer(previous);
      setIndex({...index,mine:saved});
      setPending(undefined);
    }catch(e){
      if(current!==token.current)return;
      const error=message(e)+(!durable?" 임시 보관에도 실패했어요. 투어를 닫기 전에 저장하세요.":"");
      if(e instanceof ApiError && [401,403,404].includes(e.status))denyAccess();
      if(e instanceof ApiError && e.status===409)await refresh(draft,error);
      else warn((draft?"내 경로를 저장하지 못했어요. ":"공유 설정을 확인하지 못했어요. ")+error);
    }finally{
      if(current===token.current)setBusy(false);
    }
  }

  function save(path:TourPath,imported?:string){
    if(target){
      void write(path,false,{path,expected_revision:mine?.revision??0,imported});
    }else{
      setLocal(path);warn("");
      try{localStorage.setItem(legacy,JSON.stringify(path));}
      catch{warn("이 기기에 저장할 수 없어 지금 열린 투어에서만 재생할 수 있어요.");}
    }
  }

  function importPrevious(){
    if(!window.confirm("이 기기에 저장해 둔 본인의 경로인가요? 비공개로 프로젝트에 옮기고 이전 기기 기록을 지웁니다."+
      (mine?" 서버의 내 경로를 교체하고 팀 공유를 중지합니다.":"")))return;
    try{
      const raw=localStorage.getItem(legacy);
      const path=readPath(raw,levels);
      if(!raw || !path){offer(false);warn("이 장면에서 가져올 수 있는 경로가 없어요.");return;}
      save(path,legacy);
    }catch{warn("이전 경로를 읽지 못했어요.");}
  }

  function discard(){
    if(!index || !pending || !window.confirm("아직 서버에 저장되지 않은 이 기기의 임시 경로를 버릴까요?"))return;
    if(!store(index.actor,pending))warn("다른 탭에서 임시 경로가 변경됐거나 기기 저장소에 접근할 수 없어요.");
    else warn("");
    setPending(undefined);
  }

  return {index,mine,saved,pending,warning,busy,conflict,hasLegacy,importPrevious,discard,save,
    canRecord:!target || (!!index?.can_edit && !busy && !pending),
    refresh:()=>void refresh(),
    retry:()=>{if(pending)save(pending.path,pending.imported);},
    share:()=>{if(mine && !pending)void write(mine.path,!mine.shared);},
  };
}

export type TourPaths=ReturnType<typeof useTourPaths>;
