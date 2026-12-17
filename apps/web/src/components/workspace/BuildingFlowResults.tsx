import { useEffect, useId, useRef, useState } from "react";
import type { BuildingFlowRequest, BuildingFlowResponse } from "@/lib/api";
import BuildingFlowPlan from "./BuildingFlowPlan";
import "./building-flow.css";

const counts = new Intl.NumberFormat("ko-KR");
const time = (seconds: number | null | undefined) => {
  if (seconds == null) return "—";
  const tenths = Math.round(seconds * 10);
  const minutes = Math.floor(tenths / 600);
  return (minutes ? counts.format(minutes) + "분 " : "") + (tenths % 600) / 10 + "초";
};
const states = [
  ["pending", "출발 전"], ["walking", "층내 보행"], ["waiting", "연결부 대기"],
  ["crossing", "층간 통과 중"], ["completed", "도착"], ["unreachable", "경로 없음"],
] as const;

export type FlowRun = { report: BuildingFlowResponse; input: BuildingFlowRequest };

function RunComparison({ previous, current }: { previous: FlowRun; current: FlowRun }) {
  const id = useId();
  function setting(run: FlowRun) {
    const floorName = (key: string) => run.report.floors.find(f => f.floor_id === key)?.floor_name ?? key;
    return run.input.scenario.groups.map((g, index) => <div key={index}>
      {floorName(g.from_floor)} → {floorName(g.to_floor)} · {g.count}명 · {g.start_s ?? 0}–{g.end_s ?? 0}초
      {(g.from_pos || g.to_pos) && <small>{g.from_pos?.join(", ") ?? "기본 위치"} → {g.to_pos?.join(", ") ?? "기본 위치"} (m)</small>}
    </div>);
  }
  const before = previous.report.result, after = current.report.result;
  const difference = (value: number, unit: string) => value === 0 ? "변동 없음" : Math.abs(value) + unit + (value > 0 ? " 증가" : " 감소");
  const params = (run: FlowRun) => {
    const s = run.input.scenario;
    return `${s.walk_speed_m_s} / ${s.stairs_speed_m_s} / ${s.ramp_speed_m_s} m/s · ${s.headway_s}초`;
  };
  const scope = (run: FlowRun) => run.report.floors.map(f => `${f.floor_name} · ${f.layout_name} r${f.revision}`).join(" / ");
  return <div className="bf-table-wrap bf-comparison" role="region" tabIndex={0} aria-labelledby={id}>
    <table><caption id={id}>직전 계산과 비교</caption>
      <thead><tr><th scope="col">입력과 결과</th><th scope="col">직전 계산</th><th scope="col">현재 계산</th></tr></thead>
      <tbody>
        <tr><th scope="row">층별 배치</th><td>{scope(previous)}</td><td>{scope(current)}</td></tr>
        <tr><th scope="row">그룹 · 출발 시간대</th><td>{setting(previous)}</td><td>{setting(current)}</td></tr>
        {params(previous) !== params(current) && <tr><th scope="row">평지·계단·램프 속도 / 진입 간격</th><td>{params(previous)}</td><td>{params(current)}</td></tr>}
        <tr><th scope="row">최대 동시 대기</th><td>{before.peak_queue}명</td><td>{after.peak_queue}명 <small>{difference(after.peak_queue - before.peak_queue, "명")}</small></td></tr>
        <tr><th scope="row">마지막 도착</th><td>{time(before.finish_s)}</td><td>{time(after.finish_s)}{" "}
          {before.finish_s != null && after.finish_s != null && <small>{difference(Math.round((after.finish_s - before.finish_s) * 10) / 10, "초")}</small>}</td></tr>
        <tr><th scope="row">도착 / 전체</th><td>{before.completed} / {before.total}명</td><td>{after.completed} / {after.total}명</td></tr>
      </tbody>
    </table>
  </div>;
}

