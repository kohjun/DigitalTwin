import { useRef, useState } from "react";
import { ArrowLeftRight, Plus, Trash2, X } from "lucide-react";
import { catalog, categories, type Product } from "./catalog";
import type { Furniture } from "./studioLayout";
import s from "./studio.module.css";

export default function CatalogPicker({selected,thumbnails,pick,remove,many}:{
  many?:boolean;
  selected?:Furniture; thumbnails:Record<string,string>;
  pick:(product:Product,replace:boolean)=>void; remove:()=>void;
}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [replace,setReplace]=useState(false);
  const [query,search]=useState("");
  function open(swapping:boolean) {
    setReplace(swapping);
    search("");
    dialog.current!.showModal();
    dialog.current!.scrollTop=0;
  }
  const results=catalog.filter(p=>(p.label+categories[p.category]).toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    <div className={s.catalogTools}>
      <button className={s.primary} onClick={()=>open(false)}><Plus/>{selected?"가구 추가":"전체 가구 보기 · "+catalog.length}</button>
      {selected && <><button className={s.outline} disabled={many} onClick={()=>open(true)}><ArrowLeftRight/>교체</button>
      <button disabled={!selected} onClick={remove}><Trash2/>삭제</button></>}
    </div>
    <dialog ref={dialog} className={s.picker} aria-labelledby="catalog-title"
      onKeyDown={event=>event.stopPropagation()}>
      <div className={s.pickerHead}>
        <h2 id="catalog-title">{replace?"가구 교체":"가구 추가"}</h2>
        <form method="dialog"><button aria-label="닫기"><X/></button></form>
      </div>
      <p>{replace?selected?.name+"의 위치와 회전을 유지합니다.":"선택한 가구와 가까운 빈자리에 배치합니다."}</p>
      <input type="search" autoFocus placeholder="이름이나 종류 검색" aria-label="가구 검색" value={query}
        onChange={e=>search(e.target.value)}/>
      <div className={s.products}>
        {results.map(product=>{
          const current=replace && selected?.catalogId===product.id;
          return <button key={product.id} disabled={current} onClick={()=>{
            dialog.current!.close();
            pick(product,replace);
          }}>
            {thumbnails[product.id] && <img src={thumbnails[product.id]} alt=""/>}
            <strong>{product.label}</strong>
            <small>{current?"사용 중":categories[product.category]} · {product.targetSizeM.slice(0,2).join(" × ")} m</small>
          </button>;
        })}
      </div>
      {!results.length && <p role="status">검색 결과가 없어요. <button onClick={()=>search("")}>전체 보기</button></p>}
    </dialog>
  </>;
}
