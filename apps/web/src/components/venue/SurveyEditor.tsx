"use client";

import { useId, useState } from "react";
import type { FloorZone, SurveyFrame, SurveyPreview, SurveyReference, TerrainSurvey } from "@/lib/api";
import { surfacePlane } from "@/components/walkthrough/collision";
import { surveyContours } from "@/lib/survey-terrain";
import { SurveyContours } from "./SurveyContours";
import { parseSurveyCsv, readSurveyFile, readSurveyReference } from "@/lib/survey-csv";

type Crs = SurveyReference["crs"];
type Source = "local" | Crs;
const coordinateSystems: Record<Crs, string> = {
  "EPSG:5179": "국내 통합좌표계 · EPSG:5179",
  "EPSG:5186": "중부원점 2010 · EPSG:5186",
  "EPSG:4326": "GPS 경위도 · WGS 84",
};

export function crsOptions() {
  return Object.entries(coordinateSystems).map(([key, label]) => <option key={key} value={key}>{label}</option>);
}


function initialCsv(zone: FloorZone) {
  const { a, b, c } = surfacePlane(zone);
  const points = zone.survey?.points ?? zone.boundary.map(([x, y]) => [x, y, Number((a * x + b * y + c).toFixed(6))]);
  return ["x,y,z", ...points.map(p => p.join(","))].join("\n");
}

export function SurveyDiagram({ survey }: { survey: TerrainSurvey }) {
  const xs = survey.points.map(p => p[0]), ys = survey.points.map(p => p[1]), zs = survey.points.map(p => p[2]);
  const x = Math.min(...xs), y = Math.max(...ys), low = Math.min(...zs), high = Math.max(...zs);
  const w = Math.max(...xs) - x, h = y - Math.min(...ys), pad = Math.max(w, h) * .05;
  return <figure className="survey-figure"><svg className="survey-diagram" viewBox={`${x - pad} ${-y - pad} ${w + 2 * pad} ${h + 2 * pad}`} role="img"
    aria-label={`측량점 ${zs.length}개, 최저 ${low} m, 최고 ${high} m의 삼각망`}>
    {survey.faces.map((face, i) => {
      const points = face.map(j => survey.points[j]);
      const mean = points.reduce((sum, p) => sum + p[2], 0) / 3;
      const tone = high === low ? .5 : (mean - low) / (high - low);
      return <polygon key={i} points={points.map(([px, py]) => px + "," + (-py)).join(" ")}
        fill={`hsl(93 20% ${88 - tone * 40}%)`} stroke="#455646" strokeWidth=".7" vectorEffect="non-scaling-stroke" />;
    })}
    <g transform="scale(1 -1)"><SurveyContours survey={survey} /></g>
  </svg><figcaption>최저 {low.toFixed(2)} m · 최고 {high.toFixed(2)} m{low !== high && ` · 등고선 ${Number(surveyContours(survey).interval.toPrecision(3))} m 간격`}</figcaption></figure>;
}

export function ReferenceFields({ source, reference, matchCorners = true }: { source: Crs; reference?: SurveyReference | null; matchCorners?: boolean }) {
  const [crs, setCrs] = useState<Crs>(reference?.crs ?? source);
  const gps = crs === "EPSG:4326";
  const anchor = reference?.crs === crs ? reference.anchor : undefined;
  return <details className="survey-tie" open={reference ? undefined : true}>
    <summary>층 도면의 기준점{reference && <small>저장된 각도 {reference.rotation_deg}°</small>}</summary>
    <fieldset className="survey-reference"><legend>현장과 도면의 기준점</legend>
    <p>현장에서 좌표를 아는 한 점과 도면에서 같은 지점의 위치를 입력하세요. 이 층의 다른 바닥면에도 같은 기준을 사용합니다.</p>
    <label>기준점 좌표계<select name="referenceCrs" value={crs} onChange={e => setCrs(e.target.value as Crs)}>{crsOptions()}</select></label>
    <div className="survey-coordinate-pair" key={crs}>
      <label>{gps ? "기준 경도 (°)" : "기준 동쪽 E (m)"}<input type="number" name="first" step="any" defaultValue={anchor?.[0]} required /></label>
      <label>{gps ? "기준 위도 (°)" : "기준 북쪽 N (m)"}<input type="number" name="second" step="any" defaultValue={anchor?.[1]} required /></label>
    </div>
    <div className="survey-coordinate-pair">
      <label>도면 X (m)<input type="number" name="localX" step="any" defaultValue={reference?.local_m[0] ?? 0} required /></label>
      <label>도면 Y (m)<input type="number" name="localY" step="any" defaultValue={reference?.local_m[1] ?? 0} required /></label>
    </div>
    <label>도면 +X의 회전각 (°)<input type="number" name="angle" min="-180" max="180" step="any" defaultValue={reference?.rotation_deg ?? 0} required /></label>
    <p>{gps ? "국내 통합좌표계" : coordinateSystems[crs]}의 격자 동쪽이 0°, 북쪽이 90°입니다.{matchCorners && " 모서리마다 2cm 이내의 측량점 하나를 도면에 맞춥니다."}</p>
    </fieldset></details>;
}

