"use client";

import { SITE_NAME } from "@/lib/brand";
import dynamic from "next/dynamic";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, ChevronRight, MapPin, RotateCcw } from "lucide-react";
import { api, setActiveWorkspace, type PlaceDraft, type PlacePreview, type PlaceProject, type PlaceResults, type Point } from "@/lib/api";
import { placeStartPath } from "@/lib/projectStartPaths";
import { fromInput, sketchFor, templates, type Kind, type Option } from "@/lib/placeDraft";
import PlaceSearch, { pendingQuery, savedPlace } from "./PlaceSearch";
import PlaceEvidence, { decorNames, openingSummary, structureSummary, UnseenControl, type DecorPreset } from "./PlaceEvidence";
import "./place-start.css";

const Scene = dynamic(() => import("../event/LayoutScene"), { ssr: false, loading: () => <p role="status">3D 도면을 여는 중…</p> });
type Preview = { sketch: PlaceProject; model: PlacePreview };
type Job = "search" | "analyze" | "preview" | "measure" | "save" | "";
type Lengths = { width:string; depth:string };
const fallback = {
  missing: "이 지점과 일치하는 공개 자료를 찾지 못했습니다.",
  unavailable: "공개 자료에 연결하지 못했습니다.",
  skipped: "장소를 특정할 정보가 부족하거나 외부 검색이 꺼져 있습니다.",
  busy: "다른 공간을 분석하고 있어 잠시 후 다시 시도할 수 있습니다.",
  unusable: "자료에서 배치에 쓸 수 있는 실내 정보를 읽지 못했습니다.",
};

function coordinates(point: Pick<PlaceDraft, "latitude" | "longitude">) {
  return point.latitude != null && point.longitude != null ? point.latitude.toFixed(6) + ", " + point.longitude.toFixed(6) : "";
}

function Settings({ initial, update, cancel, moved, disabled }: {
  initial: PlaceDraft; update: (next: PlaceDraft) => void; cancel: () => void; moved: boolean; disabled: boolean;
}) {
  const [kind, setKind] = useState(initial.category);
  const [w,setW] = useState(String(initial.width_m));
  const [d,setD] = useState(String(initial.depth_m));
  const reset = kind!==initial.category || Number(w)!==initial.width_m || Number(d)!==initial.depth_m;
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const name = String(values.get("name")).trim();
    const address = String(values.get("address")).trim();
    const floor_label = String(values.get("floor")).trim();
    const modified = reset || name!==initial.name || address!==initial.address || floor_label!==initial.floor_label;
    update({...initial, name, address, floor_label, category:kind, width_m:Number(w), depth_m:Number(d),
      source_label: modified ? "사용자 수정" : initial.source_label,
      ...(address!==initial.address && {latitude:null, longitude:null})});
  }
  return <form method="post" onSubmit={apply} className="pl-settings" aria-label="장소 설정">
    <fieldset disabled={disabled}>
      <legend className="place-sr">장소 및 가상 공간 치수</legend>
      <label>장소 이름<input name="name" defaultValue={initial.name} maxLength={200} pattern={".*\\S.*"} required /></label>
      <label>주소<input name="address" autoComplete="off" defaultValue={initial.address} maxLength={300} placeholder="선택 사항" /></label>
      <div className="pl-pair">
        <label>층·호실<input name="floor" defaultValue={initial.floor_label} maxLength={40} placeholder="선택 사항" /></label>
        <label>공간 유형<select value={kind} name="category" onChange={e=>{
          const k=e.target.value as Kind;
          setKind(k);
          if (Number(w)===templates[kind][1] && Number(d)===templates[kind][2]) {
            setW(String(templates[k][1])); setD(String(templates[k][2]));
          }
        }}>{Object.entries(templates).map(([key,[title]])=><option key={key} value={key}>{title}</option>)}</select></label>
      </div>
      <div className="pl-pair">
        <label>가로 (m)<input name="width" type="number" inputMode="decimal" step="any" min="4" max="80" required value={w} onChange={e=>setW(e.target.value)} /></label>
        <label>세로 (m)<input name="depth" type="number" inputMode="decimal" step="any" min="4" max="80" required value={d} onChange={e=>setD(e.target.value)} /></label>
      </div>
      <small>{moved && reset ? "유형이나 치수를 바꾸면 직접 옮긴 가구가 초기화됩니다." : "가로·세로 각각 4~80m"}</small>
      <div className="pl-quick">
        <button type="button" onClick={cancel}>취소</button>
        <button className="pl-action" type="submit">{reset ? "가구 다시 배치" : "설정 적용"}</button>
      </div>
    </fieldset>
  </form>;
}

