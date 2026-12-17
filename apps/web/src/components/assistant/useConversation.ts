import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { parseTeamPath, teamPath, type TeamRequest } from "@/lib/projectScope";
import { api, ApiError, setActiveWorkspace, type ConversationMessage, type Identity } from "@/lib/api";
import { changeSummary, messageLimit, newChoice, openChoices, restoreConnections, saveBody, savedChoices, savedMessages,
  type Choice, type Draft, type Project, type SaveOptions } from "./conversation";

import { draftLinks, type LinkDraft } from "../archviz/connected-types";
const sessionKey="groundplan.chat.v1";
type Session = {
  current: Draft; initial?: Draft; history: Draft[]; messages: ConversationMessage[];
  choices: (Omit<Choice,"model"|"links"|"media"> & {connections?:LinkDraft})[]; workspace?:string|null; resume?:boolean; rehearsal?:boolean;
};
type Failure={error:string; conflict?:string};
function projectUrl(id?:string) {
  const url=new URL(window.location.href);
  if(url.searchParams.has("teamView")){
    for(const key of ["teamView","edition","floor","choice","revision"])url.searchParams.delete(key);
  }
  if(id)url.searchParams.set("project",id);else url.searchParams.delete("project");
  window.history.replaceState(window.history.state,"",url);
}
function guest(info?:Identity) {return info?.mode==="workspace" && !info.active;}

