"use client";

import { Plus, Route } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, type BuildingFlowRequest, type FloorChoice } from "@/lib/api";
import BuildingFlowResults, { type FlowRun } from "./BuildingFlowResults";

type FlowGroup = BuildingFlowRequest["scenario"]["groups"][number];
type GroupRow = { id: number; from: string; to: string; count?: number; end?: number };
type FloorSelection = { layoutId: string; revision: string };

function GroupFields({ row, number, floors, remove }: {
  row: GroupRow; number: number; floors: FloorChoice[]; remove?: () => void;
}) {
  const [points, setPoints] = useState(false);
  const [from, setFrom] = useState(row.from);
  const [to, setTo] = useState(row.to);
  const prefix = row.id + "-", title = "이동 그룹 " + number;
  const validFloor = (id: string) => floors.some(floor => floor.floor_id === id) ? id : "";
  return <fieldset className="bf-group">
    <legend>{title}</legend>
    <div className="bf-row">
      <label>출발층<select required name={prefix + "from"} aria-label={title + " 출발층"} value={validFloor(from)}
        onChange={e => setFrom(e.target.value)}>
        <option value="">층 선택</option>
        {floors.map(floor => <option key={floor.floor_id} value={floor.floor_id}>{floor.floor_name}</option>)}
      </select></label>
      <label>도착층<select required name={prefix + "to"} aria-label={title + " 도착층"}
        value={to === from ? "" : validFloor(to)} onChange={e => setTo(e.target.value)}>
        <option value="">층 선택</option>
        {floors.filter(floor => floor.floor_id !== from).map(floor =>
          <option key={floor.floor_id} value={floor.floor_id}>{floor.floor_name}</option>)}
      </select></label>
      <label>인원 (명)<input aria-label={title + " 인원"} name={prefix + "count"} required type="number" min="1" max="1000" defaultValue={row.count ?? 20} /></label>
      <label>출발 시작 (초)<input aria-label={title + " 출발 시작 (초)"} name={prefix + "start"} required type="number" min="0" max="86400" defaultValue="0" /></label>
      <label>출발 종료 (초)<input aria-label={title + " 출발 종료 (초)"} name={prefix + "end"} required type="number" min="0" max="86400" defaultValue={row.end ?? 0} /></label>
    </div>
    <div className="bf-group-actions">
      <label className="bf-check"><input type="checkbox" checked={points} onChange={e => setPoints(e.target.checked)} /> 출발·도착 좌표 지정</label>
      {remove && <button type="button" aria-label={title + " 삭제"} onClick={remove}>그룹 삭제</button>}
    </div>
    {points && <div className="bf-coordinates">
      {([["from", "출발"], ["to", "도착"]] as const).map(([key, word]) => <fieldset key={key}>
        <legend>{word} 위치 · 도면 좌표</legend><div>
          {["x", "y"].map(axis => <label key={axis}>{axis.toUpperCase()} (m)
            <input type="number" name={prefix + key + axis} aria-label={title + " " + word + " " + axis.toUpperCase() + " (m)"}
              step="any" required /></label>)}
        </div></fieldset>)}
    </div>}
  </fieldset>;
}

function readGroups(form: FormData, rows: GroupRow[]): FlowGroup[] {
  return rows.map((row, index) => {
    const field = (key: string) => form.get(row.id + "-" + key);
    const point = (key: string): [number, number] | null => field(key + "x") === null ? null :
      [Number(field(key + "x")), Number(field(key + "y"))];
    const start = Number(field("start")), end = Number(field("end"));
    if (end < start) throw new Error(`이동 그룹 ${index + 1}의 출발 종료를 시작과 같거나 늦게 입력하세요.`);
    return { from_floor: String(field("from")), to_floor: String(field("to")), count: Number(field("count")),
      start_s: start, end_s: end, from_pos: point("from"), to_pos: point("to") };
  });
}

