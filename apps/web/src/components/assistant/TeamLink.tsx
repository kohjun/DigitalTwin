import {useState} from "react";
import {teamPath,type SyncTarget,type TeamRequest} from "@/lib/projectScope";

export default function TeamLink({target,view}:{target:SyncTarget;view:TeamRequest["view"]}){
  const [copied,setCopied]=useState("");
  const [fallback,setFallback]=useState("");
  const path=teamPath(target,view);
  async function copy(){
    const url=new URL(path,window.location.origin).href;
    setCopied("");setFallback("");
    try{await navigator.clipboard.writeText(url);setCopied(path);}
    catch{setFallback(url);}
  }
  return <>
    <button type="button" onClick={copy} title="이 프로젝트를 편집할 수 있는 팀원만 열 수 있어요.">
      {copied===path?"팀 링크 복사됨":"팀 링크 복사"}
    </button>
    {fallback.endsWith(path) && <input aria-label="팀 링크" readOnly value={fallback} onFocus={e=>e.target.select()}/>}
  </>;
}