export function useConversation() {
  const router=useRouter();
  const [project,setProject]=useState<Project>();
  const [teamRequest,setTeamRequest]=useState<TeamRequest>();
  const [choices,setChoices]=useState<Choice[]>([]);
  const [selectedChoice,setSelectedChoice]=useState("");
  const active=choices.find(c=>c.draft.id===selectedChoice);
  const [history,setHistory]=useState<Draft[]>([]);
  const [messages,setMessages]=useState<ConversationMessage[]>([]);
  const [dirty,setDirty]=useState(false);
  const [storageError,setStorageError]=useState(false);
  const [account,setAccount]=useState<Identity>();
  const [restoring,setRestoring]=useState(true);
  const [busy,setBusy]=useState("");
  const [saving,setSaving]=useState(false);
  const [saveOpen,setSaveOpen]=useState(false);
  const [failure,setFailure]=useState<Failure>();
  const [loadError,setLoadError]=useState("");
  const afterSave=useRef(false);
  const lock=useRef(false);
  const retry=useRef<{body:string;id:string}|undefined>(undefined);

  function say(text:string,role:ConversationMessage["role"]="agent",choice_key=selectedChoice) {
    setMessages(list=>[...list.slice(1-messageLimit),{role,text,choice_key:choice_key||null}]);
    if(choice_key && project?.keep_messages!==false)setDirty(true);
  }
  useEffect(()=>{
    let live=true;
    async function restore() {
      const id=new URLSearchParams(window.location.search).get("project");
      lock.current=true;
      try {
        if(id)setBusy("저장한 배치와 대화를 여는 중…");
        const info=await api.account();
        if(!live)return;
        setAccount(info);
        setActiveWorkspace(info.active??null);
        if(id){
          if(!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id))throw new Error("프로젝트 주소를 확인해 주세요.");
          const link=parseTeamPath("/"+window.location.search);
          if(guest(info) || (link && !info.active)){
            router.replace("/account?next="+encodeURIComponent(link?teamPath(link,link.view):"/?project="+id));return;
          }
          const data=await api.placeConversation(id);
          if(!live)return;
          const {venue_id,version,name,keep_messages}=data;
          setProject({venue_id,version,name,keep_messages});
          const target=link?.choice && data.choices.find(c=>c.key===link.choice && c.revision===link.revision);
          setChoices(openChoices(data));setSelectedChoice(target?target.key:data.selected);setMessages(data.messages);
          if(link && info.active){
            if(link.choice && !target)setLoadError("링크를 만든 뒤 배치가 변경됐어요. 현재 배치에서 경로를 확인해 주세요.");
            else setTeamRequest(link);
          }
          if(data.choices.some(c=>c.design_recheck))
            setMessages([...data.messages,{role:"agent",text:"최종 선택 당시와 같은 버전인지 확인이 필요해요. 시안 비교에서 최종안을 다시 선택하고 저장해 주세요."}]);
          return;
        }
        const raw=sessionStorage.getItem(sessionKey);
        if(!raw)return;
        const session:Session=JSON.parse(raw);
        if(session.workspace && session.workspace!==info.active)return;
        setBusy("이전 초안을 여는 중…");
        const options:Session["choices"]=session.choices.length ? session.choices :
          [{title:"원안",draft:session.current,initial:session.initial??session.current}];
        const restored=await Promise.all(options.map(async ({draft,title,initial,connections,...comparison})=>{
          const preview=await api.previewPlace(draft.sketch);
          const extras=connections && await restoreConnections(connections,sketch=>api.previewPlace(sketch));
          return {...newChoice(title,preview,draft),initial:initial??draft,...comparison,...extras};
        }));
        if(!live)return;
        setChoices(restored);setSelectedChoice(session.current.id);
        setMessages(session.messages);setHistory(session.history);setDirty(true);
        if(restored.some(item=>item.pendingLinks))return;
        if(session.resume && !guest(info)){afterSave.current=!!session.rehearsal;setSaveOpen(true);}
      } catch (e) {
        if(live)setLoadError(id ? (e instanceof ApiError && [403,404].includes(e.status)
          ?"이 팀에서 열 수 없는 프로젝트입니다. 계정과 편집 권한을 확인해 주세요."
          :"프로젝트를 열지 못했어요. 주소와 연결 상태를 확인해 주세요.") :
          "계정 또는 이전 초안을 불러오지 못했어요. 연결과 탭 저장소를 확인해 주세요.");
      } finally {
        if(live){lock.current=false;setBusy("");setRestoring(false);}
      }
    }
    void restore();
    return ()=>{live=false;};
  },[router]);

  useEffect(()=>{
    if(project || !active || busy)return;
    const session:Session={current:active.draft,history,messages,workspace:account?.active,
      choices:choices.map(({title,draft,initial,scenario,assessment,temporary,links,pendingLinks,designFinal})=>({title,draft,initial,scenario,assessment,temporary,designFinal,
        connections:pendingLinks ?? (links && draftLinks(links))}))};
    try { sessionStorage.setItem(sessionKey,JSON.stringify(session));setStorageError(false); }
    catch { setStorageError(true); }
  },[active,history,messages,choices,busy,project,account]);

  useEffect(()=>{
    if(!saving && (!dirty || (!project && !storageError)))return;
    function warn(e:BeforeUnloadEvent) {e.preventDefault();e.returnValue=true;}
    window.addEventListener("beforeunload",warn);
    return ()=>window.removeEventListener("beforeunload",warn);
  },[dirty,project,storageError,saving]);

  function clearProject(){
    setTeamRequest(undefined);
    if(!project)try {sessionStorage.removeItem(sessionKey);}catch{setStorageError(true);}
    setLoadError("");setFailure(undefined);setProject(undefined);setHistory([]);setChoices([]);
    setSelectedChoice("");setMessages([]);setDirty(false);projectUrl();retry.current=undefined;
  }
  function detachProject(){
    setTeamRequest(undefined);
    setProject(undefined);projectUrl();setFailure(undefined);retry.current=undefined;
    setMessages(list=>list.map(m=>({...m,revision:null})));
  }
  function rehearse(){
    if(lock.current || !active)return;
    if(choices.length<2){say("먼저 배치 비교에서 후보를 추가하거나 현재 안을 복제해 주세요.");return;}
    if(!dirty && active.layout_id){router.push("/rehearsals/"+active.layout_id);return;}
    save(true);
  }
  function save(rehearsal=false){
    if(!active || lock.current)return;
    afterSave.current=rehearsal;
    setFailure(undefined);
    if(guest(account)){
      try {
        const raw=sessionStorage.getItem(sessionKey);
        if(storageError || !raw)throw new Error();
        sessionStorage.setItem(sessionKey,JSON.stringify({...JSON.parse(raw),resume:true,rehearsal}));
        router.push("/account?next=%2F");
      }catch{setStorageError(true);}
      return;
    }
    setSaveOpen(true);
  }
  function allowReplace(){
    if(!dirty || !active)return true;
    if(window.confirm("저장하지 않은 배치와 대화가 있어요. 저장하지 않고 새로 시작할까요? "+
      (guest(account)?"보관하려면 취소 후 ‘로그인 후 저장’을 눌러 주세요.":"취소하면 먼저 저장할 수 있어요.")))return true;
    if(!guest(account))setSaveOpen(true);
    return false;
  }
  async function submit(options:SaveOptions){
    if(!active || lock.current)return;
    lock.current=true;setSaving(true);setFailure(undefined);
    try{
      const info=await api.account();
      if(guest(info) || !account || info.active!==account.active || info.email!==account.email || info.mode!==account.mode)
        throw new Error("계정이나 팀이 바뀌었습니다. 다른 탭에서 원래 계정과 팀으로 돌아온 뒤 다시 저장하세요.");
      if(info.workspaces.find(w=>w.id===info.active)?.role==="viewer")
        throw new Error("이 팀에서 저장하려면 편집 권한이 필요합니다.");
      setActiveWorkspace(info.active??null);
      const body=saveBody(project,choices,selectedChoice,messages,options,info.active);
      if(afterSave.current && body.choices.length<2)throw new Error("리허설에서 비교할 배치안을 2개 이상 저장하세요.");
      const signature=JSON.stringify(body);
      if(retry.current?.body!==signature)retry.current={body:signature,id:crypto.randomUUID()};
      const receipt=await api.savePlaceConversation({...body,request_id:retry.current.id});
      setChoices(savedChoices(choices,receipt));
      setMessages(savedMessages(body.messages,receipt));
      setProject({venue_id:receipt.venue_id,name:options.name.trim(),version:receipt.version,keep_messages:options.keep});
      setDirty(false);setSaveOpen(false);retry.current=undefined;
      if(!project)try{sessionStorage.removeItem(sessionKey);setStorageError(false);}catch{setStorageError(true);}
      projectUrl(receipt.venue_id);
      const target=receipt.choices.find(c=>c.key===receipt.selected);
      if(afterSave.current && target)router.push("/rehearsals/"+target.layout_id);
      afterSave.current=false;
    }catch(e){
      if(e instanceof ApiError && e.status===409 && project && !options.copy){
        const latest=await api.placeConversation(project.venue_id).catch(()=>null);
        // A preview can also expire with HTTP 409. Only offer to fork an actual version conflict.
        if(!latest || (latest.version===project.version && latest.choices.every(head=>
          choices.some(c=>c.layout_id===head.layout_id && c.revision===head.revision)))){
          setFailure({error:e.message});
          return;
        }
        setFailure({error:"이 프로젝트가 다른 곳에서 변경됐어요. 현재 작업은 그대로 남아 있어요.",
          conflict:"저장본 "+latest.version+" · "+changeSummary(latest,choices,selectedChoice)});
      }else setFailure({error:e instanceof Error && !(e instanceof TypeError)?e.message:"저장 결과를 확인하지 못했어요. 연결을 확인하고 같은 내용으로 다시 저장하세요."});
    }finally{lock.current=false;setSaving(false);}
  }
  const partial=choices.find(item=>item.pendingLinks);
  const warning=partial && "‘"+partial.title+"’에서 "+((partial.links?.levels.length??0)+2)+"층부터 불러오지 못했어요. 다시 시도하거나 ‘층·야외 연결’에서 자료를 다시 올려 주세요. 저장하면 현재 열린 층만 포함됩니다.";
  return {project,choices,setChoices,active,selectedChoice,setSelectedChoice,messages,setMessages,say,dirty,setDirty,
    history,setHistory,lock,busy,setBusy,saving,saveOpen,save:()=>save(),rehearse,submit,closeSave:()=>{afterSave.current=false;setSaveOpen(false);},
    clearProject,detachProject,allowReplace,failure,loadError:loadError||warning,storageError,restoring,guest:guest(account),
    teamSession:!!account?.active,teamRequest,clearTeamRequest:()=>{
      if(teamRequest){setTeamRequest(undefined);projectUrl(project?.venue_id);}
    },workspace:account?.workspaces.find(w=>w.id===account.active)?.name};
}
