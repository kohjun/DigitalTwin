"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { X } from "lucide-react";
import { api, type SiteSurveyPreview, type SurveyReference } from "@/lib/api";
import { parseSurveyCsv, readSurveyFile, readSurveyReference, surveyHeader, type SurveySource } from "@/lib/survey-csv";
import { crsOptions, ReferenceFields, SurveyDiagram } from "./SurveyEditor";
import "./spatial-drawing.css";

type Prepared = { site: SiteSurveyPreview; reference?: SurveyReference };
const exampleFile = "/design/courtyard-survey.csv";

export default function SiteSurveyImport({versionId, floorId, elevation, reference, emptyPlan, close, apply}: {
  versionId: string; floorId: string; elevation: number; reference?: SurveyReference | null; emptyPlan: boolean;
  close: () => void;
  apply: (result: Prepared, name: string, provenance: "measured" | "drawing") => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [source, setSource] = useState<SurveySource>(reference?.crs ?? "local");
  const [name, setName] = useState("야외 부지");
  const [csv, setCsv] = useState("");
  const [datum, setDatum] = useState("floor");
  const [customTie, setCustomTie] = useState(!emptyPlan);
  const [provenance, setProvenance] = useState<"measured" | "drawing">("measured");
  const [pending, setPending] = useState<Prepared | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); }, []);
  const reset = () => { setPending(null); setError(""); };

  async function load(file?: File) {
    reset(); setBusy(true);
    try {
      if (file) {
        setCsv(await readSurveyFile(file));
        setName(file.name.replace(/\.[^.]+$/, "").slice(0, 100) || "야외 부지"); setProvenance("measured");
      } else {
        const response = await fetch(exampleFile);
        if (!response.ok) throw Error("예제 CSV를 열지 못했습니다.");
        setCsv(await response.text()); setName("뜰과 전망 마당"); setSource("EPSG:5179");
        setDatum("floor"); setProvenance("drawing");
      }
    } catch (err) { setError(err instanceof Error ? err.message : "측량 파일을 읽지 못했습니다."); }
    finally { setBusy(false); }
  }

  async function preview(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); reset(); setBusy(true);
    try {
      const data = new FormData(e.currentTarget);
      const draft = parseSurveyCsv(csv, datum === "project" ? elevation : 0, source, true);
      const [x, y] = draft.points[draft.boundary_indices[0]];
      let ref: SurveyReference | undefined;
      if (source !== "local") {
        ref = reference ?? (customTie ? readSurveyReference(data) : {
          crs: source, anchor: [x, y], local_m: [0, 0], rotation_deg: 0,
        });
      }
      const frame = ref && source !== "local" ? {reference: ref, crs: source} : undefined;
      const site = await api.previewSite(versionId, floorId, {...draft, frame});
      setPending({site, reference: ref});
    } catch (err) { setError(err instanceof Error ? err.message : "부지 경계를 확인하지 못했습니다."); }
    finally { setBusy(false); }
  }

  return <dialog className="site-import" ref={dialog} aria-labelledby={id} onClose={close}>
    <header><h2 id={id}>측량 CSV로 부지 만들기</h2>
      <button type="button" className="et-btn et-btn--icon" aria-label="닫기" onClick={close}><X size={19}/></button></header>
    <form onSubmit={preview} onChange={reset}>
      <div className="site-import-body">
        <fieldset disabled={busy} className="site-inputs">
          <label>부지 이름<input value={name} onChange={e=>setName(e.target.value)} maxLength={100} required /></label>
          <label>파일 좌표계<select value={source} onChange={e=>setSource(e.target.value as SurveySource)}>
            <option value="local">도면 원점 · 미터</option>{crsOptions()}
          </select></label>
          {source !== "local" && (reference
            ? <p>이 층에 저장된 {reference.crs} 기준점과 회전각 {reference.rotation_deg}°를 사용합니다.</p>
            : <><label>도면에 맞추는 방법<select value={customTie ? "manual" : "first"} onChange={e=>setCustomTie(e.target.value === "manual")}>
              {emptyPlan && <option value="first">첫 경계점을 도면 (0, 0)에 놓기 · 회전 0°</option>}
              <option value="manual">알고 있는 기준점과 회전각 입력</option>
            </select></label>{customTie && <ReferenceFields key={source} source={source} matchCorners={false}/>}</>)}
          <div className="drawing-pair"><label>입력 높이<select value={datum} onChange={e=>setDatum(e.target.value)}>
            <option value="floor">층 바닥 기준</option><option value="project">프로젝트 표고 (층 {elevation} m)</option>
          </select></label><label>치수 출처<select value={provenance} onChange={e=>setProvenance(e.target.value as typeof provenance)}>
            <option value="measured">현장 실측</option><option value="drawing">설계 도면</option>
          </select></label></div>
          <label>부지 측량 파일<input type="file" accept=".csv,.tsv,text/csv" onChange={e=>{
            const file=e.target.files?.[0]; e.target.value=""; if (file) void load(file);
          }}/></label>
          <label>측량 좌표<textarea rows={6} value={csv} placeholder={surveyHeader(source, true)} required spellCheck={false}
            onChange={e=>setCsv(e.target.value)} /></label>
        </fieldset>
        <section className="site-inspection" aria-label="부지 미리보기">
          {pending ? <><h3>{name}</h3><SurveyDiagram survey={pending.site.survey}/>
            <dl><div><dt>부지 면적</dt><dd>{pending.site.area_m2.toLocaleString("ko-KR",{maximumFractionDigits:2})} ㎡</dd></div>
              <div><dt>경계점</dt><dd>{pending.site.boundary.length}개</dd></div>
              <div><dt>전체 측량점</dt><dd>{pending.site.survey.points.length}개</dd></div></dl>
          </> : <><h3>파일 준비</h3><p>첫 열에 점의 용도를 적으세요. 경계점은 부지 둘레를 따라 순서대로 입력합니다.</p>
            <dl><div><dt>boundary</dt><dd>경계점</dd></div><div><dt>interior</dt><dd>내부 지형점</dd></div></dl>
            <p>열 순서 <code>{surveyHeader(source,true)}</code></p>
            {source === "EPSG:4326" && <p>경도와 위도는 도(°), 높이는 층 바닥 또는 프로젝트 표고와 같은 기준의 미터 값입니다.</p>}
            {source !== "local" && source !== "EPSG:4326" && <p>E는 동쪽, N은 북쪽 좌표입니다. 좌표와 높이의 단위는 미터입니다.</p>}
            <button type="button" className="et-btn et-btn--secondary" disabled={busy} onClick={()=>void load()}>예제 좌표 불러오기</button>
            <a href={exampleFile} download>연습용 CSV 다운로드</a></>}
        </section>
      </div>
      <footer><div>{error && <p role="alert">{error}</p>}<p role="status">{busy ? "측량점을 확인하고 있습니다." : pending ? "경계를 확인했습니다. 부지와 지형을 함께 추가할 수 있습니다." : ""}</p></div>
        {!pending ? <button type="submit" className="et-btn et-btn--primary" disabled={busy || !csv.trim() || !name.trim()}>부지 미리보기</button> :
          <button type="button" className="et-btn et-btn--primary" onClick={()=>apply(pending,name.trim(),provenance)}>도면에 부지 추가</button>}</footer>
    </form>
  </dialog>;
}
