"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, CheckCircle2, CircleAlert, FileVideo, Video } from "lucide-react";
import { inspectCapture, windowSeconds, type Inspection } from "@/lib/inspectCapture";
import { capturePlan, clipIssue, type ClipRange } from "@/lib/capturePlan";
import s from "./capture-guide.module.css";

const routes = [
  { name: "통로", title: "통로를 따라 천천히 걸어요", hint: "가까운 의자와 먼 벽을 한 화면에 두세요. 바닥과 벽이 만나는 선을 계속 담아 주세요.",
    path: "M180 209 L180 43", stops: [[180,209],[180,125],[180,43]], angle: [0,0,0] },
  { name: "방 안", title: "가구 주위를 반원으로 걸어요", hint: "가구와 뒤쪽 벽을 함께 담으세요. 모서리를 돌 때도 앞 장면의 특징 두 곳을 화면에 남겨 주세요.",
    path: "M58 72 C30 243 330 243 302 72", stops: [[58,72],[180,200],[302,72]], angle: [100,0,-100] },
  { name: "야외", title: "정면을 보며 옆으로 이동해요", hint: "건물 모서리나 고정된 시설물을 따라 이동하세요. 하늘과 흔들리는 나뭇잎이 화면을 채우지 않게 해 주세요.",
    path: "M54 180 Q180 216 306 180", stops: [[54,180],[180,198],[306,180]], angle: [25,0,-25] },
];

function RouteMap({ index }: { index: number }) {
  const route = routes[index];
  return <svg viewBox="0 0 360 252" role="img" aria-label={route.title + ". 1번부터 3번까지 이동하며 부채꼴 방향으로 촬영하세요."}>
    <defs>
      <pattern id="survey-grid" width="18" height="18" patternUnits="userSpaceOnUse">
        <path d="M18 0H0V18" fill="none" stroke="#d8dfd3" strokeWidth=".8"/>
      </pattern>
    </defs>
    <rect width="360" height="252" rx="16" fill="#edf1e7"/>
    <rect width="360" height="252" rx="16" fill="url(#survey-grid)"/>
    {index !== 2 && <path d="M142 232H22V20H338V232H218" fill="none" stroke="#7f9281" strokeWidth="4" strokeLinejoin="round"/>}
    {index === 2 ? <>
      <path d="M62 24H298V92H192V68H62Z" fill="#d1c6ae" stroke="#877f70" strokeWidth="2"/>
      {[34,326].map(x => <circle key={x} cx={x} cy={111} r="20" fill="#b4cba9" stroke="#809d77"/>)}
    </> : (index === 0 ? [[74,68],[286,68],[74,160],[286,160]] : [[180,92]]).map(([x,y]) =>
      <g key={x + "-" + y} transform={`translate(${x} ${y}) rotate(${index ? 90 : 0})`}>
        {[-28,28].map(dx => <g key={dx}>{[-21,21].map(dy =>
          <rect key={dy} x={dx-8} y={dy-9} width="16" height="18" rx="5" fill="#f8f5ec" stroke="#9f9988"/>)}</g>)}
        <rect x="-20" y="-34" width="40" height="68" rx="6" fill="#dac8a9" stroke="#ad9472"/>
      </g>)}
    {route.stops.map(([x,y],i)=><path key={i} d="M0 0L-40 -65Q0 -84 40 -65Z" fill="#549675" opacity=".26"
      transform={`translate(${x} ${y}) rotate(${route.angle[i]})`}/>)}
    <path d={route.path} fill="none" stroke="#29664a" strokeWidth="3" strokeDasharray="5 5"/>
    {route.stops.map(([x,y],i)=><g key={i}>
      <circle cx={x} cy={y} r="13" fill={i === 0 ? "#a34621" : "#22533b"} stroke="white" strokeWidth="2"/>
      <text x={x} y={y+4.5} textAnchor="middle" fontSize="13" fontWeight="700" fill="white">{i+1}</text>
    </g>)}
  </svg>;
}

type Props = { initial?: File; back: () => void; useVideo?: (file: File, times: number[]) => void };
type SavedClip = ClipRange & { source: File };

