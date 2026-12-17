"use client";

import { useEffect, useId, useState } from "react";
import { api, type WorkspaceUsage } from "@/lib/api";
import { storageSize as bytes } from "@/lib/billing";

const mib = 1024 ** 2;
const format = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 2 });

export default function StorageUsage({ workspace, owner }: { workspace: string; owner: boolean }) {
  const id = useId();
  const [data, setData] = useState<WorkspaceUsage | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useEffect(() => {
    let active = true;
    api.storageUsage().then(result => {
      if (!active) return;
      if (result.workspace_id !== workspace) { setError("워크스페이스가 변경됐습니다. 계정 화면을 다시 여세요."); setData(null); return; }
      setData(result); setError("");
    }).catch(e => { if (active) setError(e instanceof Error ? e.message : "사용량을 읽지 못했습니다."); });
    return () => { active = false; };
  }, [refresh, workspace]);
  const limit = data?.limit_bytes;
  const planLimit = data?.plan_limit_bytes;
  const remaining = data && limit != null ? limit - data.source_bytes : null;
  const kinds = data?.by_kind ?? {};
  const groups: [string, number][] = [
    ["원본 도면", kinds.floor_plan ?? 0],
    ["3D 모델", (kinds.model_glb ?? 0) + (kinds.prop_glb ?? 0)],
    ["현장 사진·영상", Object.entries(kinds).reduce((sum,[key,value]) => sum + (key === "photo_ref" || key.startsWith("video_") ? value : 0), 0)],
  ];
  return <aside className="account-storage" aria-labelledby={id}>
    <header><h2 id={id}>팀 저장 공간</h2><button type="button" className="account-link" onClick={() => setRefresh(n => n + 1)}>사용량 새로고침</button></header>
    {error && <p role="alert">{error}</p>}
    {!data && !error && <p role="status">사용량을 확인하고 있습니다.</p>}
    {data && <>
      <div className="storage-total"><span>업로드 원본 {data.source_files}개</span>
        <strong>{bytes(data.source_bytes)}</strong>
        <span>{limit == null ? "업로드 예산 미설정" : `업로드 한도 ${bytes(limit)}`}</span></div>
      {limit != null && limit > 0 && <meter aria-label="원본 업로드 한도 사용률" min={0} max={limit}
        value={Math.min(data.source_bytes, limit)}>{format.format(data.source_bytes * 100 / limit)}%</meter>}
      {data.missing_sizes > 0 ? <p role="alert">원본 {data.missing_sizes}개의 크기를 확인할 수 없습니다. 저장소 복구가 필요합니다.</p> :
        remaining != null && <p className="storage-remaining">{remaining < 0 ? `현재 한도보다 ${bytes(-remaining)} 많이 사용 중` : `추가 업로드 가능 ${bytes(remaining)}`}</p>}
      <dl>{groups.map(([label,value]) => <div key={label}><dt>{label}</dt><dd>{bytes(value)}</dd></div>)}</dl>
      {planLimit != null && <p>요금제 원본 저장 한도 {bytes(planLimit)} · 팀 예산 {data.team_limit_bytes == null ? "미설정" : bytes(data.team_limit_bytes)}</p>}
      <details><summary>파일 저장소 합계 · {bytes(data.venue_files_bytes + data.share_files_bytes + data.simulation_files_bytes)}</summary>
        <dl>{([["공간 원본·변환 파일", data.venue_files_bytes],
          ["발행한 고객 투어", data.share_files_bytes], ["시뮬레이션 입력·결과", data.simulation_files_bytes]] as const)
          .map(([label,value]) => <div key={label}><dt>{label}</dt><dd>{bytes(value)}</dd></div>)}</dl>
      </details>
      {owner && <details><summary>팀 업로드 예산 설정</summary>
        <form onSubmit={async e => {
          e.preventDefault();
          const raw = new FormData(e.currentTarget).get("limit");
          const value = raw === "" ? null : Math.round(Number(raw) * mib);
          setSaving(true);setError("");setMessage("");
          try {
            await api.setUploadBudget(workspace, data.team_limit_bytes, value);
            setMessage(value == null ? "팀 예산을 해제했습니다." : "팀 예산을 저장했습니다.");
            setRefresh(n => n + 1);
          } catch (e) { setError(e instanceof Error ? e.message : "팀 예산을 저장하지 못했습니다."); }
          finally { setSaving(false); }
        }}>
          <label htmlFor={id + "-limit"}>원본 업로드 예산 (MiB)</label>
          <input id={id + "-limit"} key={data.team_limit_bytes ?? "unset"} type="number" name="limit" inputMode="decimal"
            min="0" max={Math.min(data.service_limit_bytes ?? Number.MAX_SAFE_INTEGER, planLimit ?? Number.MAX_SAFE_INTEGER) / mib} step="any" placeholder="미설정"
            defaultValue={data.team_limit_bytes == null ? "" : data.team_limit_bytes / mib} aria-describedby={id + "-hint"} disabled={saving}/>
          <small id={id + "-hint"}>0을 입력하면 새 업로드를 중지합니다. 빈칸으로 저장하면 팀 예산을 해제합니다.
            {data.service_limit_bytes != null && ` 서비스 한도는 ${bytes(data.service_limit_bytes)}입니다.`}</small>
          <button className="account-primary" disabled={saving}>팀 예산 저장</button>
        </form>
      </details>}
      <p role="status">{message}</p>
    </>}
  </aside>;
}
