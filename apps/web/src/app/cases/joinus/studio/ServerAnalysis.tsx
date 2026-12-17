import {useEffect, useRef, useState} from "react";
import {api, type BatchOut, type JoinusState} from "@/lib/api";
import type {Conditions} from "./session";
import s from "./studio.module.css";

type Metric={mean:number};
type Facility={label:string; wait_mean_s?:Metric;wait_p90_s?:Metric;queue_peak?:Metric;served?:Metric;reneged?:Metric;balks?:Metric};
type Results={global?:{peak_density_pm2?:Metric;entry_complete_95_s?:Metric};objects:Record<string,Facility>;needs_more_runs?:boolean;run_count_effective:number};
const value=(m?:Metric,suffix="명")=>m && Number.isFinite(m.mean)?Number(m.mean.toFixed(1))+suffix:"—";
function duration(metric?:Metric){
  if(!metric || !Number.isFinite(metric.mean))return "—";
  const seconds=Math.round(metric.mean);
  return seconds<60?seconds+"초":Math.floor(seconds/60)+"분 "+seconds%60+"초";
}
export type Connection={
  project?:JoinusState; dirty:boolean; busy:boolean; error:string;
  save:(run:boolean)=>void; replay:(id:string)=>void;
};
export default function ServerAnalysis({connection,event,update,disabled,invalid}:{connection:Connection;event:Conditions;
  update:(next:Conditions)=>void;disabled:boolean;invalid:boolean}){
  const {project,dirty,busy,error,save,replay}=connection;
  const id=project?.batch_id;
  const audio=useRef<HTMLAudioElement>(null);
  const [notify,setNotify]=useState(false);
  const [soundError,setSoundError]=useState("");
  const pending=useRef<string|undefined>(undefined);
  function playCue(){
    const player=audio.current;
    if(!player)return;
    player.currentTime=0;
    player.volume=.5;
    void player.play().catch(()=>setSoundError("브라우저에서 소리 재생을 허용하세요."));
  }
  const soundOn=useRef(false);
  const [batch,setBatch]=useState<BatchOut>();
  const [failed,fail]=useState("");
  const [attempt,retry]=useState(0);
  useEffect(()=>{
    let live=true,timer=0;
    fail("");setBatch(undefined);
    if(!id || dirty){pending.current=undefined;return;}
    async function poll(key:string){
      try{
        const next=await api.getBatch(key);
        if(!live)return;
        setBatch(next);
        if(["running","queued"].includes(next.status)){
          pending.current=key;
          timer=window.setTimeout(()=>poll(key),3000);
        }else{
          if(pending.current===key && soundOn.current && next.status==="succeeded")playCue();
          pending.current=undefined;
        }
      }catch(e){if(live)fail(e instanceof Error?e.message:"연결을 확인하세요.");}
    }
    void poll(id);
    return ()=>{live=false;clearTimeout(timer);};
  },[id,dirty,attempt]);
  const fresh=!dirty && batch?.id===id ? batch:undefined;
  const working=!!id && !dirty && !failed && (!fresh || ["running","queued"].includes(fresh.status));
  const running=fresh?.runs.filter(r=>r.status==="running").map(r=>Math.round(r.progress*100)+"%");
  const result=fresh?.aggregate as Results|null;
  const stations=["reception_1","food_bar"].flatMap(key=>{
    const row=result?.objects?.[key];
    return row?[row]:[];
  });
  const metrics=[
    ["평균 대기","wait_mean_s","초"],["대기 90백분위","wait_p90_s","초"],
    ["최대 대기 인원","queue_peak","명"],["처리","served","건"],
    ["대기 중 이탈","reneged","건"],["줄 서기 전 보류","balks","건"],
  ] as const;
  const arrivalMinutes=Math.ceil(event.guests*event.interval/60);
  const admission=result?.global?.entry_complete_95_s;
  const exits=fresh?.runs.map(run=>(run.metrics as {exited?:number}|null)?.exited).filter(Number.isFinite);
  const unreliable=fresh?.runs.filter(r=>r.status==="degraded" || r.status==="failed").length??0;
  return <section className={s.analysis} aria-label="서버 군중 분석">
    <div>{([["desks","접수 창구"],["bar","바 직원"]] as const).map(([key,title])=>
      <label key={key}>{title}<select aria-label={title} disabled={busy} value={event[key]??2}
        onChange={e=>update({...event,[key]:Number(e.target.value)})}>
        {[1,2,3].map(n=><option key={n} value={n}>{n}{key==="bar"?"명":"곳"}</option>)}
      </select></label>)}</div>
    {!invalid && <small>18시부터 {arrivalMinutes}분간 분산 도착 · 바 방문 확률 85%</small>}
    <audio ref={audio} preload="none" src="/analysis-complete.mp3"/>
    <div className={s.sound}>
      <label><input type="checkbox" checked={notify} onChange={e=>{
        const on=e.target.checked;
        soundOn.current=on;setNotify(on);setSoundError("");
        if(on)playCue();else audio.current?.pause();
      }}/>분석 완료음</label>
      <small>{notify?"이 화면에서만 재생":"켜면 미리 듣기"}</small>
    </div>
    {soundError && <p role="alert">{soundError}</p>}
    {(!fresh || fresh.status==="failed" || dirty) && !working && !failed &&
      <button className={s.primary} disabled={disabled||busy} onClick={()=>save(true)}>{busy?"저장 중…":"저장하고 3회 분석"}</button>}
    <span role="status">{working?"서버 계산 중 · "+(fresh?.completed_runs??0)+"/3회 완료"+(running?.length?" · 진행률 "+running.join(", "):""):!invalid && dirty && id?"배치 또는 운영 조건이 변경됐습니다. 새로 분석하세요.":""}</span>
    {(error || failed) && <p role="alert">{error||failed}</p>}
    {failed && <button onClick={()=>retry(n=>n+1)}>다시 연결</button>}
    {fresh?.status==="failed" && <p role="alert">{fresh.runs.find(r=>r.error)?.error??"분석에 실패했습니다."}</p>}
    {result && !working && fresh && fresh.status!=="failed" && <>
      <header className={s.outcome}>
        <div><span>95% 입장까지</span><strong>{duration(admission)}</strong></div>
        <div><span>최고 밀도</span><strong>{value(result.global?.peak_density_pm2,"명/㎡")}</strong></div>
      </header>
      {!!unreliable && <p role="alert">{unreliable}회 신뢰도 주의 · 퇴장 완료율과 정체를 확인하세요.</p>}
      {admission && admission.mean>arrivalMinutes*60 && <p className={s.delay}>마지막 도착 예정 시각보다 {duration({mean:admission.mean-arrivalMinutes*60})} 뒤에 95%가 입장합니다.</p>}
      <div className={s.resultLinks}>
        {fresh.representative_run_id && <button className={s.primary} onClick={()=>replay(fresh.representative_run_id!)}>군중 3D 재생</button>}
        <a className={s.outline} href={"/simulation-batches/"+fresh.id} target="_blank" rel="noopener">상세 분석 보고서 ↗</a>
      </div>
      {stations.length>0 && <table className={s.queue}>
        <caption>시설별 대기 · {result.run_count_effective}회 평균</caption>
        <thead><tr><th scope="col">지표</th>{stations.map(r=><th key={r.label} scope="col">{r.label}</th>)}</tr></thead>
        <tbody>{metrics.map(([label,key,unit])=><tr key={key}><th scope="row">{label}</th>{stations.map(r=>
          <td key={r.label}>{value(r[key],unit)}</td>)}</tr>)}</tbody>
      </table>}
      {!!exits?.length && <small>회차별 퇴장 {exits.join(" · ")}명 / 각 {event.guests}명</small>}
      <small>접수 줄이 차면 입구 밖에서 기다립니다. 표의 대기시간은 입장 전 대기와 이동을 제외합니다.</small>
      {result.needs_more_runs && <p className={s.delay}>회차별 편차가 큽니다. 보고서에서 범위를 확인하세요.</p>}
    </>}
    <details><summary>계산 기준과 한계</summary>
      <p>퇴장 예정 시간은 18시 40~50분이며 방문을 마치면 일찍 나갈 수 있습니다.</p><p>도면 기반 추정치입니다. 접수 15~45초, 바 25~80초, 교대 3초를 가정합니다. 도면에 표시된 시설과 대기선은 운영용으로 추가합니다. 현장 실측이나 안전 인증에 사용할 수 없습니다.</p>
      {project?.notes.map(note=><p key={note}>{note}</p>)}
    </details>
  </section>;
}