export default function PlaceStart() {
  const router = useRouter();
  const [initialQuery,setInitialQuery] = useState("");
  const [retrySketch,setRetrySketch] = useState<{sketch:PlaceProject; analyze:boolean}>();
  const [results,setResults] = useState<PlaceResults>();
  const [choosing,setChoosing] = useState(false);
  const [preview,setPreview] = useState<Preview>();
  const [selected,setSelected] = useState<string|null>(null);
  const [job,setJob] = useState<Job>("");
  const [error,setError] = useState("");
  const [mode,setMode] = useState<"top"|"render">("render");
  const [showUnseen,setShowUnseen] = useState<boolean>();
  const [identity,setIdentity] = useState<Awaited<ReturnType<typeof api.account>>>();
  const [settingsDirty,setDirty] = useState(false);
  const [lengths,setLengths] = useState<Lengths|null>(null);
  const [measureError,setMeasureError] = useState("");
  const dirty=settingsDirty || lengths!==null;
  const [settingsVersion,setSettingsVersion] = useState(0);
  const [storageWarning,setStorageWarning] = useState(false);
  const init = useRef(false);
  const panel = useRef<HTMLDivElement>(null);
  const lock = useRef(false);
  const fields = useRef<HTMLDetailsElement>(null);
  const measurements = useRef<HTMLDetailsElement>(null);
  const options = useRef<HTMLDetailsElement>(null);
  const busy = job!=="";
  const member = identity?.workspaces.find(x=>x.id===identity.active);
  const write = identity?.mode==="local" || (member && member.role!=="viewer");
  const fail = (cause:unknown) => setError(cause instanceof Error && !(cause instanceof TypeError)
    ? cause.message : "연결을 확인하고 다시 시도하세요.");
  function storeSketch(sketch:PlaceProject) {
    try { sessionStorage.setItem(savedPlace, JSON.stringify(sketch)); setStorageWarning(false); return true; }
    catch { setStorageWarning(true); return false; }
  }
  async function render(sketch:PlaceProject, focus=false, analyze=false, measure=false) {
    if(lock.current)return false;
    lock.current=true;
    setError(""); setMeasureError(""); setRetrySketch(undefined); setJob(analyze?"analyze":measure?"measure":"preview");
    try {
      const model=analyze ? await api.reconstructPlace(sketch.place) : await api.previewPlace({
        place:sketch.place,moves:sketch.moves,reconstruction_id:sketch.reconstruction_id,
        omitted_decor:sketch.omitted_decor,
        measured_width_m:sketch.measured_width_m,measured_depth_m:sketch.measured_depth_m,
      });
      const resolved={...sketch,place:model.place,reconstruction_id:model.reconstruction_id};
      if(!analyze && !model.evidence && preview?.sketch.place===sketch.place) model.evidence=preview.model.evidence;
      setPreview({model,sketch:resolved}); storeSketch(resolved);
      if(analyze) setShowUnseen(undefined);
      setLengths(null);
      setSelected(id=>model.doc.objects?.some(o=>o.id===id) ? id : null);
      if(focus){
        setSelected(null);setDirty(false);setMode("render");
        setChoosing(false);
        if(options.current)options.current.open=false;
        if(fields.current)fields.current.open=false;
        if(measurements.current)measurements.current.open=false;
        requestAnimationFrame(()=>panel.current?.focus());
      }
      return true;
    } catch(cause){
      if(measure){
        setMeasureError(cause instanceof Error && !(cause instanceof TypeError) ? cause.message : "연결을 확인하고 다시 적용하세요.");
        return false;
      }
      fail(cause);
      if(!preview || choosing || (focus && !dirty))setRetrySketch({sketch,analyze});
      return false;
    }
    finally {setJob("");lock.current=false;}
  }
  function choose(place:PlaceDraft) {
    void render({place,moves:[],request_id:crypto.randomUUID()},true,true);
  }
  async function search(query:string) {
    if(lock.current)return;
    if(dirty){
      const pending=lengths ? measurements.current : fields.current;
      if(pending)pending.open=true;
      pending?.scrollIntoView({block:"center"});
      return;
    }
    lock.current=true;
    setInitialQuery(query);setRetrySketch(undefined);
    setError("");setJob("search");setResults(undefined);setChoosing(false);
    try {
      const data=await api.searchPlaces(query);
      setResults(data);
      setChoosing(true);
      lock.current=false;
      if(data.matches.length===1 && data.name && !data.address) choose(sketchFor(data.matches[0]));
      else if(!data.matches.length) choose(fromInput(data));
      else {setJob("");requestAnimationFrame(()=>document.getElementById("place-options")?.focus());}
    }catch(cause){lock.current=false;setJob("");fail(cause);}
  }
  useEffect(()=>{
    if(init.current)return;
    init.current=true;
    api.account().then(setIdentity).catch(()=>{ /* Preview works without a session. */ });
    try {
      const query=sessionStorage.getItem(pendingQuery);
      sessionStorage.removeItem(pendingQuery);
      if(query){void search(query);return;}
      const draft=sessionStorage.getItem(savedPlace);
      if(draft){
        const prior:PlaceProject=JSON.parse(draft);
        if (prior?.place && typeof prior.request_id==="string") void render(prior);
      }
    } catch { setStorageWarning(true); }
  },[]);
  async function save() {
    if(!preview || lock.current || dirty)return;
    lock.current=true;setJob("save");setError("");
    try {
      const account=await api.account();
      const current=account.workspaces.find(x=>x.id===account.active);
      setIdentity(account);
      if(account.mode!=="local" && (!current || current.role==="viewer")){
        if(!storeSketch(preview.sketch))return;
        router.push("/account?next="+encodeURIComponent(placeStartPath));return;
      }
      if(account.mode!=="local" && account.active!==identity?.active){
        setError("저장할 팀이 바뀌었습니다. 팀 이름을 확인하고 다시 저장하세요.");return;
      }
      setActiveWorkspace(account.active??null);
      const created=await api.createPlaceProject(preview.sketch);
      try {sessionStorage.removeItem(savedPlace);}catch { /* The project was saved. */ }
      router.replace("/layouts/"+created.layout_id+"?view=render");
    } catch(cause){fail(cause);}
    finally{setJob("");lock.current=false;}
  }
  const place=preview?.sketch.place;
  const moves=preview?.sketch.moves??[];
  const objects=preview?.model.doc.objects??[];
  const evidence=preview?.model.evidence;
  const coverage=evidence?.coverage;
  const hatch=showUnseen ?? (coverage?.method==="floor" && coverage.visible_percent>0 && coverage.visible_percent<100);
  const suggestions=evidence?.decor??[];
  const omitted=preview?.sketch.omitted_decor??[];
  const decorCount=suggestions.filter(key=>!omitted.includes(key)).length;
  const furnitureCount=objects.length-decorCount;
  const based=evidence?.status==="applied";
  const hasPlan=evidence?.sources?.some(s=>s.kind==="plan");
  const canMeasure=based && !!preview?.sketch.reconstruction_id && !!evidence.sources?.length
    && !evidence.scaled && !hasPlan && place?.category!=="outdoor"
    && !place?.source_label?.includes("공개 실사용 규격");
  const measuredWidth=preview?.sketch.measured_width_m;
  const measuredDepth=preview?.sketch.measured_depth_m;
  const calibrated=measuredWidth!=null || measuredDepth!=null;
  const roomWidth=place && +(evidence?.room_width_m ?? place.width_m).toFixed(2);
  const roomDepth=place && +(evidence?.room_depth_m ?? place.depth_m).toFixed(2);
  const applied={width:String(measuredWidth??""),depth:String(measuredDepth??"")};
  const input=lengths??applied;
  function changeLengths(next:Lengths, invalid=false) {
    setLengths(!invalid && next.width===applied.width && next.depth===applied.depth ? null : next);
    setMeasureError("");
  }
  function calibrate(reset=false) {
    if(!preview || !canMeasure || busy || settingsDirty || (!reset && !lengths))return;
    if(!reset && !input.width && !input.depth){
      setMeasureError("가로와 세로 중 한 가지 이상 입력하세요.");
      return;
    }
    const width=reset || !input.width ? null : Number(input.width);
    const depth=reset || !input.depth ? null : Number(input.depth);
    if(width===(measuredWidth??null) && depth===(measuredDepth??null)){
      changeLengths(applied);
      return;
    }
    void render({...preview.sketch, request_id:crypto.randomUUID(), moves:[],
      measured_width_m:width,measured_depth_m:depth,
    },false,false,true);
  }
  const current=objects.find(o=>o.id===selected);
  const center=current && current.footprint.shape!=="polygon" ? current.footprint.center : null;
  const seats=objects.reduce((n,o)=>n+(o.seat_count??0),0);
  function toggleDecor(key:DecorPreset) {
    if(!preview || busy || dirty)return;
    const next=omitted.includes(key) ? omitted.filter(k=>k!==key) : [...omitted,key];
    void render({...preview.sketch, omitted_decor:next, request_id:crypto.randomUUID()});
  }
  function move(id:string,center:Point) {
    if(!preview || dirty)return Promise.resolve(false);
    return render({...preview.sketch, moves:[...moves.filter(m=>m.id!==id),{id,center}], request_id:crypto.randomUUID()});
  }
  return <section className="pl-start" aria-label="장소로 3D 공간 만들기">
    <PlaceSearch key={initialQuery} initialQuery={initialQuery} search={search} busy={busy} />
    <p className="pl-note">{dirty ? "새로 검색하려면 변경 사항을 적용하거나 취소하세요." : "지점명이나 네이버·구글 지도 링크를 입력하세요. 공개 상가의 이름과 위치로 실내 자료를 찾습니다."}</p>
    {!results && !preview && !busy && <div className="pl-quick">
      {["프레퍼스 다이어트 푸드 성신여대점","투썸플레이스 청원오창호수공원점","별마당도서관 코엑스점","차프라 성심성당","리토벨 성 필립과 야고보 교회",`${SITE_NAME} 예제 홀`].map(label=><button type="button" key={label} onClick={()=>search(label)}><MapPin size={15} aria-hidden="true"/>{label}</button>)}
    </div>}
    {results && <div className="pl-matches" id="place-options" tabIndex={-1}>
      {results.matches.length>0 ? <details ref={options} open={choosing}>
        <summary>{results.latitude!=null && !results.name ? "주변 장소" : "검색 결과"} {results.matches.length}곳 · 주소와 층 확인</summary>
        {results.matches.map((item,i)=><button key={i} type="button" disabled={busy||dirty} onClick={()=>choose(sketchFor(item))}>
          <span>{item.name}<small>{[item.address,item.floor_label].filter(Boolean).join(" · ")}</small></span>
          <ChevronRight size={17} aria-hidden="true"/></button>)}
        <button type="button" className="pl-use" disabled={busy||dirty} onClick={()=>choose(fromInput(results))}>
          {results.name ? "검색어 그대로 시작" : "입력 좌표로 시작"} {results.address} {coordinates(results)}</button>
      </details> : !choosing && preview && <p role="status">{!results.name && results.latitude==null
        ? "링크에서 업체 정보를 확인할 수 없습니다. 장소 설정에서 이름과 주소를 보완하거나 상호로 다시 검색하세요."
        : based ? "입력한 이름으로 공개 자료를 찾았습니다. 출처에서 지점을 확인하세요." : "장소 목록에 없어 입력한 정보로 가상 배치를 만들었습니다."}</p>}
      {choosing && preview && <button type="button" disabled={busy} className="pl-use" onClick={()=>{
        setChoosing(false);setResults(undefined);setRetrySketch(undefined);setError("");
      }}>이전 배치로 돌아가기</button>}
    </div>}
    {job && <div className="pl-loading"><label htmlFor="place-progress">
      {job==="search"?"장소를 찾고 있습니다…":job==="analyze"?"실내 자료를 찾고 여러 장면에서 겹치는 공간과 가구를 확인하고 있습니다…":job==="measure"?"실내 치수에 맞춰 배치를 확인하고 있습니다…":job==="preview"?"가구 위치를 확인하고 있습니다…":"프로젝트를 여는 중…"}
      </label><progress id="place-progress"/></div>}
    {error && <p role="alert">{error}</p>}
    {retrySketch && <div className="pl-quick"><button type="button" disabled={busy||dirty}
      onClick={()=>render(retrySketch.sketch,true,retrySketch.analyze)}>3D 배치 다시 열기</button>
      {(retrySketch.analyze||retrySketch.sketch.reconstruction_id) && <button type="button" disabled={busy||dirty}
        onClick={()=>render({place:retrySketch.sketch.place,moves:[],request_id:crypto.randomUUID()},true)}>기본 배치로 시작</button>}</div>}
    {storageWarning && <p role="alert">이 탭에 초안을 보관할 수 없습니다. 로그인하기 전에 사이트 저장 기능을 허용하세요.</p>}
    {preview && place && !choosing && <div ref={panel} tabIndex={-1} className="pl-panel">
      <div className="pl-header">
        <div><h2>{place.name}</h2><p>{[place.address,place.floor_label,coordinates(place)].filter(Boolean).join(" · ")}</p></div>
        <div className="pl-views" role="group" aria-label="보기 방식">
          {(["render","top"] as const).map(v=><button key={v} type="button" aria-pressed={mode===v} onClick={()=>setMode(v)}>{v==="render"?"3D":"평면"}</button>)}
        </div>
      </div>
      <p className="pl-basis" role="status">{based ?
        <><strong>{hasPlan ? "도면 기반" : evidence.sources?.some(s=>s.kind==="video") ? "영상 기반" : "사진 기반"}
          {(evidence.views??0)>1 && " · "+evidence.views+"개 장면 연결"}</strong>
          {coverage && <span>{structureSummary(coverage)}</span>}
          <span>{evidence.observed ? "자료에서 찾은 집기 "+evidence.observed+"개 배치" : "가구는 공간 유형으로 배치했습니다."}
          {evidence.observed>0 && furnitureCount>evidence.observed && " · "+(furnitureCount-evidence.observed)+"개 추가 추정"}</span>
          {!!evidence.openings?.length && <span>{openingSummary(evidence)} 추정</span>}
          {suggestions.length>0 && <span>실내 장식 {suggestions.length}개 추정</span>}
          <span>{calibrated ? "입력 치수로 보정 · 가구 위치는 추정값입니다." : evidence.scaled ? "도면 축척 적용 · 현장 미검증" : "크기와 거리는 추정값입니다."}</span></>
        : <><strong>유형별 추정</strong>{evidence && evidence.status!=="applied" ? fallback[evidence.status] : "공간 유형과 입력한 치수로 생성했습니다."}</>}</p>
      <div className="pl-stage" aria-label="가구를 옮길 수 있는 가상 공간">
        <Scene floor={preview.model.floor} glbUrl={preview.model.glb_url} doc={preview.model.doc} report={preview.model.report}
          selectedId={selected} selectedZoneId={null} placing={null} drawingZone={false} view={mode} showLabels={false}
          showNarrow={mode==="top"}
          placeStructure={!!coverage}
          unseen={hatch ? coverage?.unseen : undefined}
          locked={busy||dirty} onSelect={setSelected} onMove={move} onPlace={()=>{}} onDrawZone={()=>{}} />
      </div>
      {coverage && <UnseenControl coverage={coverage} shown={hatch} onToggle={setShowUnseen}/>}
      <div className="pl-stats">
        <span>{place.category==="hall" && /교회|성당|church/i.test(place.name) ? "예배 공간" : templates[place.category][0]} · {roomWidth} × {roomDepth}m · 가구 {furnitureCount}개{decorCount>0 && ` · 장식 ${decorCount}개`} · {seats}석</span>
        {(moves.length>0 || omitted.length>0) && <button type="button" disabled={busy||dirty} onClick={()=>render({...preview.sketch,moves:[],omitted_decor:[],request_id:crypto.randomUUID()},true)}><RotateCcw size={15} aria-hidden="true"/>배치 초기화</button>}
      </div>
      {canMeasure && <details className="pl-measure" ref={measurements}>
        <summary>실측 길이로 보정
          <small aria-live="polite">{lengths ? "적용 전" : calibrated
            ? `가로 ${measuredWidth!=null?"실측":"추정"} · 세로 ${measuredDepth!=null?"실측":"추정"}`
            : "가로 또는 세로만 알아도 됩니다"}</small>
        </summary>
        <form aria-label="실측 길이로 보정" onSubmit={e=>{e.preventDefault();calibrate();}}>
          <p>실내 벽 사이의 전체 길이를 입력하세요. 한쪽만 입력하면 나머지는 원래 비율로 추정합니다.</p>
          <div className="pl-pair">
            <label>실측 가로 (m)<input type="number" inputMode="decimal" step="any" min="4" max="80" disabled={busy||settingsDirty}
              value={input.width} placeholder={measuredWidth==null ? `추정 ${roomWidth}` : "선택 사항"}
              onChange={e=>changeLengths({...input,width:e.target.value},e.target.validity.badInput)}/></label>
            <label>실측 세로 (m)<input type="number" inputMode="decimal" step="any" min="4" max="80" disabled={busy||settingsDirty}
              value={input.depth} placeholder={measuredDepth==null ? `추정 ${roomDepth}` : "선택 사항"}
              onChange={e=>changeLengths({...input,depth:e.target.value},e.target.validity.badInput)}/></label>
          </div>
          <small>각각 4~80m · 가구 크기는 유지하고 겹치는 가구는 최대 35cm 옮깁니다.</small>
          {moves.length>0 && <strong>보정하거나 원래 크기로 되돌리면 직접 옮긴 가구와 장식의 위치가 초기화됩니다.</strong>}
          {settingsDirty && <small>장소 설정을 먼저 적용하거나 취소하세요.</small>}
          {measureError && <p role="alert">{measureError} 기존 배치는 유지했습니다.</p>}
          <div className="pl-quick">
            <button type="submit" className="pl-action" disabled={busy||settingsDirty||!lengths}>
              {job==="measure" ? "보정 중…" : "보정 적용"}
            </button>
            {lengths && <button type="button" disabled={busy} onClick={()=>changeLengths(applied)}>입력 취소</button>}
            {calibrated && <button type="button" disabled={busy||settingsDirty} onClick={()=>calibrate(true)}>원래 크기로</button>}
          </div>
        </form>
      </details>}
      {suggestions.length>0 && <div className="pl-decor" role="group" aria-label="배치에 포함할 장식">
        <strong>배치에 포함할 장식</strong>
        {[...new Set(suggestions)].map(key=><label key={key}>
          <input type="checkbox" checked={!omitted.includes(key)} disabled={busy||dirty} onChange={()=>toggleDecor(key)}/>
          {decorNames[key]} {suggestions.filter(d=>d===key).length}개
        </label>)}
      </div>}
      <div className="pl-move">
        <select aria-label="옮길 가구" value={selected??""} onChange={e=>setSelected(e.target.value||null)}>
          <option value="">가구를 선택하거나 끌어서 이동</option>
          {objects.map((obj,i)=><option key={obj.id} value={obj.id}>{i+1}. {obj.label}</option>)}
        </select>
        {center && selected && <div role="group" aria-label="가구 위치 조정">
          <small>10cm</small>
          {([[-1,0,"←","왼쪽"],[0,1,"↑","위"],[0,-1,"↓","아래"],[1,0,"→","오른쪽"]] as const).map(([dx,dy,arrow,label])=>
            <button type="button" key={arrow} aria-label={label+" 10cm 이동"} disabled={busy||dirty}
              onClick={()=>move(selected,[+(center[0]+dx*.1).toFixed(3),+(center[1]+dy*.1).toFixed(3)])}>{arrow}</button>)}
        </div>}
      </div>
      <div aria-live="polite" className="pl-note">{current && center && <span>{current.label} · X {center[0]}m · Y {center[1]}m</span>}
        {preview.model.report.issues.map((i,n)=><p key={n}>{i.message}</p>)}
        {!!preview.model.report.seat_access?.blocked && <p>현재 배치에서 입구로부터 접근하기 어려운 좌석이 {preview.model.report.seat_access.blocked}개 있습니다. 의자 뒤쪽과 통로를 확인하세요.</p>}</div>
      <div className="pl-explain">
        {based ? <PlaceEvidence evidence={evidence}/> : <p>치수와 입구, 가구는 현장에서 확인하세요.</p>}
        <small>장소 정보 · {place.source_label}</small>
        {!based && !moves.length && evidence && ["busy","unavailable","unusable","missing"].includes(evidence.status) &&
          <button className="pl-retry" type="button" disabled={busy||dirty} onClick={()=>choose(place)}>자료 다시 찾기</button>}
      </div>
      <details className="pl-detail" ref={fields} onChange={()=>setDirty(true)}>
        <summary>장소 설정 · 유형 및 치수 변경</summary>
        {based && <p className="pl-note">장소나 치수를 수정하면 자료 기반 모델과 이동한 가구를 초기화하고 기본 배치로 바꿉니다.</p>}
        {lengths && <small>실측 길이를 먼저 적용하거나 취소하세요.</small>}
        <Settings key={settingsVersion+JSON.stringify(place)} initial={place} moved={moves.length>0} disabled={busy||!!lengths} cancel={()=>{
          setSettingsVersion(n=>n+1);setDirty(false);setError("");
          if(fields.current)fields.current.open=false;
        }} update={next=>{
          if(based && next.source_label===place.source_label){
            setDirty(false);if(fields.current)fields.current.open=false;return;
          }
          const reset=based||next.category!==place.category||next.width_m!==place.width_m||next.depth_m!==place.depth_m;
          void render({place:next,moves:reset?[]:moves,request_id:crypto.randomUUID()},true);
        }}/>
      </details>
      <div className="pl-save">
        <small>{lengths ? "실측 길이를 적용하거나 입력을 취소한 뒤 저장하세요." : dirty ? "변경한 장소 설정을 먼저 적용하세요." : member ? member.name+" · "+(write?"팀에 비공개로 저장":"열람 권한") : "편집기에서 가구를 추가하거나 교체할 수 있습니다."}</small>
        <button className="pl-action" type="button" disabled={busy||dirty} onClick={save}>
          {write?"저장하고 가구 편집":member?"편집할 팀 선택":"로그인하고 가구 편집"} <ArrowRight size={17} aria-hidden="true"/>
        </button>
      </div>
    </div>}
  </section>;
}
