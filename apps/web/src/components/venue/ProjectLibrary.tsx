"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, ArrowUpRight, Files, LayoutGrid, List, MessageSquareText, Pencil, Search, SlidersHorizontal } from "lucide-react";
import { useContext, useEffect, useId, useState } from "react";
import type { FormEvent } from "react";
import { api } from "@/lib/api";
import type { ProjectLayout, ProjectSummary } from "@/lib/api";
import { listBundleSummaries } from "@/components/walkthrough/source";
import { PageSkeleton } from "@/components/ui/Notice";
import { ActiveWorkspace } from "@/components/workspace/WorkspaceGate";
import ExternalAccessDialog from "@/components/workspace/ExternalAccessDialog";
import type { PublicationSource } from "./PublicationDialog";

type Filter = "all" | "layouts" | "plans";
const dateFormat = new Intl.DateTimeFormat("ko-KR", { year: "numeric", month: "short", day: "numeric" });
const dateTimeFormat = new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium", timeStyle: "short" });
const statuses: Record<string, string> = { draft: "작성 중", approved: "승인", in_review: "검수 중", superseded: "이전 버전" };
const layoutName = (plan: ProjectLayout) => [plan.event_name, plan.name].filter(Boolean).join(" · ");

function ProjectCard({ project, choices, typeName, savedTime, readOnly, bundleImage, reload, connect, publish }: {
  project: ProjectSummary;
  choices: ProjectLayout[];
  typeName: string;
  savedTime: number;
  readOnly: boolean;
  bundleImage?: string;
  reload: () => void;
  connect?: () => void;
  publish?: (source: PublicationSource) => void;
}) {
  const router = useRouter();
  const inputId = useId();
  const [layoutId, setLayoutId] = useState("");
  const [rename, setRename] = useState<{ previous: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const conversation = readOnly ? null : project.conversation;
  const plan = choices.find(item => item.id === layoutId)
    ?? choices.find(item => item.id === conversation?.selected_layout_id)
    ?? choices[0];
  const versionUrl = `/venue-versions/${project.version_id}`;
  const reviewCurrent = plan && plan.floorplan_version === project.version && project.status !== "approved";
  const compare = plan ? `/layouts/${plan.id}/compare?revision=${plan.revision}` : null;
  const studio = process.env.NODE_ENV === "development" && plan?.joinus_studio && !readOnly
    ? `/cases/joinus/studio?from=spaces&project=${plan.id}` : null;
  const destination = studio ?? (plan ? (readOnly ? compare! : `/layouts/${plan.id}?view=top`) : versionUrl);
  const image = plan ? api.planThumbnail(plan) : bundleImage ?? (project.cover_asset_id ? api.assetUrl(project.cover_asset_id) : null);
  const date = plan?.saved_at ?? project.created_at;
  async function saveName(event: FormEvent) {
    event.preventDefault();
    if (busy || !rename || !rename.name.trim()) return;
    setBusy(true); setError("");
    try {
      await api.renameProject(project.id, rename.previous, rename.name.trim());
      setRename(null); reload();
    } catch (e) { setError(e instanceof Error ? e.message : "공간 이름을 저장하지 못했습니다."); }
    finally { setBusy(false); }
  }
  async function startLayout() {
    setBusy(true); setError("");
    try {
      const result = await api.openStudio(project.version_id);
      router.push(`/layouts/${result.layout_id}?view=top`);
    } catch (e) { setError(e instanceof Error ? e.message : "편집기를 열지 못했습니다."); setBusy(false); }
  }
  const preview = image ? <img src={image} width="480" height="276" loading="lazy" className={plan ? "project-plan" : undefined}
      alt={plan ? `${project.name} · ${plan.name} r${plan.revision} 평면` : `${project.name} 등록 자료`} /> :
      <span className="project-no-cover"><Files aria-hidden="true" />도면 준비 중</span>;
  return <article className="project-card" aria-label={project.name}>
    {readOnly && !plan ? <div className="project-preview">{preview}</div> :
      <Link href={destination} className="project-preview" aria-label={`${project.name} · ${plan ? readOnly ? "설치 자료 보기" : "도면 편집 열기" : "도면 열기"}`}>{preview}</Link>}
    <header>
      <div className="project-title">
        <h2>{readOnly && !plan ? project.name : <Link href={destination}>{project.name}</Link>}</h2>
        {!readOnly && !rename && <button className="project-edit-name" disabled={busy} aria-label={`이름 변경 · ${project.name}`} title="공간 이름 변경"
          onClick={() => { setRename({ previous: project.name, name: project.name }); setError(""); }}><Pencil size={15} aria-hidden="true" /></button>}
      </div>
      <p>{typeName}{project.declared_area_m2 ? ` · ${project.declared_area_m2.toLocaleString("ko-KR")}㎡` : ""}
        {project.declared_capacity ? ` · 최대 ${project.declared_capacity}명` : ""}
        {plan && !readOnly && <Link className="project-version"
          href={reviewCurrent ? `${versionUrl}?tab=review` : versionUrl}>
          도면 v{project.version} {reviewCurrent ? "검수하기" : statuses[project.status] ?? project.status}<ArrowUpRight size={13} aria-hidden="true" />
        </Link>}
        {connect && <button type="button" className="project-inline project-connect" aria-haspopup="dialog"
          onClick={connect}>외부 AI 연결</button>}
      </p>
      {project.address && <small>{project.address}</small>}
      {conversation && <Link className="project-conversation" href={`/?project=${project.id}`} prefetch={false}
        aria-label={`대화 이어가기 · ${project.name}`}>
        <span><MessageSquareText size={16} aria-hidden="true" />대화 이어가기</span>
        <small>배치안 {conversation.count}개 · 메시지 {conversation.message_count}개</small>
      </Link>}
      {rename && <form className="project-rename" onSubmit={saveName}
        onKeyDown={e => { if (e.key === "Escape" && !busy && !e.nativeEvent.isComposing) { setRename(null); setError(""); } }}>
        <label htmlFor={inputId}>공간 이름</label>
        <input id={inputId} required maxLength={200} disabled={busy} autoFocus value={rename.name} onChange={e => setRename({ ...rename, name: e.target.value })} />
        <button type="submit" disabled={busy || !rename.name.trim()}>저장</button>
        <button type="button" disabled={busy} onClick={() => { setRename(null); setError(""); }}>취소</button>
      </form>}
    </header>
    <div className="project-info">
      {choices.length > 1 ? <label>배치안 선택<select value={plan.id} onChange={e => setLayoutId(e.target.value)}>
        {choices.map(item => <option key={item.id} value={item.id}>{layoutName(item)} · 도면 v{item.floorplan_version} · r{item.revision}</option>)}
      </select></label> : plan && <strong>{layoutName(plan)} · r{plan.revision}</strong>}
      <small>{plan ? `${readOnly || plan.floorplan_version !== project.version ? "사용 도면 v" + plan.floorplan_version + " · " : ""}${plan.joinus_studio ? "시설·장애물" : "배치 물품"} ${plan.object_count}개` :
        `도면 v${project.version} · ${statuses[project.status] ?? project.status}`}</small>
      {plan?.model_review && <small className="project-review-note">{plan.model_review}</small>}
      {readOnly && !plan && <small>아직 저장된 배치안이 없습니다.</small>}
      {conversation ? <small>최근 저장 <time dateTime={new Date(savedTime).toISOString()}>{dateTimeFormat.format(savedTime)}</time></small>
        : <small>{plan ? "저장" : "등록"} <time dateTime={date}>{dateFormat.format(new Date(date))}</time></small>}
    </div>
    {(!readOnly || plan) && <footer>
      {plan && !readOnly && <Link className="project-open" href={destination} aria-label={`배치 이어서 편집 · ${project.name} · ${plan.name}`}>배치 편집 <ArrowRight size={15} aria-hidden="true" /></Link>}
      {plan && !readOnly && project.layouts.filter(p=>p.floorplan_version===plan.floorplan_version).length>=2 &&
        <Link className="project-inline" href={"/rehearsals/"+plan.id} aria-label={`리허설 비교 · ${project.name}`}>리허설 비교</Link>}
      {studio && <Link className="project-inline" href={studio + "&view=event"} aria-label={`행사 분석 · ${project.name}`}>행사 분석</Link>}
      {publish && plan && !plan.joinus_studio && <button type="button" className="project-inline" aria-haspopup="dialog"
        onClick={() => publish({ space: project.name, type: project.venue_type, plan })}>컬렉션 공개</button>}
      {compare && <Link className={readOnly ? "project-primary" : "project-secondary"} href={compare}
        aria-label={`설치 자료 · ${project.name} · ${plan.name} r${plan.revision}`}>설치 자료</Link>}
      {!plan && !readOnly && project.status === "approved" && <button className="project-primary" disabled={busy} onClick={startLayout}>첫 배치안 만들기</button>}
      {!readOnly && !plan && <Link className={project.status !== "approved" ? "project-primary" : "project-inline"} href={versionUrl}>
        {project.status === "approved" ? "도면 열기" : "도면 이어서 등록"}
        <ArrowUpRight size={13} aria-hidden="true" /></Link>}
      {error && <p role="alert">{error} <button type="button" onClick={() => { setRename(null); setError(""); reload(); }}>새로고침</button></p>}
    </footer>}
  </article>;
}

export default function ProjectLibrary({ typeNames, readOnly, publish, acceptedRevision }: {
  typeNames: Record<string, string>; readOnly: boolean;
  publish?: (source: PublicationSource) => void;
  acceptedRevision: number;
}) {
  const workspace = useContext(ActiveWorkspace);
  const [connecting, setConnecting] = useState("");
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [bundles, setBundles] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [generation, setGeneration] = useState(0);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [approval, setApproval] = useState("all");
  const [expanded, setExpanded] = useState(false);
  const [order, setOrder] = useState("recent");
  const [list, setList] = useState(false);
  useEffect(() => {
    try { setList(localStorage.getItem("groundplan:project-view") === "list"); } catch { /* Private browsing. */ }
  }, []);
  function switchView(next: boolean) {
    setList(next);
    try { localStorage.setItem("groundplan:project-view", next ? "list" : "grid"); } catch { /* Keep the current view for this visit. */ }
  }
  useEffect(() => {
    if (process.env.NODE_ENV !== "development") return;
    let active = true;
    listBundleSummaries().then(rows => {
      if (active) setBundles(Object.fromEntries(rows.flatMap(r => r.venueVersionId && (r.thumbUrl || r.heroUrl)
        ? [[r.venueVersionId, (r.thumbUrl || r.heroUrl)!]] : [])));
    });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    const visible = () => { if (document.visibilityState === "visible") setGeneration(g => g + 1); };
    document.addEventListener("visibilitychange", visible);
    return () => document.removeEventListener("visibilitychange", visible);
  }, []);
  useEffect(() => {
    let active = true;
    api.projects().then(result => { if (active) { setProjects(result); setError(""); } })
      .catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [generation, acceptedRevision]);
  const designs = projects?.filter(p => p.layouts.length).length ?? 0;
  const count = projects?.length ?? 0;
  const connectedProject = projects?.find(project => project.id === connecting);
  const term = query.trim().toLocaleLowerCase();
  const cards = (projects ?? []).flatMap(project => {
    if ((filter === "layouts" && !project.layouts.length) || (filter === "plans" && project.layouts.length)) return [];
    if ((approval === "approved" && project.status !== "approved") || (approval === "draft" && project.status === "approved")) return [];
    const typeName = typeNames[project.venue_type] ?? project.venue_type;
    const match = [project.name, project.address, typeName].some(v => v?.toLocaleLowerCase().includes(term));
    const choices = match ? project.layouts : project.layouts.filter(plan => layoutName(plan).toLocaleLowerCase().includes(term));
    if (!match && !choices.length) return [];
    // A change to the conversation or the selected option need not create a layout revision.
    const layoutTime = Date.parse(choices[0]?.saved_at ?? project.created_at);
    const savedTime = !readOnly && project.conversation
      ? Math.max(layoutTime, Date.parse(project.conversation.updated_at)) : layoutTime;
    return [{ project, typeName, choices, savedTime }];
  }).sort((a, b) => order === "name" ? a.project.name.localeCompare(b.project.name, "ko") :
    b.savedTime - a.savedTime);
  const filters = [["all", "전체", count], ["layouts", "배치안 있음", designs], ["plans", "첫 배치 전", count - designs]] as const;
  return <section className="project-library" aria-label="내 공간 목록">
    {count > 0 && <div className="project-tools">
      <div className="project-filters" role="group" aria-label="배치 상태">{filters.map(([key, label, n]) =>
        <button key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>{label} <span>{projects ? n : "–"}</span></button>)}</div>
      <label className="project-search"><Search size={16} aria-hidden="true" />
        <input type="search" placeholder="공간·배치안·주소 검색" aria-label="공간 찾기" value={query} onChange={e => setQuery(e.target.value)} /></label>
      <button className="project-refine" type="button" aria-label="승인 상태와 정렬" aria-expanded={expanded}
        data-active={approval !== "all" || order !== "recent"} onClick={() => setExpanded(!expanded)}>
        <SlidersHorizontal size={17} aria-hidden="true" />
      </button>
      <select value={approval} onChange={e => setApproval(e.target.value)} aria-label="도면 승인 상태">
        <option value="all">모든 상태</option><option value="approved">승인 완료</option><option value="draft">작성·검수 중</option>
      </select>
      <select value={order} onChange={e => setOrder(e.target.value)} aria-label="프로젝트 정렬"><option value="recent">최근순</option><option value="name">이름순</option></select>
      <div className="project-view" role="group" aria-label="보기 방식">
        <button aria-label="카드 보기" title="카드 보기" aria-pressed={!list} onClick={() => switchView(false)}><LayoutGrid size={17} /></button>
        <button aria-label="목록 보기" title="목록 보기" aria-pressed={list} onClick={() => switchView(true)}><List size={17} /></button>
      </div>
    </div>}
    {error && <p role="alert">{error} <button onClick={() => setGeneration(g => g + 1)}>다시 불러오기</button></p>}
    {!projects && !error && <PageSkeleton rows={3} />}
    {projects && count === 0 && <div className="project-empty">
      <img src="/design/hotel-banquet.jpg" width="500" height="310" alt="실내 연회장과 야외 테라스를 연결한 호텔 예제" />
      <div><h2>{readOnly ? "등록된 공간이 없습니다" : "첫 공간 만들기"}</h2><p>{readOnly ? "팀원이 등록한 공간이 여기에 표시됩니다." : "공간 이름과 치수를 입력하고 가구를 배치하세요."}</p>
        {!readOnly && <Link href="/design/new" className="project-primary">치수로 공간 만들기 <ArrowUpRight size={15} /></Link>}
        <Link href="/examples" className="project-secondary">예제 공간 둘러보기 <ArrowUpRight size={15} /></Link></div></div>}
    {count > 0 && cards.length > 0 && (term || filter !== "all" || approval !== "all") && <div className="project-matches">
      <span role="status">검색 결과 {cards.length}개</span>
      <button className="project-inline" onClick={() => { setQuery(""); setFilter("all"); setApproval("all"); }}>검색·필터 초기화</button>
    </div>}
    {count > 0 && !cards.length && <div className="project-no-results" role="status"><p>조건에 맞는 공간이 없습니다.</p>
      <button className="project-secondary" onClick={() => { setQuery(""); setFilter("all"); setApproval("all"); }}>검색·필터 초기화</button></div>}
    <div className={list ? "project-grid is-list" : "project-grid"}>
      {cards.map(({ project, choices, typeName, savedTime }) => <ProjectCard key={project.id} project={project} choices={choices} savedTime={savedTime}
        connect={workspace && !readOnly ? () => setConnecting(project.id) : undefined}
        publish={workspace && !readOnly ? publish : undefined}
        typeName={typeName} readOnly={readOnly} bundleImage={bundles[project.version_id]} reload={() => setGeneration(g => g + 1)} />)}
    </div>
    {workspace && !readOnly && connectedProject && <ExternalAccessDialog key={workspace}
      project={connectedProject} workspace={workspace} close={() => setConnecting("")} reload={() => setGeneration(g => g + 1)} />}
  </section>;
}
