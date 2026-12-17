"use client";

import { ArrowRight, FolderOpen, PanelLeft, Plus, X } from "lucide-react";
import { useRef, useState } from "react";
import { api, type ProjectSummary } from "@/lib/api";
import type { SpaceAgent } from "./useSpaceAgent";
import "./project-drawer.css";

const date = new Intl.DateTimeFormat("ko-KR", { month: "short", day: "numeric" });
const time = new Intl.DateTimeFormat("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });
function recentRows(projects: ProjectSummary[]) {
  return projects.flatMap(p => p.conversation ? [{ id: p.id, name: p.name, ...p.conversation }] : [])
    .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
}

export default function ProjectDrawer({ agent }: { agent: SpaceAgent }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef(0);
  const [recent, setRecent] = useState<ReturnType<typeof recentRows> | null>(null);
  const [failed, setFailed] = useState(false);
  const close = () => dialog.current?.close();

  async function open() {
    if (!dialog.current?.open) dialog.current?.showModal();
    const id = ++request.current;
    setRecent(null);
    setFailed(false);
    if (agent.guest) return;
    try {
      const data = await api.projects();
      if (id === request.current) setRecent(recentRows(data));
    } catch {
      if (id === request.current) setFailed(true);
    }
  }

  return <>
    <button type="button" className="sa-projects-trigger" aria-haspopup="dialog" aria-label="프로젝트 목록"
      title="프로젝트 목록" disabled={agent.restoring || !!agent.busy} onClick={open}><PanelLeft size={21} aria-hidden="true" /></button>
    <dialog ref={dialog} className="sa-projects" aria-label="프로젝트 목록"
      onClose={e => { if (!e.currentTarget.open) { ++request.current; setRecent(null); } }}
      onClick={e => { if (e.target === e.currentTarget) close(); }}>
      <div className="sa-projects-body">
        <div className="sa-projects-head">
          <h2>프로젝트 목록</h2>
          <button type="button" aria-label="프로젝트 목록 닫기" onClick={close}><X size={20} aria-hidden="true" /></button>
        </div>
        {agent.workspace && <p className="sa-projects-workspace">{agent.workspace}</p>}
        <button type="button" className="sa-projects-new" disabled={!!agent.busy} onClick={() => { close(); agent.startOver(); }}>
          <Plus size={18} aria-hidden="true" />새 대화
        </button>
        {agent.dirty && <p>저장하지 않은 변경 사항이 있어요.</p>}
        {agent.guest ? <>
          <p>로그인하면 저장한 대화와 배치안을 다른 기기에서도 이어서 작업할 수 있어요.</p>
          {agent.model ? <button type="button" className="sa-projects-all" onClick={()=>{close();agent.save();}}>
            로그인 후 저장 <ArrowRight size={17} aria-hidden="true" /></button>
            : <a className="sa-projects-all" href="/account">로그인 <ArrowRight size={17} aria-hidden="true" /></a>}
        </> : <>
          <h3>최근 대화</h3>
          <div className="sa-projects-list">
            {failed ? <p role="alert">프로젝트를 불러오지 못했어요. <button type="button" onClick={open}>다시 시도</button></p>
              : !recent ? <p role="status">불러오는 중…</p>
              : !recent.length ? <p>공간을 프로젝트로 저장하면 여기에 표시돼요.</p>
              : recent.map(item => {
                const active = item.id === agent.project?.venue_id;
                const saved = new Date(item.updated_at);
                return <a key={item.id} href={`/?project=${item.id}`} aria-current={active ? "page" : undefined}
                  onClick={active ? e => { e.preventDefault(); close(); } : undefined}>
                  <strong title={item.name}>{item.name}</strong>
                  {active && <span>작업 중</span>}
                  <small>배치안 {item.count}개 · 메시지 {item.message_count}개</small>
                  <time dateTime={item.updated_at} title={saved.toLocaleString("ko-KR")}>
                    {(saved.toDateString() === new Date().toDateString() ? time : date).format(saved)}
                  </time>
                </a>;
              })}
          </div>
          <a className="sa-projects-all" href="/spaces"><FolderOpen size={18} aria-hidden="true" />전체 공간 보기 <ArrowRight size={17} aria-hidden="true" /></a>
        </>}
      </div>
    </dialog>
  </>;
}
