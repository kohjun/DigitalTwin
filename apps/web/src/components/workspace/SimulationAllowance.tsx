"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import { api, type SimulationUsage } from "@/lib/api";

const count = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 2 });

export default function SimulationAllowance({ workspace, owner }: { workspace: string; owner: boolean }) {
  const id = useId();
  const [previous, setPrevious] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [data, setData] = useState<SimulationUsage | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    api.simulationUsage(previous).then(result => {
      if (!active) return;
      if (result.workspace_id !== workspace) throw new Error("워크스페이스가 변경됐습니다. 계정 화면을 다시 여세요.");
      setData(result);
    }).catch(caught => {
      if (active) { setData(null); setError(caught instanceof Error ? caught.message : "사용량을 읽지 못했습니다."); }
    });
    return () => { active = false; };
  }, [previous, workspace, refresh]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data) return;
    const raw = new FormData(event.currentTarget).get("limit");
    const limit = raw === "" ? null : Number(raw);
    setSaving(true); setError(""); setMessage("");
    try {
      await api.setSimulationBudget(workspace, data.team_limit, limit);
      setMessage(limit == null ? "팀 실행 한도를 해제했습니다." : "팀 실행 한도를 저장했습니다.");
      setRefresh(n => n + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "한도를 저장하지 못했습니다.");
    } finally { setSaving(false); }
  }

  return <aside className="account-storage" aria-labelledby={id}>
    <header><h2 id={id}>시뮬레이션 사용량</h2>
      <button type="button" className="account-link" disabled={saving} onClick={() => {
        setError(""); setMessage(""); setRefresh(n => n + 1);
      }}>새로고침</button></header>
    <label>집계 기간<select value={previous ? "previous" : "current"} disabled={saving} onChange={e => {
      setData(null); setMessage(""); setError(""); setPrevious(e.target.value === "previous");
    }}><option value="current">이번 달</option><option value="previous">지난달</option></select></label>
    {error && <p role="alert">{error}</p>}
    {!data && !error && <p role="status">실행 기록을 읽고 있습니다.</p>}
    {data && <>
      <div className="storage-total">
        <span>{data.month.replace("-", "년 ")}월 · 한국 시간</span>
        <strong>{count.format(data.completed + data.reserved)}회</strong>
        <span>완료 {count.format(data.completed)}회 · 대기 및 실행 중 {count.format(data.reserved)}회</span>
      </div>
      {!previous && (data.limit == null ? <p>월간 한도 미설정</p> : <>
        {data.limit > 0 && <meter aria-label="월간 실행 한도 사용률" min={0} max={data.limit}
          value={Math.min(data.completed + data.reserved, data.limit)} />}
        <p>월 {count.format(data.limit)}회 중 추가 실행 가능 <b>{count.format(data.remaining ?? 0)}회</b></p>
      </>)}
      {!previous && data.plan_limit != null && <p>요금제 월 {count.format(data.plan_limit)}회 · 팀 한도 {data.team_limit == null ? "미설정" : count.format(data.team_limit) + "회"}</p>}
      <dl><div><dt>실패 · 건너뜀</dt><dd>{count.format(data.failed)}회 · {count.format(data.skipped)}회</dd></div>
        <div><dt>완료 회차의 실행 시간 합계</dt><dd>{count.format(data.completed_wall_seconds)}초</dd></div></dl>
      <small>실행을 요청한 달에 집계합니다. 자동 재시도는 한 회로 세고, 실패하거나 건너뛴 회차는 한도에서 돌려드립니다.</small>
      {owner && !previous && <details><summary>월간 실행 한도 설정</summary><form onSubmit={save}>
        <label htmlFor={id + "-limit"}>팀 월간 한도 (회)</label>
        <input key={data.team_limit ?? "unset"} id={id + "-limit"} name="limit" type="number" inputMode="numeric"
          min={0} max={Math.min(data.service_limit ?? 2147483647, data.plan_limit ?? 2147483647)} step={1} defaultValue={data.team_limit ?? ""}
          placeholder="미설정" disabled={saving} aria-describedby={id + "-hint"} />
        <small id={id + "-hint"}>0은 새 실행을 중지합니다. 빈칸으로 저장하면 팀 한도를 해제합니다.
          {data.service_limit != null && ` 서비스 한도는 월 ${count.format(data.service_limit)}회입니다.`}</small>
        <button className="account-primary" disabled={saving}>실행 한도 저장</button>
      </form></details>}
    </>}
    <p role="status">{message}</p>
  </aside>;
}
