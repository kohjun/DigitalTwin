"use client";

import { SITE_NAME } from "@/lib/brand";
import { useEffect, useState } from "react";
import { ArrowLeft, Cuboid, Footprints, Minus, Plus, RotateCcw } from "lucide-react";
import Link from "next/link";
import { api, type ExampleTrial } from "@/lib/api";
import TrialDrawing from "./TrialDrawing";
import CopyExample from "./CopyExample";
import { HotelRenders } from "./RenderViewer";
import "./example-tour.css";
import "./trial-plan.css";

function measurement(value: number | null, trial: ExampleTrial) {
  if (value == null) return "측정 불가";
  return trial.control.metric === "visible" ? `${value} / ${trial.report.sightlines?.length ?? 0}곳` : value.toFixed(3) + " m";
}

export default function TrialPlan({ slug, initialCm }: { slug: string; initialCm?: number }) {
  const [cm, setCm] = useState(initialCm);
  const [trial, setTrial] = useState<ExampleTrial | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const path = "/examples/" + encodeURIComponent(slug);
  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      api.exampleTrial(slug, cm).then(result => {
        if (!active) return;
        setTrial(result);
        setError("");
        const url = new URL(window.location.href);
        if (cm == null) url.searchParams.delete("cm");
        else url.searchParams.set("cm", String(cm));
        window.history.replaceState(window.history.state, "", url);
      }).catch((e: Error) => { if (active) setError(e.message); });
    }, cm == null ? 0 : 120);
    return () => { active = false; window.clearTimeout(timer); };
  }, [slug, cm, retry]);

  const ready = !!trial && !error && (cm == null || cm === trial.value_cm);
  const query = trial ? "?cm=" + trial.value_cm : "";
  const control = trial?.control;
  const visibleValue = cm ?? control?.initial_cm;
  const select = (value: number | undefined) => { setError(""); setCm(value); };

  return <main className="trial-page">
    <header className="example-studio-header">
      <Link className="example-brand" href="/" aria-label={`${SITE_NAME} 홈`}><Cuboid aria-hidden="true" />{SITE_NAME}</Link>
      <Link className="example-back" href="/examples" aria-label="공간 예제 목록"><ArrowLeft size={17} /><span>예제 목록</span></Link>
      <h1>{trial?.name ?? "실측 배치 체험"}</h1>
      {slug === "hotel-banquet" && <HotelRenders cm={trial?.value_cm ?? 0} disabled={!ready} />}
      <CopyExample slug={slug} next={path + "/plan" + query} trialCm={trial?.value_cm} disabled={!ready} />
    </header>
    <div className="trial-content">
      {error && <div role="alert">{error} <button onClick={() => {setError(""); setRetry(n => n + 1);}}>다시 시도</button>
        {" · "}<Link href={path}>기본 공간 둘러보기</Link></div>}
      {!trial && !error && <p role="status">공간 도면을 불러오고 있습니다.</p>}
      {trial && control && visibleValue != null && <div className="trial-workbench">
        <div className="trial-drawing">
          <p className="trial-drag-hint">{trial.adjustment === "width" ? "손잡이를 끌어 식탁 너비를 바꾸세요" : "손잡이를 끌어 가구를 옮기세요"}</p>
          <TrialDrawing trial={trial} value={visibleValue} ready={ready} change={select} />
        </div>
        <section className="trial-controls" aria-label="배치 설정">
          <div className="trial-control-heading"><label htmlFor="trial-distance">{control.label}</label>
            <button type="button" className="trial-reset" title="기본값 복원" aria-label="기본값 복원" onClick={() => select(control.initial_cm)} disabled={visibleValue === control.initial_cm}>
              <RotateCcw size={17} aria-hidden="true" />
            </button></div>
          <div className="trial-value">{visibleValue}<span>cm</span></div>
          <div className="trial-adjust">
            <button type="button" aria-label={control.step_cm + "cm 줄이기"} disabled={visibleValue <= control.minimum_cm}
              onClick={() => select(visibleValue - control.step_cm)}><Minus size={17} aria-hidden="true" /></button>
            <input type="range" id="trial-distance" min={control.minimum_cm} max={control.maximum_cm} step={control.step_cm}
              value={visibleValue} aria-valuetext={visibleValue + " 센티미터"} onChange={e => select(e.currentTarget.valueAsNumber)} />
            <button type="button" aria-label={control.step_cm + "cm 늘리기"} disabled={visibleValue >= control.maximum_cm}
              onClick={() => select(visibleValue + control.step_cm)}><Plus size={17} aria-hidden="true" /></button>
          </div>
          <div className="trial-reading" role="status" aria-live="polite">
            <h2>{control.metric_label}</h2>
            <strong>{ready ? measurement(trial.reading, trial) : error ? "결과 확인 필요" : "계산 중…"}</strong>
            <span>기본 배치 {measurement(trial.initial_reading, trial)}</span>
          </div>
          {ready && trial.report.issues.length > 0 && <details className="trial-issues"><summary>배치 주의 사항 {trial.report.issues.length}건</summary>
            <ul>{trial.report.issues.map((issue, i) => <li key={i}>{issue.message}</li>)}</ul></details>}
          {ready ? <Link className="trial-walk" href={path + query}><Footprints size={18} aria-hidden="true"/>이 배치로 걸어보기</Link>
            : <span className="trial-walk" aria-disabled="true"><Footprints size={18} aria-hidden="true"/>이 배치로 걸어보기</span>}
        </section>
      </div>}
    </div>
  </main>;
}