function FlowForm({ base, options }: { base: FloorChoice; options: FloorChoice[] }) {
  const floorIds = [...new Set(options.map(item => item.floor_id))];
  const [selection, setSelection] = useState<Record<string, FloorSelection>>(() => Object.fromEntries(
    floorIds.slice(0, 7).map(id => {
      const first = options.find(item => item.floor_id === id)!;
      return [id, { layoutId: first.layout_id, revision: String(first.revision) }];
    })));
  const [rows, setRows] = useState<GroupRow[]>(() => {
    const arrival = new URLSearchParams(window.location.search).get("arrival");
    const fromTrial = window.location.hash === "#building-flow" && base.floor_id === "ground" && floorIds.slice(0, 7).includes("roof") &&
      (arrival === "together" || arrival === "spread");
    return [{ id: 0, from: base.floor_id, to: fromTrial ? "roof" : floorIds[0],
      count: fromTrial ? 12 : 20, end: fromTrial && arrival === "spread" ? 45 : 0 }];
  });
  const nextId = useRef(1);
  const formRef = useRef<HTMLFormElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lastSuccess = useRef<FlowRun | undefined>(undefined);
  const [runs, setRuns] = useState<{ current: FlowRun; previous?: FlowRun }>();
  const activeFloors = [base, ...options.filter(option => selection[option.floor_id]?.layoutId === option.layout_id)];

  function invalidate() { setRuns(undefined); setError(""); }
  async function run(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    invalidate();
    try {
      const groups = readGroups(form, rows);
      if (groups.reduce((total, group) => total + group.count, 0) > 2000) throw new Error("합계 인원을 2,000명 이하로 입력하세요.");
      const scenario = { groups, walk_speed_m_s: Number(form.get("walking")), stairs_speed_m_s: Number(form.get("stairs")),
        ramp_speed_m_s: Number(form.get("ramp")), headway_s: Number(form.get("headway")) };
      const pins = activeFloors.slice(1).map(floor => ({layout_id: floor.layout_id, revision: Number(selection[floor.floor_id].revision)}));
      setBusy(true);
      const input = { additional_layouts: pins, scenario };
      const current = { input, report: await api.buildingFlow(base.layout_id, base.revision, input) };
      const previous = lastSuccess.current;
      setRuns({ current, previous: previous && JSON.stringify(previous.input) !== JSON.stringify(input) ? previous : undefined });
      lastSuccess.current = current;
    } catch (e) { setError(e instanceof Error ? e.message : "층간 동선을 계산하지 못했습니다."); }
    finally { setBusy(false); }
  }
  return <>
    <form ref={formRef} onSubmit={run} onChange={invalidate}>
      <fieldset className="bf-form" disabled={busy}><legend className="bf-sr">층간 이동 시나리오</legend>
        <details className="bf-settings"><summary>층별 배치 선택 <span>포함 {activeFloors.length}개 층</span></summary>
          <div className="bf-pins"><p>{base.floor_name} · {base.layout_name} r{base.revision}</p>
            {floorIds.map(id => {
              const choices = options.filter(option => option.floor_id === id);
              const pin = selection[id];
              const current = choices.find(option => option.layout_id === pin?.layoutId);
              return <div key={id} className="bf-pin"><label>{choices[0].floor_name}
                <select value={pin?.layoutId ?? ""} aria-label={choices[0].floor_name + " 분석 배치안"} onChange={e => {
                  const selected = choices.find(item => item.layout_id === e.target.value);
                  setSelection(old => ({ ...old, [id]: { layoutId: selected?.layout_id ?? "", revision: String(selected?.revision ?? 0) } }));
                }}><option value="">분석에서 제외</option>
                  {choices.map(option => <option key={option.layout_id} value={option.layout_id}
                    disabled={!current && activeFloors.length >= 8}>{option.layout_name}</option>)}
                </select></label>
                {current && <label>버전<input aria-label={current.floor_name + " 분석 버전"} type="number" required
                  min="0" max={current.revision} value={pin.revision} onChange={e => {
                    const value = e.target.value;
                    setSelection(old => ({ ...old, [id]: { ...pin, revision: value } }));
                  }} /></label>}
              </div>;
            })}
          </div></details>
        <p className="bf-note">출발 시작과 종료가 같으면 동시에, 다르면 그 사이에 고르게 출발합니다. 좌표를 생략하면 층별 둘러보기 시작점 사이를 이동합니다.</p>
        {rows.map((row, index) => <GroupFields key={row.id} row={row} number={index + 1} floors={activeFloors}
          remove={rows.length > 1 ? () => { invalidate(); setRows(old => old.filter(item => item.id !== row.id)); } : undefined} />)}
        {rows.length < 16 && activeFloors.length >= 2 && <button className="bf-add" type="button" onClick={() => {
          invalidate();
          setRows([...rows, { id: nextId.current++, from: activeFloors[1].floor_id, to: base.floor_id }]);
        }}><Plus size={16} aria-hidden="true" />이동 그룹 추가</button>}
        <details className="bf-settings"><summary>보행 속도와 진입 간격</summary>
          <div className="bf-assumptions">{([["walking", "평지 속도 (m/s)", 1.2], ["stairs", "계단 속도 (m/s)", 0.7],
            ["ramp", "램프 속도 (m/s)", 0.9], ["headway", "한 줄 진입 간격 (초)", 1.2]] as const).map(([key,label,value]) =>
            <label key={key}>{label}<input name={key} type="number" step="any" required min={key === "headway" ? .2 : .1} max={key === "headway" ? 30 : 3} defaultValue={value} /></label>)}</div>
        </details>
        <p className="bf-note">층 안에서는 수평 경로, 계단·램프에서는 높이 차를 포함한 경사 길이를 사용합니다. 연결부 폭을 0.70m 단위로 나눠 같은 줄이 비면 반대 방향에서 진입합니다. 실제 보행·대기 시간은 현장에서 확인하세요.</p>
        <button type="submit" className="bf-run"><Route size={17} aria-hidden="true" />{busy ? "동선 계산 중…" : "동선 계산"}</button>
      </fieldset>
    </form>
    {error && <p role="alert" className="bf-error">{error}</p>}
    {busy && <p role="status">층별 배치에서 이동 경로를 찾고 있습니다.</p>}
    {runs && <BuildingFlowResults {...runs} edit={() => {
      formRef.current?.querySelector<HTMLSelectElement>('select[name$="-from"]')?.focus();
    }} />}
  </>;
}