export function FlowTimeline({ result }: { result: BuildingFlowResponse["result"] }) {
  const { timeline } = result;
  const peak = timeline.reduce((best, frame, i) => frame.waiting > timeline[best].waiting ? i : best, 0);
  const [cursor, setCursor] = useState<{ timeline: typeof timeline; index: number }>();
  const index = cursor?.timeline === timeline ? cursor.index : peak;
  const setIndex = (value: number) => setCursor({ timeline, index: value });
  const frame = timeline[index];
  if (!frame) return null;
  return <section className="bf-timeline" aria-label="시간별 이동 현황">
    <div className="bf-time-heading"><h3>시간별 이동 현황</h3><output aria-label="선택한 시점">{time(frame.time_s)}</output></div>
    <div className="bf-bar" aria-hidden="true">{states.map(([key]) =>
      frame[key] > 0 && <span key={key} className={"bf-color-" + key} style={{ flexGrow: frame[key] }} />)}</div>
    <ul className="bf-state-list">{states.map(([key, name]) => <li key={key}>
      <i className={"bf-color-" + key} aria-hidden="true" />{name} <strong>{counts.format(frame[key])}명</strong></li>)}</ul>
    {timeline.length > 1 && <div className="bf-scrub">
      <label>결과 시점<input aria-label="결과 시점" aria-valuetext={time(frame.time_s)} type="range"
        min="0" max={timeline.length - 1} step="1" value={index} onChange={e => setIndex(Number(e.target.value))} /></label>
      <div><button type="button" onClick={() => setIndex(0)}>시작</button>
        {result.peak_queue > 0 && <button type="button" onClick={() => setIndex(peak)}>대기 정점</button>}
        <button type="button" onClick={() => setIndex(timeline.length - 1)}>마지막 시점</button></div>
    </div>}
  </section>;
}

export default function BuildingFlowResults({ current, previous, edit }: { current: FlowRun; previous?: FlowRun; edit: () => void }) {
  const report = current.report;
  const { result, floors, flights } = report;
  const id = useId();
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => { title.current?.focus(); }, [report]);
  const floorName = (key: string) => floors.find(f => f.floor_id === key)?.floor_name ?? key;
  function linkName(key: string) {
    const link = flights.find(f => f.link.id === key)?.link;
    return link ? `${floorName(link.from_floor)} ↔ ${floorName(link.to_floor)} · ${link.kind === "ramp" ? "램프" : "계단"} (${key})` : key;
  }
  return <section className="bf-result" aria-label="층간 동선 계산 결과">
    <div className="bf-result-title"><h2 tabIndex={-1} ref={title}>층간 이동 결과</h2><button type="button" onClick={edit}>입력 수정</button></div>
    <p role="status">{floors.map(f => `${f.floor_name} · ${f.layout_name} r${f.revision}`).join(" / ")}</p>
    <dl className="bf-metrics">
      <div><dt>도착 / 전체</dt><dd>{counts.format(result.completed)} / {counts.format(result.total)}<small>명</small></dd></div>
      <div><dt>최대 동시 대기</dt><dd>{counts.format(result.peak_queue)}<small>명</small></dd></div>
      <div><dt>마지막 도착 시각</dt><dd>{result.completed ? time(result.finish_s) : "—"}</dd></div>
    </dl>
    {result.unreachable > 0 && <p className="bf-unreachable" role="status">경로를 찾지 못한 인원 {counts.format(result.unreachable)}명 · 이동 그룹에서 사유를 확인하세요.</p>}
    {previous && <RunComparison previous={previous} current={current} />}
    <FlowTimeline result={result} />
    <BuildingFlowPlan report={report} />
    <div className="bf-table-wrap" role="region" tabIndex={0} aria-labelledby={id + "-groups"}>
      <table><caption id={id + "-groups"}>이동 그룹별 결과</caption>
        <thead><tr>{["이동 그룹", "도착 / 인원", "경로 길이", "평균 대기", "마지막 도착"].map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
        <tbody>{result.groups.map(group => <tr key={group.index}><th scope="row">
          {group.index + 1}. {floorName(group.from_floor)} → {floorName(group.to_floor)}
          <small>{group.reason ?? (group.links.length ? group.links.map(linkName).join(" → ") : undefined)}</small>
        </th><td>{group.completed} / {group.count}명</td><td>{group.completed ? group.route_m.toFixed(2) + " m" : "—"}</td>
          <td>{group.completed ? time(group.wait_mean_s) : "—"}</td><td>{group.completed ? time(group.finish_s) : "—"}</td></tr>)}</tbody>
      </table>
    </div>
    {result.links.length > 0 && <div className="bf-table-wrap" role="region" tabIndex={0} aria-labelledby={id + "-links"}>
      <table><caption id={id + "-links"}>연결부별 이용과 대기</caption>
        <thead><tr>{["연결부", "폭 / 통행 줄", "경사 길이", "총 진입", "최대 대기 인원", "최장 대기"].map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
        <tbody>{result.links.map(link => <tr key={link.id}><th scope="row">{linkName(link.id)}</th>
          <td>{link.width_m.toFixed(2)} m / {link.lanes}줄</td><td>{link.length_m.toFixed(2)} m</td><td>{link.entered}명</td>
          <td>{link.peak_queue}명</td><td>{time(link.max_wait_s)}</td></tr>)}</tbody>
      </table>
    </div>}
  </section>;
}
