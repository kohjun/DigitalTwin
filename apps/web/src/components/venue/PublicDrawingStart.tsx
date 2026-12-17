"use client";

import { ArrowDownToLine, ArrowRight, FileStack } from "lucide-react";
import Link from "next/link";
import Image from "next/image";
import { useContext, useEffect, useState } from "react";
import { ActiveWorkspace } from "@/components/workspace/WorkspaceGate";
import { api, setActiveWorkspace, type Identity } from "@/lib/api";
import { drawingStartPath } from "@/lib/projectStartPaths";
import DocumentProjectForm from "./DocumentProjectForm";

const accountPath = "/account?next=" + encodeURIComponent(drawingStartPath);
export default function PublicDrawingStart() {
  return <section className="gp-start-card gp-drawing" aria-labelledby="drawing-heading">
    <header><FileStack aria-hidden="true"/><h2 id="drawing-heading">내 도면 등록</h2></header>
    <p>DXF, PDF, JPG 또는 PNG 파일을 준비하세요. 한 층의 도면과 길이를 아는 구간이 있으면 축척을 확인할 수 있습니다.</p>
    <DrawingProjectRegistration showSample/>
  </section>;
}

export function DrawingProjectRegistration({ onCancel, onBusyChange, showSample = false }: {
  onCancel?: () => void; onBusyChange?: (busy: boolean) => void; showSample?: boolean;
}) {
  const [account, setAccount] = useState<Identity>();
  const parentTeam = useContext(ActiveWorkspace);
  const [error, setError] = useState("");
  const [switching, setSwitching] = useState(false);
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    let alive = true;
    api.account().then(value => {
      if (!alive) return;
      if (!parentTeam) setActiveWorkspace(value.active ?? null);
      setAccount(value);
    })
      .catch(() => { if (alive) setError("워크스페이스를 확인하지 못했습니다."); });
    return () => { alive = false; };
  }, [parentTeam]);
  async function refresh() {
    const value = await api.account();
    if (!parentTeam) setActiveWorkspace(value.active ?? null);
    setAccount(value);
    setError("");
  }
  const team = account?.workspaces.find(w => w.id === account.active);
  const editable = team ? team.role !== "viewer" : account?.mode === "local" && !account.active;
  const teams = account?.workspaces.filter(w => w.role !== "viewer") ?? [];
  if (parentTeam && account && account.active !== parentTeam) {
    return <p role="alert">작업 팀이 변경되었습니다. <button type="button" onClick={() => window.location.reload()}>다시 열기</button></p>;
  }
  async function choose(id: string) {
    if (!id || switching || id === team?.id) return;
    setSwitching(true); setError("");
    try { setAccount(await api.chooseWorkspace(id)); }
    catch { setError("팀을 전환하지 못했습니다. 다시 확인하세요."); }
    finally { setSwitching(false); }
  }
  return <>
    {!editable && <p>공간을 만들면 선택한 팀의 도면 업로드 화면이 열립니다.</p>}
    {error && <p role="alert">{error} <button type="button" onClick={() => void refresh().catch(() => setError("워크스페이스에 연결할 수 없습니다."))}>다시 확인</button></p>}
    {!account && !error && <p role="status">워크스페이스 확인 중…</p>}
    {account && <>
      {!parentTeam && (teams.length > 1 || (team?.role === "viewer" && teams.length > 0)) ? <label className="gp-drawing-team">저장할 워크스페이스
        <select disabled={switching || creating} value={editable ? team?.id : ""} onChange={e => void choose(e.target.value)}>
          {!editable && <option value="">편집 권한이 있는 팀 선택</option>}
          {teams.map(w => <option value={w.id} key={w.id}>{w.name}</option>)}
        </select></label> : editable && <p className="gp-drawing-team">저장할 워크스페이스 <strong>{team?.name ?? "로컬 스튜디오"}</strong></p>}
      {!editable && (team?.role === "viewer" ? <p>{team.name}에서는 열람만 할 수 있습니다. {teams.length === 0 && <Link href={accountPath}>편집자 계정으로 전환</Link>}</p> :
        <Link className="gp-button" href={accountPath}>로그인하고 내 도면 등록 <ArrowRight size={17} aria-hidden="true"/></Link>)}
      {showSample && !team && !editable && <figure className="gp-drawing-sample">
        <Image src="/design/hall-cm-plan.png" width={840} height={540} sizes="(max-width: 700px) 85vw, 496px" alt="DXF 예제에 들어 있는 12m × 8m 연회 홀의 평면도" />
        <figcaption><strong>12 × 8 m 연회 홀 도면</strong><a href="/api/v1/examples/plans/hall-cm.dxf" download="hall-cm.dxf"><ArrowDownToLine size={16} aria-hidden="true"/> 예제 DXF 받기</a></figcaption>
      </figure>}
      <fieldset className="gp-drawing-form" hidden={!editable} disabled={!editable || switching}>
        <legend className="sized-project__sr">등록할 공간</legend>
        <DocumentProjectForm expectedWorkspace={team?.id ?? null} onCancel={onCancel} onTeamChanged={refresh}
          onBusyChange={value => { setCreating(value); onBusyChange?.(value); }}/>
      </fieldset>
    </>}
  </>;
}