export default function BuildingFlowPanel({ base }: { base: FloorChoice }) {
  const [opened, setOpened] = useState(false);
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (window.location.hash === "#building-flow" && details.current) {
      details.current.open = true;
      details.current.scrollIntoView({block: "start"});
    }
  }, []);
  const [attempt, setAttempt] = useState(0);
  const [options, setOptions] = useState<FloorChoice[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!opened) return;
    let active = true;
    setError("");
    api.buildingFlowOptions(base.layout_id, base.revision).then(value => { if (active) setOptions(value); })
      .catch((e: Error) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [base.layout_id, base.revision, opened, attempt]);
  return <details id="building-flow" ref={details} className="building-flow" onToggle={event => { if (event.currentTarget.open) setOpened(true); }}>
    <summary><Route size={18} aria-hidden="true" /> 층간 동선 시뮬레이션</summary>
    {error ? <p role="alert">{error} <button type="button" onClick={() => setAttempt(n => n + 1)}>다시 불러오기</button></p> :
     options ? options.length ? <FlowForm base={base} options={options} /> :
       <p>이 버전과 연결된 다른 층의 배치안이 없습니다. 도면에서 층간 연결을 지정하고 해당 층의 배치를 저장하세요.</p> :
       opened && <p role="status">연결된 층의 배치를 불러오는 중…</p>}
  </details>;
}