export default function SurveyEditor({ zone, elevation, disabled, preview, apply, reference, csvUrl }: {
  zone: FloorZone; elevation: number; disabled: boolean;
  preview: (points: TerrainSurvey["points"], frame?: SurveyFrame) => Promise<SurveyPreview>;
  apply: (survey: TerrainSurvey | null, reference?: SurveyReference) => void;
  reference?: SurveyReference | null;
  csvUrl: (crs: Source, height: string, includeBoundary?: boolean) => string;
}) {
  const id = useId();
  const [source, setSource] = useState<Source>("local");
  const [texts, setTexts] = useState<Partial<Record<Source, string>>>(() => ({ local: initialCsv(zone) }));
  const csv = texts[source] ?? "";
  const [datum, setDatum] = useState("floor");
  const [pending, setPending] = useState<{survey: SurveyPreview; reference?: SurveyReference} | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const reset = () => { setPending(null); setError(""); };
  const update = (value: string) => { setTexts(previous => ({ ...previous, [source]: value })); reset(); };
  const survey = pending?.survey ?? zone.survey;
  return <details className="opening-placement survey-editor" open={zone.survey ? true : undefined}>
    <summary>측량점으로 지형 만들기</summary>
    <form onChange={reset} onSubmit={async e => {
      e.preventDefault(); setError(""); setPending(null); setBusy(true);
      try {
        const data = new FormData(e.currentTarget);
        const frame = source === "local" ? undefined : {crs: source, reference: readSurveyReference(data)};
        const result = await preview(parseSurveyCsv(csv, datum === "project" ? elevation : 0, source).points, frame);
        setPending({ survey: result, reference: frame?.reference });
      }
      catch (err) { setError(err instanceof Error ? err.message : "측량점을 확인할 수 없습니다."); }
      finally { setBusy(false); }
    }}><fieldset disabled={disabled || busy}>
        <label htmlFor={id + "-source"}>측량 파일의 좌표계</label>
        <select id={id + "-source"} value={source} onChange={e => setSource(e.target.value as Source)}>
          <option value="local">도면 원점 · 미터</option>{crsOptions()}
        </select>
        {source !== "local" && <ReferenceFields key={source} source={source} reference={reference} />}
        <p>{source === "local" ? "도면 원점 기준 X, Y, Z(m)를 입력하세요." : source === "EPSG:4326" ? "경도(°), 위도(°), 높이(m) 순서로 입력하세요. 높이는 현장 표고나 층 바닥 기준으로 준비하세요." : "동쪽 E(m), 북쪽 N(m), 높이(m) 순서로 입력하세요."} 모든 모서리와 내부 측량점을 포함합니다.</p>
        <label htmlFor={id + "-file"}>측량 CSV 불러오기</label>
        <input id={id + "-file"} type="file" accept=".csv,.tsv,text/csv" onChange={async e => {
          const file = e.target.files?.[0]; e.target.value = ""; if (!file) return;
          setPending(null); setBusy(true);
          try {
            update(await readSurveyFile(file));
          } catch (err) { setError(err instanceof Error ? err.message : "파일을 읽지 못했습니다."); }
          finally { setBusy(false); }
        }} />
        <label htmlFor={id + "-coords"}>측량점 좌표 ({source === "local" ? "X, Y, Z" : source === "EPSG:4326" ? "경도, 위도, Z" : "E, N, Z"})</label>
        <textarea id={id + "-coords"} value={csv} rows={5} required spellCheck={false} placeholder={source === "EPSG:4326" ? "lon,lat,z" : source === "local" ? "x,y,z" : "e,n,z"} onChange={e => update(e.target.value)} />
        <label htmlFor={id + "-datum"}>입력 Z의 기준</label>
        <select id={id + "-datum"} value={datum} onChange={e => { setDatum(e.target.value); setPending(null); setError(""); }}>
          <option value="floor">층 바닥 기준 높이</option><option value="project">프로젝트 표고 (층 바닥 {elevation} m)</option>
        </select>
        <button className="et-btn et-btn--secondary" type="submit">측량 지형 미리보기</button>
      </fieldset></form>
    {error && <p role="alert">{error}</p>}
    {survey && <SurveyDiagram survey={survey} />}
    <p role="status">{busy ? "측량점을 확인하고 있습니다." : pending ? `측량점 ${pending.survey.points.length}개 · 삼각면 ${pending.survey.faces.length}개. 도면에 적용할 수 있습니다.` : zone.survey ? `적용된 측량점 ${zone.survey.points.length}개` : ""}
      {pending?.survey.max_corner_adjustment_m != null && ` 모서리 최대 보정 ${(pending.survey.max_corner_adjustment_m * 1000).toFixed(1)} mm.`}
      {!!pending?.survey.max_edge_adjustment_m && ` 경계선 반올림 보정 ${(pending.survey.max_edge_adjustment_m * 1000).toFixed(3)} mm.`}</p>
    <div className="survey-actions">
    {pending && <button type="button" className="et-btn et-btn--primary" disabled={disabled || busy}
      onClick={() => apply({points: pending.survey.points, faces: pending.survey.faces}, pending.reference)}>도면에 지형 적용</button>}
    {reference && zone.survey && <a href={csvUrl(source === "local" ? reference.crs : source, datum)} download>저장된 현장 좌표 CSV · {source === "local" ? reference.crs : source}</a>}
    {zone.survey && (source === "local" || reference) && <a href={csvUrl(source, datum, true)} download>경계를 포함한 부지 CSV · {source === "local" ? "도면 좌표" : source}</a>}
    {zone.survey && <button type="button" className="et-btn et-btn--secondary" disabled={disabled || busy} onClick={() => apply(null)}>평탄한 바닥으로 변경</button>}
    </div>
  </details>;
}
