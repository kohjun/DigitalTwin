"use client";

import { useEffect, useState } from "react";
import type { components } from "@edt/api-types";
import { api } from "@/lib/api";
import BuildingFlowPlan from "../workspace/BuildingFlowPlan";
import { FlowTimeline } from "../workspace/BuildingFlowResults";
import CopyExample from "./CopyExample";
import "../workspace/building-flow.css";
import "./example-tour.css";

type Pattern = "together" | "spread";
const base = "/examples/roof-house/flow";
const seconds = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 1 });

export default function ArrivalTrial({ initial }: { initial: Pattern }) {
  const [mode, setMode] = useState(initial);
  const [data, setData] = useState<components["schemas"]["ArrivalComparison"] | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    api.roofArrivalTrial().then(result => { if (active) setData(result); })
      .catch((cause: Error) => { if (active) setError(cause.message); });
    return () => { active = false; };
  }, [attempt]);
  if (!data) return error ? <p role="alert">{error} <button onClick={() => { setError(""); setAttempt(n => n+1); }}>다시 불러오기</button></p> :
    <p role="status">옥상 정원 동선을 불러오는 중…</p>;
  const result = mode === "spread" ? data.staggered : data.simultaneous;
  const params = data.staggered_input;
  const releaseSeconds = params.groups[0].end_s;
  function choose(pattern: Pattern) {
    setMode(pattern);
    history.replaceState(history.state, "", base + "?arrival=" + pattern);
  }
  return <section className="arrival-workbench" aria-label="옥상 정원 동선 비교">
    <div className="arrival-patterns" role="group" aria-label="출발 방식">
      <button type="button" aria-pressed={mode === "together"} onClick={() => choose("together")}>동시 출발</button>
      <button type="button" aria-pressed={mode === "spread"} onClick={() => choose("spread")}>{releaseSeconds}초 분산 출발</button>
    </div>
    <dl className="arrival-numbers" aria-live="polite">
      <div><dt>최대 동시 대기</dt><dd>{result.peak_queue}<small>명</small></dd></div>
      <div><dt>마지막 도착</dt><dd>{result.finish_s == null ? "—" : seconds.format(result.finish_s)}<small>초</small></dd></div>
      <div><dt>옥상 도착</dt><dd>{result.completed}<small>/ {result.total}명</small></dd></div>
    </dl>
    <p className="arrival-assumptions">폭 {data.flight.link.width_m.toFixed(2)} m · 계단 {data.flight.treads}단 · 평지 {params.walk_speed_m_s} m/s ·
      계단 {params.stairs_speed_m_s} m/s · 진입 간격 {params.headway_s}초. 이 조건에서 계산한 예측값입니다.</p>
    <div className="arrival-details">
      <div className="arrival-timeline"><FlowTimeline key={mode} result={result} /></div>
      <BuildingFlowPlan report={{ floors: data.floors, plans: data.plans, result }} />
      <div className="arrival-continue">
        {data.staggered.finish_s != null && data.simultaneous.finish_s != null && <p>
          <strong>{releaseSeconds}초로 나누어 출발하면</strong>
          최대 대기는 {data.simultaneous.peak_queue-data.staggered.peak_queue}명 줄고,
          마지막 도착은 {seconds.format(data.staggered.finish_s-data.simultaneous.finish_s)}초 늦어집니다.
        </p>}
        <CopyExample slug="roof-house" floorId="ground" arrival={mode} next={base + "?arrival=" + mode} />
      </div>
    </div>
  </section>;
}
