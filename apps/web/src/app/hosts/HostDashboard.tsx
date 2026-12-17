"use client";

import { useCallback, useContext, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, Cuboid, RefreshCw } from "lucide-react";
import { ActiveWorkspace, WorkspaceName } from "@/components/workspace/WorkspaceGate";
import { ApiError } from "@/lib/api";
import { SITE_NAME } from "@/lib/brand";
import { collections, type Publication } from "@/lib/collections";
import { hosts, type HostDesk, type HostRecord } from "@/lib/hosts";
import { HostApplication, HostSpace, locationLine, statusLabel } from "./HostForms";
import "../groundplan.css";
import "./hosts.css";

type Panel = "mine" | "apply" | "review";
type Data = HostDesk & { entries: Publication[] };

function Desk() {
  const workspace = useContext(WorkspaceName);
  const [data, setData] = useState<Data>();
  const [panel, setPanel] = useState<Panel>();
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [busy, setBusy] = useState(false);
  const notice = useRef<HTMLParagraphElement>(null);
  const seq = useRef(0);
  const refresh = useCallback(async () => {
    const attempt = ++seq.current;
    try {
      const desk = await hosts.desk();
      const entries = desk.owner ? await collections.mine() : [];
      if (seq.current !== attempt) return;
      setData({ ...desk, entries });
      setError("");
    } catch (e) {
      if (seq.current !== attempt) return;
      // Do not leave evidence or management controls visible after access is lost.
      setData(undefined);
      setError(e instanceof ApiError ? e.message : "호스트 정보를 불러오지 못했습니다.");
    }
  }, []);

  useEffect(() => {
    if (busy) return;
    const check = () => { if (!document.hidden) void refresh(); };
    void refresh();
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      seq.current++;
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [busy, refresh]);

  useEffect(() => {
    if (success) notice.current?.scrollIntoView({ block: "nearest" });
  }, [success]);

  function open(next: Panel, id = "") {
    setPanel(next);
    setSelected(id);
    setSuccess("");
  }

  const active = panel === "review" && data?.reviewer ? "review"
    : panel === "apply" && data?.owner ? "apply"
    : panel === "mine" && data?.owner ? "mine"
    : data?.mine.length ? "mine" : data?.reviewer ? "review" : "apply";
  const records = (active === "review" ? data?.review : data?.mine) ?? [];
  const record = records.find(r => r.id === selected) ?? records[0];
  // The API returns recently changed records first. A focus refresh must not
  // switch the form to another application while a reviewer is typing.
  useEffect(() => {
    if (active !== "apply" && !selected && record) setSelected(record.id);
  }, [active, record, selected]);

  async function save(task: () => Promise<HostRecord>, message: string) {
    if (busy) return;
    setBusy(true);
    setSuccess("");
    try {
      const result = await task();
      const list = active === "review" ? "review" : "mine";
      setData(current => current && ({
        ...current, [list]: [result, ...current[list].filter(item => item.id !== result.id)],
      }));
      open(list, result.id);
      setSuccess(message);
    } finally {
      setBusy(false);
    }
  }
  const tabs: [Panel, string][] = [];
  if (data?.owner) tabs.push(["mine", "내 공간"], ["apply", "인증 신청"]);
  if (data?.reviewer) tabs.push(["review", "인증 심사"]);

  return <div className="hd-shell">
    <div className="hd-top">
      <div><p>{workspace}</p><h1>호스트 관리</h1></div>
      <Link className="gp-button" href="/rentals">대관 문의함 <ArrowRight size={16} aria-hidden /></Link>
    </div>
    {!data && !error && <p role="status">호스트 정보를 불러오는 중…</p>}
    {error && <p role="alert">{error} <button onClick={refresh}>다시 시도</button></p>}
    {data && <>
      <div className="hd-nav">
        {tabs.map(([key, label]) => <button key={key} aria-pressed={key === active} disabled={busy}
          onClick={() => open(key)}>{label}</button>)}
        <button className="hd-refresh" title="새로고침" aria-label="새로고침" disabled={busy}
          onClick={() => { setSuccess(""); void refresh(); }}><RefreshCw size={17} aria-hidden /></button>
      </div>
      {success && <p role="status" ref={notice} className="hd-result">{success}</p>}
      {!tabs.length ? <p>이 팀에서는 소유자만 호스트 인증을 신청하고 공식 공간을 관리할 수 있습니다.</p> :
        active === "apply" ? data.entries.length ?
          <HostApplication entries={data.entries} busy={busy} save={save} /> :
          <div className="hd-empty"><h2>공식 공간으로 지정할 배치를 먼저 공개해 주세요</h2>
            <p>내 프로젝트에서 배치안을 선택하고 ‘컬렉션 공개’를 누르세요. 장소명, 지점, 층을 기준으로 인증을 신청할 수 있습니다.</p>
            <Link href="/spaces" className="gp-button">내 프로젝트 열기 <ArrowRight size={16} aria-hidden /></Link>
          </div> :
        !record ? active === "review" ? <p>심사할 인증 신청이 없습니다.</p> :
          <div className="hd-empty"><p>아직 신청한 공간이 없습니다.</p>
            <button className="hd-cta" onClick={() => open("apply")}>인증 신청하기</button>
          </div> :
        <>
          {records.length > 1 && <label className="hd-pick">공간 선택
            <select disabled={busy} value={record.id} onChange={e => open(active, e.target.value)}>
              {records.map(r => <option key={r.id} value={r.id}>{statusLabel(r)} · {locationLine(r)} · {r.business} · {new Date(r.created_at).toLocaleDateString("ko-KR")}</option>)}
            </select>
          </label>}
          <HostSpace key={[active, record.id, record.version].join("-")} record={record}
            review={active === "review"} entries={data.entries} busy={busy} save={save} />
        </>}
    </>}
  </div>;
}

export function HostDashboard() {
  const workspace = useContext(ActiveWorkspace);
  return <main className="gp-home hd">
    <header className="gp-header">
      <Link className="gp-brand" href="/"><Cuboid aria-hidden />{SITE_NAME}</Link>
      <nav aria-label="주 메뉴"><Link href="/collections">공간 컬렉션</Link>
        <Link aria-current="page" href="/hosts">호스트 관리</Link></nav>
      <Link className="gp-studio" href="/spaces">내 프로젝트 <ArrowRight size={15} aria-hidden /></Link>
    </header>
    {workspace ? <Desk key={workspace} /> :
      <div className="hd-shell"><h1>호스트 관리</h1><p>로그인한 뒤 팀을 선택해 주세요.</p>
        <Link href="/account?next=/hosts" className="gp-button">로그인</Link></div>}
  </main>;
}
