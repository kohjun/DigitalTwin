"use client";

import { BadgeCheck, Bookmark, Heart, MapPin, Search, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { collections, type Category, type CollectionItem } from "@/lib/collections";
import { ApiError } from "@/lib/api";
import { Cards, categories, Feedback, Frame, locationText, signInPath, useConnection, usePublicationUpdates } from "./Shared";

type Filters = {q:string;category:string;place_key:string;saved:boolean;liked:boolean;official_only:boolean};
const empty: Filters={q:"",category:"",place_key:"",saved:false,liked:false,official_only:false};

export function CollectionGallery({initial}:{initial:Filters}) {
  const router=useRouter();
  const {access,error:accountError,retry}=useConnection();
  const [filter,setFilter]=useState({...initial,category:Object.hasOwn(categories,initial.category)?initial.category:""});
  const [items,setItems]=useState<CollectionItem[]>();
  const [offset,setOffset]=useState(0);
  const [more,setMore]=useState(false);
  const [error,setError]=useState("");
  const [place,setPlace]=useState("");
  const privateList=(filter.saved || filter.liked) && !access?.workspace;
  usePublicationUpdates(items,retry);

  // On session revalidation, pages previously appended to this list may have
  // been withdrawn or belong to a different account's saved collection.
  useEffect(()=>{
    setOffset(0); setItems(undefined); setMore(false); setPlace("");
  },[access]);

  function change(patch:Partial<Filters>) {
    const value={...filter,...patch};
    const query=new URLSearchParams();
    for(const [k,v] of Object.entries(value)) if(v)query.set(k,String(v));
    // Keep state on browser back without a navigation for each search character.
    history.replaceState(history.state,"",query.size?"/collections?"+query:"/collections");
    setFilter(value);
    setError(""); setItems(undefined); setOffset(0); setMore(false);
  }

  useEffect(()=>{
    if(!access || privateList)return;
    let current=true;
    const delay=window.setTimeout(()=>{
      const {category,q,...other}=filter;
      collections.list({...other,q:q.trim(),offset,category:(category || undefined) as Category|undefined}).then(rows=>{
        if(!current)return;
        setError(""); setMore(rows.length===24);
        setItems(previous=>!offset?rows:[...new Map([...(previous??[]),...rows].map(row=>[row.id,row])).values()]);
        if(filter.place_key && rows.length)setPlace(locationText(rows[0]));
      }).catch(e=>{
        if(!current)return;
        if(e instanceof ApiError && e.status===401) router.push(signInPath());
        else setError(e.message);
      });
    },filter.q?200:0);
    return ()=>{current=false; window.clearTimeout(delay);};
  },[access,filter,router,privateList,offset]);

  function update(item:CollectionItem){
    setItems(rows=>rows?.map(row=>row.id===item.id?item:row)
      .filter(row=>(!filter.saved || row.saved) && (!filter.liked || row.liked)));
  }

  return <Frame access={access}>
    <section aria-labelledby="gallery-title">
      <div className="gc-intro">
        <div><h1 id="gallery-title">공간 컬렉션</h1>
          <p>공개된 배치를 살펴보고 내 프로젝트로 복제해 보세요.</p>
        </div>
        <label className="gc-search">
          <Search size={20} aria-hidden="true"/>
          <input type="search" value={filter.q} maxLength={80} placeholder="장소, 지점, 행사 목적 검색"
            aria-label="컬렉션 검색" onChange={e=>change({q:e.target.value})}/>
        </label>
      </div>
      <div className="gc-tools">
        <div role="group" aria-label="공간 유형">
          <button aria-pressed={!filter.category} onClick={()=>change({category:""})}>전체</button>
          {Object.entries(categories).map(([value,label])=><button key={value}
            aria-pressed={filter.category===value} onClick={()=>change({category:value})}>{label}</button>)}
        </div>
        <div role="group" aria-label="공식 공간과 내 컬렉션">
          <button aria-pressed={filter.official_only} onClick={()=>change({official_only:!filter.official_only})}>
            <BadgeCheck size={16} aria-hidden="true"/>공식 공간</button>
          <button aria-pressed={filter.liked} onClick={()=>change({liked:!filter.liked,saved:false})}>
            <Heart size={16} aria-hidden="true"/>좋아요</button>
          <button aria-pressed={filter.saved} onClick={()=>change({saved:!filter.saved,liked:false})}>
            <Bookmark size={16} aria-hidden="true"/>저장한 배치</button>
        </div>
      </div>
      {filter.place_key && <button className="gc-pin" onClick={()=>change({place_key:""})}
        aria-label="장소 필터 해제"><MapPin size={16}/>{place || "같은 지점과 층"}<X size={15}/></button>}
      {accountError || error ? <Feedback message={accountError||error} action={retry} error/> :
        privateList && access ? <Feedback message="로그인하면 관심 있는 배치를 모아 볼 수 있어요."
          action={()=>router.push(signInPath())} button="로그인"/> :
        !items || !access ? <Feedback message="공개 배치를 불러오는 중…"/> :
        !items.length ? <Feedback message={filter.official_only?"조건에 맞는 공식 공간이 없습니다.":
          filter.q || filter.category || filter.place_key?"조건에 맞는 공개 배치가 없습니다.":
          filter.saved?"아직 저장한 배치가 없습니다.":filter.liked?"좋아요를 누른 배치가 없습니다.":"공개된 배치가 없습니다."}
          action={()=>change(empty)} button="전체 배치 보기"/> :
        <>
          <Cards items={items} actions={{access,update,missing:()=>{change({});retry();}}}/>
          {more && <button className="gc-btn gc-more" onClick={()=>{setMore(false);setOffset(items.length);}}>더 보기</button>}
        </>}
    </section>
  </Frame>;
}