export default function CaptureGuide({ initial, back, useVideo }: Props) {
  const [route, setRoute] = useState(0);
  const [clip, setClip] = useState(initial);
  const [start, setStart] = useState(0);
  const [url, setUrl] = useState("");
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<Inspection>();
  const [error, setError] = useState("");
  const player = useRef<HTMLVideoElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [selected, setSelected] = useState<number>();
  const [plan, setPlan] = useState<SavedClip[]>([]);
  const [range, setRange] = useState({ start: "", end: "" });
  const [issue, setIssue] = useState("");
  const review = useRef<SavedClip | null>(null);

  function editRange({ start, end }: ClipRange) {
    setRange({ start: start.toFixed(1), end: end.toFixed(1) });
    setIssue("");
  }

  function inspectSaved(saved: SavedClip) {
    const offset = Math.floor(saved.start / windowSeconds) * windowSeconds;
    if (saved.source !== clip || offset !== start) {
      change(saved.source, offset, saved);
    } else {
      editRange(saved);
      player.current?.pause();
      if (player.current) player.current.currentTime = saved.start;
      setSelected(saved.start);
    }
    heading.current?.scrollIntoView({ block: "start" });
  }
  useEffect(() => {
    if (!clip) { setUrl(""); return; }
    const objectUrl = URL.createObjectURL(clip);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [clip]);
  useEffect(() => {
    if (!clip) return;
    const controller = new AbortController();
    inspectCapture(clip, start, controller.signal, setProgress).then(report => {
      if (controller.signal.aborted) return;
      setResult(report);
      const initialRange = review.current ?? report.segment ?? { start, end: Math.floor(report.end * 10) / 10 };
      review.current = null;
      editRange(initialRange);
      setSelected(initialRange.start);
      if (player.current) player.current.currentTime = initialRange.start;
    }).catch(e => {
      if (!controller.signal.aborted) setError(e.message);
    });
    return () => controller.abort();
  }, [clip,start]);

  function change(file?: File, offset = 0, saved?: SavedClip) {
    review.current = saved ?? null;
    setIssue("");
    setResult(undefined); setSelected(undefined); setProgress(0); setError(""); setStart(offset); setClip(file);
    heading.current?.scrollIntoView({ block: "start" });
  }
  const collection = <details className={s.collection}>
    <summary>여러 구간 연결 <span role="status">{plan.length} / 8</span></summary>
    <p>다음 구간에도 같은 문틀이나 기둥을 담으세요. 같은 영상은 시간이 겹치지 않게 나누세요. 연결 여부는 복원할 때 확인합니다.</p>
    {clip && result && <form onSubmit={e => {
      e.preventDefault();
      const saved = { source: clip, start: Number(range.start), end: Number(range.end) };
      const problem = clipIssue(plan, saved, result.duration);
      setIssue(problem);
      if (problem) return;
      setPlan([...plan, saved]);
      const end = Math.min(Math.floor(result.duration * 10) / 10, saved.end + saved.end - saved.start);
      if (end - saved.end >= 0.8 - 1e-8) editRange({ start: saved.end, end });
    }}>
      <small>{clip.name} · 구간당 2~5초 권장</small>
      <div className={s.times}>
        {(["start", "end"] as const).map(key => <div key={key}>
          <label htmlFor={"clip-" + key}>{key === "start" ? "시작" : "종료"} (초)</label>
          <input id={"clip-" + key} type="number" inputMode="decimal" required min="0" max={result.duration} step="0.1"
            value={range[key]} onChange={e => { setRange({ ...range, [key]: e.target.value }); setIssue(""); }}/>
          <button type="button" onClick={() => {
            if (!player.current) return;
            player.current.pause();
            const t = Math.min(Math.floor(result.duration * 10), Math.round(player.current.currentTime * 10)) / 10;
            setRange({ ...range, [key]: t.toFixed(1) }); setIssue("");
          }}>{key === "start" ? "현재부터" : "현재까지"}</button>
        </div>)}
      </div>
      {issue && <p role="alert">{issue}</p>}
      <div className={s.controls}>
        {result.segment && <button type="button" onClick={() => result.segment && editRange(result.segment)}>추천 시각</button>}
        <button type="submit" disabled={plan.length >= 8}>구간 담기</button>
      </div>
    </form>}
    {plan.length > 0 && <>
      <ol>{plan.map((entry, i) => <li key={i}>
        <button type="button" aria-label={`${i+1}번 구간 확인 ${entry.source.name} ${entry.start}초부터 ${entry.end}초`}
          onClick={() => inspectSaved(entry)}>
          <span>{entry.source.name}</span>
          <strong>{entry.start.toFixed(1)}~{entry.end.toFixed(1)}초</strong>
        </button>
        <button type="button" aria-label={`${i+1}번 구간 빼기`}
          onClick={() => {setPlan(plan.filter(x=>x !== entry)); setIssue("");}}>빼기</button>
      </li>)}</ol>
      <small>{plan.length === 1 ? "한 구간 더 담아 주세요. " : ""}영상 선택으로 다른 파일도 추가할 수 있어요. 나가기 전에 목록을 저장하세요.</small>
      {plan.length >= 2 && <>
        <a className={s.download} download="capture-plan.json" href={"data:application/json;charset=utf-8," +
          encodeURIComponent(JSON.stringify(capturePlan(plan), null, 2))}>복원 목록 저장 · {plan.length}개 구간</a>
        <small>목록에는 파일명과 시각만 담겨요. 원본 영상과 함께 로컬 복원 도구에서 사용하세요.</small>
      </>}
    </>}
    <a className={s.save} href="/examples/capture/reconstruction" target="_blank" rel="noopener">복원 결과 열기 ↗</a>
  </details>;
  function pick(camera: boolean) {
    const id = camera ? "guide-camera" : "guide-file";
    return <label className={camera ? s.camera : s.open} htmlFor={id}>
      {camera ? <Video size={18}/> : <FileVideo size={18}/>}
      {camera ? "영상 촬영" : "영상 선택"}
      <input id={id} type="file" accept="video/*" capture={camera ? "environment" : undefined}
        onChange={e => {
          const file = e.target.files?.[0];
          if (file && file !== clip) change(file);
          e.target.value = "";
        }}/>
    </label>;
  }

  return <section className={s.guide + " guided-capture"} aria-labelledby="guide-title">
    <button type="button" className={s.back} onClick={() => clip ? change() : back()}>
      <ArrowLeft size={17}/>{clip ? "촬영 방법" : "사진·영상으로 돌아가기"}
    </button>
    <h1 id="guide-title" ref={heading}>{clip ? "영상 점검" : "공간 촬영 가이드"}</h1>
    {!clip ? <>
      <div className={s.tabs} role="group" aria-label="촬영 장소">
        {routes.map((r,i) => <button type="button" key={r.name} aria-pressed={route === i} onClick={()=>setRoute(i)}>{r.name}</button>)}
      </div>
      <div className={s.grid}>
        <figure><RouteMap index={route}/><figcaption>숫자는 이동 순서, 녹색 부채꼴은 카메라 방향이에요.</figcaption></figure>
        <div className={s.tips}>
          <h3>{routes[route].title}</h3>
          <p>{routes[route].hint}</p>
          <ol>
            <li>사람과 장애물이 없는 길을 미리 확인하세요.</li>
            <li>후면 카메라를 1배로 맞추고 밝기와 방향을 유지하세요.</li>
            <li>한 구간을 10~20초 동안 끊지 않고 담으세요. 제자리 회전과 줌은 피하세요.</li>
          </ol>
          <div className={s.actions}>{pick(true)}{pick(false)}</div>
          <small>영상 점검은 이 기기에서 진행해요. 여러 구간을 연결하려면 다음 영상에도 앞서 찍은 문틀이나 기둥을 담으세요.</small>
          {plan.length > 0 && collection}
        </div>
      </div>
    </> : <div className={s.grid}>
      <div>
        {url && !error && <video ref={player} src={url} muted controls playsInline preload="auto" aria-label="점검할 영상"/>}
        <div className={s.actions}>{pick(true)}{pick(false)}</div>
        {(result || plan.length > 0) && collection}
      </div>
      <div className={s.report}>
        {error ? <p role="alert">{error}</p> : !result ? <>
          <label htmlFor="scan-video">이 기기에서 장면을 살펴보고 있어요 · {progress}%</label>
          <progress id="scan-video" max={100} value={progress}/>
          <button type="button" onClick={()=>change()}>점검 취소</button>
        </> : <>
          <small>{result.width} × {result.height} · {result.start}~{result.end.toFixed(1)}초 점검 · 전체 {result.duration.toFixed(1)}초</small>
          <h3 role="status">{result.segment ? "연속된 장면을 찾았어요" : "이 구간은 다시 확인해 주세요"}</h3>
          {result.frames.length > 0 && <div className={s.frames}>{result.frames.map(f =>
            <button key={f.time} type="button" aria-pressed={selected === f.time} onClick={() => {
              setSelected(f.time);
              if (player.current) { player.current.pause(); player.current.currentTime = f.time; }
            }}><img src={f.url} alt=""/>{f.time.toFixed(1)}초</button>)}</div>}
          {result.segment && <>
            <p>사진 속 사람이나 개인정보를 확인하고, 세 장면에 같은 바닥 지점 두 곳이 보이는지 살펴보세요.</p>
            {useVideo ? <button type="button" className={s.primary} onClick={()=>useVideo(clip,result.frames.map(f=>f.time))}>세 장면으로 공간 초안 만들기 <ArrowRight size={16}/></button>
              : <p><a href="/account" target="_blank" rel="noopener">새 탭에서 로그인</a>하고 편집 팀을 선택한 뒤 돌아오면 초안으로 이어갈 수 있어요.</p>}
          </>}
          <ul>{result.checks.map(c => <li key={c.id} data-ok={c.ok}>
            {c.ok ? <CheckCircle2 size={17} aria-label="양호"/> : <CircleAlert size={17} aria-label="확인 필요"/>}
            <strong>{c.label}</strong><span>{c.message}</span>
          </li>)}</ul>
          {result.duration > windowSeconds && <div className={s.actions}>
            <button type="button" disabled={start === 0} onClick={()=>change(clip,start-windowSeconds)}>이전 구간</button>
            <button type="button" disabled={result.end >= result.duration} onClick={()=>change(clip,result.end)}>다음 구간</button>
          </div>}
          <small>실제 이동 거리와 3D 복원 성공 여부는 별도 확인이 필요해요.</small>
          <a className={s.save} download="capture-check.json" href={"data:application/json;charset=utf-8," +
            encodeURIComponent(JSON.stringify({ ...result, frames: result.frames.map(f => f.time) }, null, 2))}>
            점검 기록 저장 · 영상 제외
          </a>
        </>}
      </div>
    </div>}
  </section>;
}
