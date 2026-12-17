"use client";

import { useEffect, useRef, useState } from "react";
import { compareReception, receptionFields, trials, type ReceptionChange, type ReceptionPlan } from "@/lib/receptionComparison";
import "./reception-comparison.css";

const keys = Object.keys(receptionFields) as (keyof ReceptionPlan)[];
const seconds = (value: number) => value < 60 ? `${+value.toFixed(1)}초` : `${+(value/60).toFixed(1)}분`;

function Results({ result, patience }: { result: ReturnType<typeof compareReception>; patience: number }) {
  const summary = useRef<HTMLDivElement>(null);
  useEffect(() => {
    summary.current?.scrollIntoView({ block: "start" });
  }, [result]);
  const { current: a, changed: b, staffDelta } = result;
  const diff = b.wait - a.wait;
  const rows = [
    ["평균 대기", seconds(a.wait), seconds(b.wait)],
    ["대기 범위", `${seconds(a.low)} ~ ${seconds(a.high)}`, `${seconds(b.low)} ~ ${seconds(b.high)}`],
    ["목표 달성", `${a.met}/${trials}회`, `${b.met}/${trials}회`],
    ["최대 대기 인원", `${a.peak}명`, `${b.peak}명`],
    ["평균 포기", ...[a,b].map(r => patience ? `${r.abandoned.toFixed(2)}명` : "미반영")],
  ];
  return <div className="rc-result" ref={summary}>
    <p role="status">{result.conditions}<br/><strong>평균 대기 {Math.abs(diff) < .1 ? "차이 미미" : seconds(Math.abs(diff)) + (diff < 0 ? " 감소" : " 증가")}</strong>
      <br/>{staffDelta ? `접수 직원 ${Math.abs(staffDelta)}명 ${staffDelta > 0 ? "추가" : "감소"}` : "직원 수 동일"} · 창구당 1명 가정</p>
    {b.abandoned > a.abandoned && <p className="rc-warning">변경안에서 접수 포기가 늘었습니다. 대기시간은 접수한 손님만 집계합니다.</p>}
    <table>
      <caption>가정에 따른 {trials}회 비교</caption>
      <thead><tr><th scope="col">항목</th><th scope="col">현재</th><th scope="col">변경안</th></tr></thead>
      <tbody>{rows.map(([label, first, second]) => <tr key={label}><th scope="row">{label}</th><td>{first}</td><td>{second}</td></tr>)}</tbody>
    </table>
    <p>접수한 손님의 회차별 평균 대기를 중앙값과 10~90백분위 범위로 표시합니다. 최대 인원은 모든 회차에서 가장 길었던 줄입니다.</p>
    {a.high >= b.low && b.high >= a.low && <p>두 범위가 겹칩니다. 실제 입장 시각과 1인 접수 시간을 재보고 비교해 보세요.</p>}
  </div>;
}

export default function ReceptionComparison({ guests }: { guests?: number | null }) {
  const [change, setChange] = useState<ReceptionChange>("desks");
  const [sources, setSources] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [run, setRun] = useState<{ result: ReturnType<typeof compareReception>; patience: number } | null>(null);
  const preset = guests != null && Number.isInteger(guests) && guests >= 1 && guests <= receptionFields.guests[2];
  function field(key: keyof ReceptionPlan, alternative = false) {
    const [label, min, max, initial] = receptionFields[key];
    const name = alternative ? "next" : key;
    const title = alternative ? "변경할 " + label : label;
    const eventValue = preset && key === "guests";
    const value = alternative ? (key === "desks" ? 2 : 30) : eventValue ? guests : initial;
    return <div className="rc-field" key={key}>
      <label>{title}<input name={name} type="number" inputMode="numeric" required min={min} max={max} step={1}
        defaultValue={value} onChange={() => {
          if (!sources[name]) setSources({ ...sources, [name]: "직접 추정" });
        }}/></label>
      {sources[name] ? <select aria-label={title + " 출처"} value={sources[name]}
        onChange={e => setSources({ ...sources, [name]: e.target.value })}>
        <option>직접 추정</option><option>현장 측정</option>
      </select> : <span>{eventValue ? "행사 설정" : "기본값"}</span>}
    </div>;
  }
  return <form className="rc-form" onInput={() => { setRun(null); setError(""); }} onSubmit={e => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const plan = Object.fromEntries(keys.map(key => [key, Number(data.get(key))])) as ReceptionPlan;
    try {
      setRun({ result: compareReception(plan, change, Number(data.get("next"))), patience: plan.patience });
    } catch (err) {
      if (!(err instanceof RangeError)) throw err;
      setError(err.message);
    }
  }}>
    <p>가정에 따른 비교입니다. 한 조건만 바꿀 수 있으며 행사 설정에는 반영되지 않습니다.</p>
    {guests != null && !preset && <p className="rc-warning">행사 인원이 지원 범위(1~2,000명)를 벗어나 예시 인원으로 시작합니다.</p>}
    <fieldset>
      <legend>현재 운영 조건</legend>
      <div className="rc-fields">{keys.map(key => field(key))}</div>
      <p>포기까지 0초로 두면 모두 접수할 때까지 기다립니다.</p>
    </fieldset>
    <fieldset>
      <legend>변경안</legend>
      <div className="rc-choices">
        {(["desks", "minutes"] as const).map(key => <label key={key}>
          <input type="radio" name="condition" value={key} checked={change === key} onChange={() => {
            setChange(key);
            setSources({ ...sources, next: "" });
          }}/>{key === "desks" ? "창구 수" : "입장 구간"}
        </label>)}
      </div>
      {field(change, true)}
    </fieldset>
    <button type="submit">접수 대기 비교하기</button>
    {error && <p role="alert" className="rc-warning">{error}</p>}
    {run && <Results {...run}/>}
    <details><summary>계산 가정과 한계</summary>
      <p>한 줄에서 먼저 온 순서로 접수합니다. 입장 구간에 고르게 무작위로 도착하고 접수 시간은 지수분포를 따릅니다. 같은 손님의 도착 비율과 처리시간을 두 안에 적용합니다.</p>
      <p>현장 검증 전의 가정입니다. 반복 범위는 예측 오차를 뜻하지 않습니다. 도보 이동이나 대기 공간 부족은 계산하지 않습니다.</p>
    </details>
  </form>;
}
