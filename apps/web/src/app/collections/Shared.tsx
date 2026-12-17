import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, ArrowUpRight, BadgeCheck, Bookmark, Cuboid, Heart } from "lucide-react";
import { api, ApiError, setActiveWorkspace } from "@/lib/api";
import { SITE_NAME } from "@/lib/brand";
import { collections, type CollectionItem } from "@/lib/collections";
import { Miniature } from "./Miniature";
import "../groundplan.css";
import "./collections.css";

export const categories = {cafe:"카페", party:"파티룸", banquet:"연회장", other:"기타"};
export const locationText = (item:CollectionItem) => [item.place,item.branch,item.floor].filter(Boolean).join(" · ");
export const toEntry = (item:CollectionItem) => "/collections/"+encodeURIComponent(item.id);
export function signInPath() {
  return "/account?next="+encodeURIComponent(location.pathname+location.search);
}

type Access = { workspace: string | null; name: string; viewer: boolean };
export type ItemUpdate = (item:CollectionItem) => void;
export type Actions = { access: Access; update: ItemUpdate; missing: () => void };

export function useConnection() {
  const [access,setAccess] = useState<Access>();
  const [refresh,setRefresh] = useState(0);
  const [error,setError] = useState("");
  const retry = useCallback(() => { setError(""); setRefresh(n=>n+1); }, []);
  useEffect(()=>{
    let active=true;
    api.account().then(identity=>{
      if (!active) return;
      const team=identity.workspaces.find(t=>t.id===identity.active);
      setActiveWorkspace(identity.active ?? null);
      setAccess({workspace:identity.active ?? null,name:team?.name ?? "",viewer:team?.role==="viewer"});
    }).catch(e=>{ if(active) setError(e.message); });
    return ()=>{active=false;};
  },[refresh]);
  useEffect(()=>{
    // Revalidate returned tabs, including a permalink withdrawn in a different window.
    const check=()=>{ if(!document.hidden) retry(); };
    document.addEventListener("visibilitychange",check);
    window.addEventListener("pageshow",check);
    window.addEventListener("focus",check);
    return ()=>{
      document.removeEventListener("visibilitychange",check);
      window.removeEventListener("pageshow",check);
      window.removeEventListener("focus",check);
    };
  },[retry]);
  return {access,error,retry};
}

// A reader can leave a saved list or a shared link open while the author withdraws it.
export function usePublicationUpdates(items: CollectionItem[] | undefined, refresh: () => void) {
  const keys = items?.filter(i=>!i.example).map(i=>
    i.id+"="+i.place_key+(i.official ? "."+i.official.id+"."+i.official.version : "")
  ).join("&");
  useEffect(()=>{
    if(!keys) return;
    const locations = new URLSearchParams(keys);
    const ids = Array.from(locations.keys());
    let active=true;
    let checking=false;
    const check=async()=>{
      if(document.hidden || checking) return;
      checking=true;
      try {
        for(let start=0;active && start<ids.length;start+=100){
          const slice=ids.slice(start,start+100);
          const status=await collections.availability(slice);
          if(active && slice.some(id=>status[id]!==locations.get(id))){refresh();return;}
        }
      } catch {
        // The next interval or focus will recheck a transient network failure.
      } finally { checking=false; }
    };
    const timer=window.setInterval(check,12000);
    return ()=>{active=false;window.clearInterval(timer);};
  },[keys,refresh]);
}

export function Frame({access,detail=false,children}: {access?:Access; detail?:boolean; children: ReactNode}) {
  return <main className="gp-home collection">
    <header className="gp-header">
      <Link className="gp-brand" href="/"><Cuboid aria-hidden="true"/>{SITE_NAME}</Link>
      <nav aria-label="주 메뉴">
        <Link href="/collections" aria-current={!detail?"page":undefined}>공간 컬렉션</Link>
        <Link href="/rentals">대관 문의함</Link>
        <Link href="/hosts">호스트 관리</Link>
        <Link href="/examples">공간 예제</Link>
        <Link href="/design/new">직접 설계</Link>
      </nav>
      {access?.workspace ?
        <Link className="gp-studio" href="/spaces">내 프로젝트 <ArrowRight size={15}/></Link> :
        <button className="gc-btn gc-header-login" onClick={()=>location.assign(signInPath())}>로그인 <ArrowRight size={15}/></button>}
    </header>
    <div className="gc-shell">
      {detail && <Link className="gc-back" href="/collections"><ArrowLeft size={16}/>공간 컬렉션</Link>}
      {children}
    </div>
  </main>;
}

export function Feedback({message,action,button="다시 시도",error=false}: {
  message:string; action?:()=>void; button?:string; error?:boolean;
}) {
  return <div className="gc-feedback" role={error?"alert":"status"}>
    <p>{message}</p>{action && <button className="gc-btn" onClick={action}>{button}</button>}
  </div>;
}

export function Reactions({item,actions,full=false}: {item:CollectionItem; actions: Actions; full?:boolean}) {
  const router=useRouter();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  async function toggle(key:"liked"|"saved") {
    if(!actions.access.workspace) { router.push(signInPath()); return; }
    setBusy(true); setError("");
    try {
      const result=await collections.react(item.id,{[key]:!item[key]});
      actions.update({...item,...result});
    } catch(e) {
      if(e instanceof ApiError && e.status===401) router.push(signInPath());
      else if(e instanceof ApiError && e.status===404) actions.missing();
      else setError(e instanceof Error?e.message:"요청을 처리할 수 없습니다.");
    } finally {setBusy(false);}
  }
  return <div className="gc-reactions">
    <button disabled={busy} aria-label={`${item.title} 좋아요`} aria-pressed={item.liked} title="좋아요"
      onClick={()=>void toggle("liked")}><Heart size={18} aria-hidden="true"/>{full?"좋아요 ":""}{item.likes}</button>
    <button disabled={busy} aria-label={`${item.title} 저장`} aria-pressed={item.saved} title={item.saved?"저장 취소":"저장"}
      onClick={()=>void toggle("saved")}><Bookmark size={18} aria-hidden="true"/>{full && (item.saved?"저장됨":"저장")}</button>
    {error && <small role="alert">{error}</small>}
  </div>;
}

export function Cards({items,actions}: {items:CollectionItem[]; actions:Actions}) {
  return <div className="gc-grid">{items.map(item=><article key={item.id} className="gc-card">
    <Link href={toEntry(item)} prefetch={false}>
      <div className="gc-model">
        <Miniature item={item}/>
        {item.official && <span className="gc-official-badge"><BadgeCheck size={16} aria-hidden/>공식 공간</span>}
      </div>
      <div className="gc-caption">
        <span>{categories[item.category]} · {item.purpose}</span>
        <span>{item.area_m2} m² · {item.seats}석</span>
      </div>
      <h3>{item.title}<ArrowUpRight size={19} aria-hidden="true"/></h3>
      <p>{locationText(item)}</p>
    </Link>
    <div className="gc-byline">
      <span>{item.author} · r{item.revision}</span>
      <Reactions item={item} actions={actions}/>
    </div>
  </article>)}</div>;
}
