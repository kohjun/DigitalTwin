"use client";

import { SITE_NAME } from "@/lib/brand";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, FolderOpen, Map, ScanLine } from "lucide-react";
import { decodeReconstruction, type Reconstruction } from "@/lib/reconstruction";
import { capturePaths } from "@/lib/capturePath";
import PathView from "./PathView";
import base from "../capture.module.css";
import s from "./reconstruction.module.css";
import Survey from "./Survey";

function Explorer({ model, title, joinus }: { model: Reconstruction; title: string; joinus: boolean }) {
  const { paths, presets, initial } = useMemo(() => capturePaths(model, joinus), [model, joinus]);
  const [{path,position},select] = useState(initial);
  const index = paths[path][position].index;
  const [survey,setSurvey] = useState(!model.count && !model.sequences.some(seq => seq.length));
  const station = model.stations[index];
  const links = model.links.filter(l=>l.a === station.id || l.b === station.id);
  const registered = model.stations.reduce((sum, row) => sum + row.path.length, 0);
  return <section className={s.explorer}>
    <div className={base.heading + " " + s.heading}>
      <small>{SITE_NAME}　/　연결된 촬영 구간</small>
      <h1>{title}</h1>
      <div className={s.picker} role="group" aria-label="촬영 구간 선택">
        {model.stations.map((item,i)=><button type="button" key={item.id} aria-pressed={index===i}
          onClick={()=>select(presets[i])}>{item.id}구간</button>)}
      </div>
      <p role="status">{joinus && <strong>{["벽 쪽 테이블", "통로 입구", "중앙 통로", "스크린 옆"][station.id-1]} · </strong>}
        {survey ? `${station.start}~${station.end}초 · ${station.extracted}장 중 ${station.path.length}장 연결` :
          paths[path][0].index !== paths[path].at(-1)?.index ? "1~3구간 연속 이동" :
          joinus && station.id === 4 ? "별도 촬영 구간" : `${station.start}~${station.end}초`}</p>
      <button type="button" className={s.mode} onClick={()=>setSurvey(!survey)}>
        {survey ? <ScanLine size={17}/> : <Map size={17}/>}{survey ? "선택한 구간 둘러보기" : "전체 촬영 경로 보기"}
      </button>
    </div>
    {survey ? <>
      <Survey model={model} active={index} frame={paths[path][position].frame}/>
      <div className={base.controls + " " + s.stats}>
        <h2>{model.stations.length}개 구간 · 사진 {registered}장</h2>
        <p>공통 좌표계에서 3D 특징점 {model.points.toLocaleString("ko-KR")}개를 찾았습니다. 평균 재투영 오차는 {model.error.toFixed(2)}픽셀입니다.</p>
        <ul>{links.map(l => <li key={l.a+"-"+l.b}>{l.a} ↔ {l.b}구간 · 공통 지점 {l.tracks.toLocaleString("ko-KR")}개</li>)}</ul>
        {!model.count && <p>촬영 위치를 복원한 파일입니다. 입체 보기는 가우시안 모델이 포함된 파일에서 사용할 수 있어요.</p>}
      </div>
    </> : <PathView model={model} path={paths[path]} position={position}
      move={next => { if (next !== position) select({path, position: next}); }}/>}
    {model.missing.length > 0 && <p className={s.missing}>연결 보류 · {model.missing.join(", ")}구간. 두 구간에 같은 문틀이나 가구가 이어지도록 사이를 다시 촬영해 주세요.</p>}
  </section>;
}

export default function ReconstructionViewer({ joinus }: { joinus: boolean }) {
  const [file,setFile] = useState<File>();
  const [model,setModel] = useState<Reconstruction>();
  const [error,setError] = useState("");
  useEffect(()=>{
    if (!file && !joinus) return;
    let active = true;
    async function open() {
      setModel(undefined); setError("");
      if (file && file.size > 96 * 1024 ** 2) throw new Error("96 MiB 이하의 .gmap 파일을 선택해 주세요.");
      const source = file ?? await fetch("/examples/capture/local?model=joint");
      if (source instanceof Response && (!source.ok || source.status === 204)) throw new Error("이 기기에 조인어스 복원 파일이 없습니다.");
      const buffer = await source.arrayBuffer();
      if (active) setModel(decodeReconstruction(buffer));
    }
    open().catch(e=>{if (active) setError(e.message);});
    return ()=>{active=false;};
  },[joinus,file]);
  const picker = <label className={s.file} htmlFor="open-reconstruction"><FolderOpen size={17}/>복원 파일 열기
    <input type="file" id="open-reconstruction" accept=".gmap" onChange={e=>{
      const selected=e.target.files?.[0]; if (selected) setFile(selected);
      e.target.value="";
    }}/>
  </label>;
  return <main className={base.page + " " + s.page}>
    <header>
      <Link href={joinus ? "/cases/joinus" : "/design/new?method=photo&guide=1"}><ArrowLeft size={17}/>{joinus ? "조인어스" : "촬영 가이드"}</Link>
      {picker}
    </header>
    {model ? <Explorer model={model} joinus={joinus && !file} title={file ? file.name.replace(/\.gmap$/i,"") : "조인어스 메인 홀"}/> :
      <article className={s.empty}>
        <small>{SITE_NAME}　/　실촬영 공간</small>
        <h1>여러 구간 둘러보기</h1>
        {error ? <p role="alert">{error}</p> : (file || joinus) ? <p role="status">공간을 여는 중…</p> :
          <p>촬영 목록과 원본 영상으로 로컬에서 복원한 <strong>.gmap</strong> 파일을 열어 주세요. 이 기기에서 촬영 위치와 연결된 구간을 확인할 수 있어요.</p>}
        {process.env.NODE_ENV === "development" && !joinus && <Link className={s.example} href="/examples/capture/reconstruction?scene=joinus">조인어스 복원 예제 열기 →</Link>}
      </article>}
  </main>;
}
