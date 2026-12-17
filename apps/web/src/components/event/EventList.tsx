"use client";

import "./event-index.css";

import {
  CalendarDays,
  CircleAlert,
  ArrowRight,
  Plus,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { useToast } from "@/components/feedback/Toast";
import { AppBar } from "@/components/ui/AppBar";
import { Button } from "@/components/ui/Button";
import { Select, TextInput } from "@/components/ui/Form";
import { Banner, EmptyState, PageSkeleton } from "@/components/ui/Notice";
import { Card } from "@/components/ui/Surface";
import { SpaceThumbnail } from "@/components/venue/SpaceThumbnail";
import { listBundleSummaries } from "@/components/walkthrough/source";
import type { BundleSummary } from "@/components/walkthrough/source";
import { ApiError, api } from "@/lib/api";
import type { ApprovedBookingBrief, ApprovedBookingSource, EventOut, EventCreate, EventTypeOut, LayoutBrief, VenueOut } from "@/lib/api";
import { ApprovedBookingDetails, BookingSourcePicker } from "./ApprovedBooking";
import { bookingCopyKey, readBookingCopy, storeBookingCopy, type BookingCopyAttempt } from "@/lib/bookingCopyAttempt";

const EXISTING_TYPES = [
  ["party", "파티 · 모임"],
  ["networking", "네트워킹"],
  ["expo", "박람회 · 팝업"],
  ["seminar", "세미나 · 컨퍼런스"],
  ["banquet", "호텔 연회"],
  ["festival", "대학 축제"],
  ["game", "게임 행사"],
] as const;
const EMPTY_FORM = { name: "", version: "", type: "party", date: "", start: "18:00", end: "22:00", participants: "60", staff: "5" };

function repeatDefaults(source: EventOut) {
  return { ...EMPTY_FORM, version: source.venue_version_id, type: source.event_type,
    start: source.starts_at.slice(0, 5), end: source.ends_at.slice(0, 5),
    participants: String(source.expected_participants), staff: String(source.staff_count) };
}

export default function EventList({ initialApproval }: { initialApproval?: string }) {
  const router = useRouter();
  const toast = useToast();
  const [events, setEvents] = useState<EventOut[] | null>(null);
  const [venues, setVenues] = useState<VenueOut[]>([]);
  const [bundles, setBundles] = useState<BundleSummary[]>([]);
  const [templates, setTemplates] = useState<EventTypeOut[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(Boolean(initialApproval));
  const dialog = useRef<HTMLDialogElement>(null);
  const [previous, setPrevious] = useState<EventOut | null>(null);
  const [team, setTeam] = useState<string | null | undefined>(undefined);
  const [approvalChoice, setApprovalChoice] = useState(initialApproval ?? "");
  const [availableApprovals, setAvailableApprovals] = useState<ApprovedBookingBrief[] | null>(null);
  const [approval, setApproval] = useState<ApprovedBookingSource | null>(null);
  const [approvalListError, setApprovalListError] = useState("");
  const [approvalError, setApprovalError] = useState("");
  const [reloadSource, setReloadSource] = useState(0);
  const initializedSource = useRef("");
  const pending = useRef(false);
  const [unresolved, setUnresolved] = useState<BookingCopyAttempt | null>(null);
  const [revisionText, setRevisionText] = useState("");
  const [sharedVersions, setSharedVersions] = useState<number[]>([]);
  const [sharesError, setSharesError] = useState(false);
  const [designs, setDesigns] = useState<LayoutBrief[]>([]);
  const [designId, setDesignId] = useState("");
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [form, setForm] = useState(EMPTY_FORM);

  function openBooking(source?: EventOut) {
    const plan = source?.layouts[0];
    setPrevious(source ?? null);
    setSubmitError("");
    setDesignId(plan?.id ?? "");
    setRevisionText(plan ? String(plan.revision) : "");
    setForm(source ? repeatDefaults(source) : EMPTY_FORM);
    setApprovalChoice("");
    setAvailableApprovals(null);
    setApproval(null);
    setApprovalError("");
    setApprovalListError("");
    initializedSource.current = "";
    setUnresolved(null);
    setCreateOpen(true);
  }

  function closeBooking() {
    if (pending.current) return;
    setCreateOpen(false);
    if (initialApproval || new URL(location.href).searchParams.has("approved")) router.replace("/events", { scroll: false });
  }

  useEffect(() => {
    if (createOpen) dialog.current?.showModal();
    else dialog.current?.close();
  }, [createOpen]);

  useEffect(() => {
    Promise.all([
      api.listEvents(),
      api.listVenues(),
      listBundleSummaries().catch(() => [] as BundleSummary[]),
      api.account(),
      api.listEventTypes().catch(() => []),
    ])
      .then(([loadedEvents, loadedVenues, loadedBundles, identity, loadedTemplates]) => {
        setEvents(loadedEvents);
        setVenues(loadedVenues);
        setBundles(loadedBundles);
        setTeam(identity.active ?? null);
        setTemplates(loadedTemplates);
      })
      .catch(() => setLoadError("API 서버에 연결하지 못했습니다. 서버가 실행 중인지 확인하세요."));
  }, []);

  const venueById = useMemo(() => new Map(venues.map((v) => [v.id, v])), [venues]);
  const bundleByVersion = useMemo(() => {
    const map = new Map<string, BundleSummary>();
    for (const b of bundles) if (b.venueVersionId) map.set(b.venueVersionId, b);
    return map;
  }, [bundles]);

  const options = useMemo(
    () =>
      venues.flatMap((venue) =>
        venue.versions
          .filter((v) => v.status === "approved")
          .map((v) => ({ id: v.id, label: `${venue.name} v${v.number} (${v.fidelity_tier === "standard" ? "Standard" : "Basic"})` })),
      ),
    [venues],
  );
  const version = form.version || options[0]?.id || "";
  const typeLabels = useMemo(() => {
    // Keep existing booking types such as hotel banquets even without a template.
    const labels = new Map<string, string>(EXISTING_TYPES);
    for (const template of templates) labels.set(template.id, template.label);
    return labels;
  }, [templates]);
  const chosen = templates.find((template) => template.id === form.type);
  const typeHelp = chosen && (chosen.profiles.length > 1
    ? `${chosen.summary} ${chosen.profiles.map(p => `${p.label} ${Math.round(p.share * 100)}%`).join(", ")}`
    : chosen.summary);
  const approvedId = approvalChoice && approvalChoice !== "manual" ? approvalChoice : undefined;
  const approved = approval?.share_id === approvedId ? approval : null;
  const approvedVersion = approved && venues.flatMap(v => v.versions).find(v => v.id === approved.venue_version_id);
  const canUseApproval = approved && approvedVersion?.status === "approved";
  const canRetryApproval = Boolean(approved && unresolved);
  const manual = !approvedId && (!previous || approvalChoice === "manual" || availableApprovals?.length === 0);
  const repeat = Boolean(previous || initialApproval);
  const originalEvent = previous ?? (approved?.event_id ? events?.find(e => e.id === approved.event_id) : null);
  const copyKey = approved && team ? bookingCopyKey(team, approved.share_id) : "";

  useEffect(() => {
    if (!previous || !createOpen || team === undefined) return;
    let active = true;
    setApprovalListError("");
    if (!team) setAvailableApprovals([]);
    else api.approvedBookingSources(previous.id).then(items => { if (active) setAvailableApprovals(items); })
      .catch((e: Error) => { if (active) setApprovalListError(e.message); });
    return () => { active = false; };
  }, [createOpen, previous, team, reloadSource]);

  useEffect(() => {
    if (!createOpen || !approvedId || team === undefined) return;
    let active = true;
    setApprovalError("");
    if (!team) setApprovalError("고객 확정 기록이 있는 팀에 로그인하세요.");
    else api.approvedBookingSource(approvedId).then(item => { if (active) setApproval(item); })
      .catch((e: Error) => { if (active) setApprovalError(e.message); });
    return () => { active = false; };
  }, [createOpen, approvedId, team, reloadSource]);

  useEffect(() => {
    if (!approved || !events || !copyKey || initializedSource.current === copyKey) return;
    initializedSource.current = copyKey;
    const saved = readBookingCopy(copyKey);
    setUnresolved(saved);
    if (initialApproval) {
      const prior = events.find(e => e.id === approved.event_id);
      setForm(saved?.form ?? (prior ? repeatDefaults(prior) : { ...EMPTY_FORM, version: approved.venue_version_id }));
    } else if (saved) {
      setForm(current => current.name || current.date ? current : saved.form);
    }
  }, [initialApproval, approved, events, copyKey]);

  function discardAttempt() {
    if (copyKey) storeBookingCopy(copyKey, null);
    setUnresolved(null);
    setSubmitError("");
  }

  function selectSource(choice: string) {
    setSubmitError("");
    setApprovalError("");
    setApproval(null);
    initializedSource.current = "";
    setUnresolved(null);
    setApprovalChoice(choice);
  }
  useEffect(() => {
    let current = true;
    setDesigns([]);
    if (createOpen && version && !previous && !initialApproval) {
      api.listDesignLayouts(version).then((items) => { if (current) setDesigns(items); })
        .catch(() => { if (current) toast.error("공간의 설계 배치안을 불러오지 못했습니다."); });
    }
    return () => { current = false; };
  }, [createOpen, version, previous, initialApproval, toast]);
  const layouts = previous?.layouts ?? designs;
  const sourcePlan = layouts.find(item => item.id === designId);
  useEffect(() => {
    let current = true;
    setSharedVersions([]);
    setSharesError(false);
    if (previous && createOpen && designId && team && manual) {
      api.listShares(designId)
        .then(shares => {
          if (current) setSharedVersions([...new Set(shares.map(s => s.revision))].sort((a, b) => b - a));
        }).catch(() => { if (current) setSharesError(true); });
    }
    return () => { current = false; };
  }, [createOpen, previous, designId, team, manual]);
  const revision = previous ? Number(revisionText) : sourcePlan?.revision;
  const validRevision = sourcePlan && revision !== undefined && Number.isInteger(revision)
    && revision >= 0 && revision <= sourcePlan.revision && (!previous || revisionText !== "");
  const timeError = form.start && form.end && form.end <= form.start ? "종료는 시작보다 늦어야 합니다" : null;
  const participantsError = form.participants && (!Number.isInteger(Number(form.participants)) || Number(form.participants) < 1) ? "1명 이상의 정수로 적으세요" : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending.current || timeError || participantsError || (!manual && !canUseApproval && !canRetryApproval) || (manual && designId && !validRevision)) return;
    setSubmitError("");
    setBusy(true);
    pending.current = true;
    try {
      const body: EventCreate = {
        venue_version_id: approved?.venue_version_id ?? version,
        ...(approved ? { approved_review_id: approved.share_id } : { design_layout_id: designId || null, design_revision: designId ? revision : null }),
        name: form.name,
        event_type: form.type,
        event_date: form.date,
        starts_at: form.start,
        ends_at: form.end,
        expected_participants: Number(form.participants),
        staff_count: Number(form.staff),
        flow_mode: originalEvent?.flow_mode === "routed" || originalEvent?.flow_mode === "team" ? originalEvent.flow_mode : "free",
      };
      if (approved && copyKey) {
        const payload = JSON.stringify(body);
        const prior = readBookingCopy(copyKey);
        if (prior && prior.payload !== payload) {
          setSubmitError("앞서 제출한 일정과 다릅니다. 이전 내용을 불러오거나 새 예약으로 작성하세요.");
          setUnresolved(prior);
          pending.current = false;
          setBusy(false);
          return;
        }
        const attempt = prior ?? { payload, id: crypto.randomUUID(), form: { ...form, version: approved.venue_version_id } };
        body.copy_request_id = attempt.id;
        storeBookingCopy(copyKey, attempt);
        setUnresolved(attempt);
        if (!initialApproval) {
          const url = new URL(location.href);
          url.searchParams.set("approved", approved.share_id);
          window.history.replaceState(null, "", url);
        }
      }
      const created = await api.createEvent(body);
      if (copyKey) { storeBookingCopy(copyKey, null); setUnresolved(null); }
      toast.success(`${created.name}을(를) 만들었습니다`, { sub: "3D 공간 꾸미기·배치 화면으로 이동합니다." });
      router.push(`/layouts/${created.layouts[0].id}?view=render`);
    } catch (caught) {
      if (copyKey && caught instanceof ApiError && caught.status >= 400 && caught.status < 500 && ![408, 425, 429].includes(caught.status)) {
        storeBookingCopy(copyKey, null);
        setUnresolved(null);
      }
      setSubmitError(caught instanceof ApiError ? caught.message : approved
        ? "예약 접수 응답을 받지 못했습니다. 같은 내용으로 다시 제출하면 접수한 예약을 확인합니다."
        : "행사를 만들지 못했습니다.");
      setBusy(false);
      pending.current = false;
    }
  }

  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });

  return (
    <div className="mn-shell mn-events">
      <AppBar current="events" />
      <main className="mn-main">
        <div className="event-index-head">
          <h1>행사 프로젝트 {events && <span>{events.length}</span>}</h1>
          <Button variant="primary" icon={<Plus className="et-ico" />} onClick={() => openBooking()}>새 행사 만들기</Button>
        </div>
        {loadError ? (
          <EmptyState tone="error" icon={<CircleAlert className="et-ico" />} title="행사 목록을 불러오지 못했습니다" text={loadError} />
        ) : events === null ? (
          <PageSkeleton rows={3} />
        ) : events.length === 0 ? (
          <Card>
            <EmptyState
              icon={<CalendarDays className="et-ico" />}
              title="아직 등록된 행사가 없습니다"
              text="승인된 3D 공간을 선택해 첫 행사를 만들고 가구 배치와 시뮬레이션을 시작해 보세요."
              action={
                <Button variant="primary" icon={<Plus className="et-ico" />} onClick={() => openBooking()}>
                  첫 행사 만들기
                </Button>
              }
            />
          </Card>
        ) : (
          <div className="event-index">
            {events.map((item) => {
              const venue = venueById.get(item.venue_id) ?? null;
              const bundle = bundleByVersion.get(item.venue_version_id) ?? null;
              const firstLayout = item.layouts[0];
              return (
                <article key={item.id} className="event-entry">
                  {firstLayout && <Link href={`/layouts/${firstLayout.id}?view=render`} className="event-thumb" aria-label={`${item.name} 3D 배치 열기`}>
                    <SpaceThumbnail venue={venue} bundle={bundle} layout={firstLayout} />
                  </Link>}
                  <div className="event-title">
                    <h2>{firstLayout ? <Link href={`/layouts/${firstLayout.id}?view=top&panel=event`}>{item.name}</Link> : item.name}</h2>
                    <p>{item.name !== item.venue_name && item.venue_name+" · "}{typeLabels.get(item.event_type) ?? item.event_type}{item.venue_tier && (item.venue_tier==="standard"?" · Standard":" · Basic")}</p>
                  </div>
                  <div className="event-when">
                    <time dateTime={item.event_date}>{item.event_date}　{String(item.starts_at).slice(0,5)}–{String(item.ends_at).slice(0,5)}</time>
                    <p>참가자 {item.expected_participants}명 · 배치안 {item.layouts.length}개</p>
                  </div>
                  <div className="event-links">
                    {firstLayout && <Link className="et-btn et-btn--primary" href={`/layouts/${firstLayout.id}?view=top&panel=event`}>행사 운영</Link>}
                    {firstLayout && <Link className="et-btn et-btn--secondary" href={`/layouts/${firstLayout.id}?view=render`}>3D 배치</Link>}
                    <details><summary>더 보기</summary>
                      <div>
                        <Link href={`/events/${item.id}/operations-plan`}>행사 운영표</Link>
                        <Link href={`/events/${item.id}/compare`}>배치안 비교</Link>
                        <Link href={`/events/${item.id}/validation`}>현장 검증</Link>
                        {options.some(v => v.id === item.venue_version_id) && <button type="button" onClick={() => openBooking(item)}>다음 예약</button>}
                        {team && <Link prefetch={false} href={`/events/${item.id}/approval`}>고객 확정 기록</Link>}
                      </div>
                    </details>
                  </div>
                </article>
              );
            })}


          </div>
        )}
      </main>

      <dialog ref={dialog} className={`mn-modal mn-booking${repeat ? " mn-booking--repeat" : ""}`} aria-labelledby="create-event-title"
        closedby={busy ? "none" : "any"}
        onCancel={event => { event.preventDefault(); closeBooking(); }}>
        {createOpen && <>
            <div className="mn-modal__head">
              <div>
                <h2 id="create-event-title" className="t-title" style={{ margin: 0 }}>
                  {repeat ? "다음 예약 만들기" : "새 행사 만들기"}
                </h2>
                <p className="et-caption et-muted" style={{ margin: "4px 0 0" }}>
                  {originalEvent ? `${originalEvent.name} · ${originalEvent.event_date} · ${originalEvent.venue_name}` : initialApproval ? "고객이 확정한 배치를 새 일정에 가져옵니다." : "승인된 공간에서 사용할 행사 일정과 시작 배치를 선택하세요."}
                </p>
              </div>
              <button type="button" disabled={busy} className="et-btn et-btn--icon" onClick={closeBooking} aria-label="닫기">
                <X className="et-ico" aria-hidden="true" />
              </button>
            </div>
            <form method="post" className="mn-modal__body et-stack" onSubmit={submit} aria-labelledby="create-event-title">
              <div className="booking-fields et-stack">
              {loadError && <p role="alert" className="et-err">{loadError}</p>}
              {previous && availableApprovals && availableApprovals.length > 0 && <BookingSourcePicker
                choices={availableApprovals} selected={approvalChoice} change={selectSource} />}
              {previous && !availableApprovals && !approvalListError && <p role="status">이 예약의 고객 확정 기록을 확인하고 있습니다.</p>}
              {previous && approvalListError && <div className="booking-source-notice"><p role="alert">{approvalListError}</p>
                <button type="button" onClick={() => setReloadSource(n => n + 1)}>확정 목록 다시 확인</button>
                {!manual && <button type="button" onClick={() => selectSource("manual")}>배치와 버전 직접 선택</button>}
              </div>}
              {approvedId && (approvalError ? <div className="booking-source-notice"><p role="alert">{approvalError}</p>
                {team ? <button type="button" onClick={() => setReloadSource(n => n + 1)}>확정안 다시 확인</button>
                  : <Link href={`/account?next=${encodeURIComponent("/events?approved=" + approvedId)}`}>팀 로그인</Link>}</div>
                : approved ? <ApprovedBookingDetails source={approved} />
                  : !loadError && <p role="status">확정한 배치와 지난 현장 기록을 여는 중…</p>)}
              {approved && events && !canUseApproval && <div className="booking-source-notice" role="status">
                <strong>이 배치의 공간 버전을 확인하세요.</strong>
                <p>{approvedVersion?.status === "draft" ? "예약을 만들려면 먼저 공간 도면을 승인하세요." : "이 배치가 사용한 공간 버전이 현재 승인 상태여야 예약을 만들 수 있습니다."}</p>
                <Link href={`/venue-versions/${approved.venue_version_id}`} target="_blank" rel="noopener">공간 도면 열기 (새 탭)</Link>
                <button type="button" onClick={async () => {
                  try { setVenues(await api.listVenues()); setSubmitError(""); }
                  catch { setSubmitError("공간 승인 상태를 확인하지 못했습니다."); }
                }}>승인 상태 다시 확인</button>
              </div>}
              {unresolved && !busy && <section className="booking-source-notice booking-pending" aria-label="접수 확인이 필요한 예약">
                <strong>접수 여부를 확인할 예약이 있습니다</strong>
                <p>{unresolved.form.name} · {unresolved.form.date} · {unresolved.form.start}–{unresolved.form.end}</p>
                <p>같은 일정으로 다시 제출하면 기존 접수 결과를 확인합니다. 이 기록을 지워도 서버에 접수된 예약은 유지됩니다.</p>
                <button type="button" onClick={() => { setForm(unresolved.form); setSubmitError(""); }}>제출했던 일정 불러오기</button>
                <button type="button" onClick={discardAttempt}>이 기록 지우고 새 예약 작성</button>
              </section>}
              {!approvedId && events && options.length === 0 && <Banner tone="warning" compact>승인된 공간이 있어야 행사를 만들 수 있습니다.</Banner>}
              {(!initialApproval || (approved && events && form.version)) && <>
              <TextInput label={repeat ? "새 예약 이름" : "행사 이름"} name="booking-name" required maxLength={200} value={form.name} onChange={set("name")} placeholder="예: 12월 송년 연회" autoFocus={!repeat} />
              {!repeat && <Select label="공간" help="승인된 공간의 도면 버전을 선택하세요." value={version}
                onChange={event => { set("version")(event); setDesignId(""); }} required>
                {options.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </Select>}
              <div className="et-insp__pair">
                <Select label="행사 유형" help={typeHelp} value={form.type} onChange={set("type")}>
                  {!typeLabels.has(form.type) && <option value={form.type}>{form.type}</option>}
                  {Array.from(typeLabels, ([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </Select>
                <TextInput label="행사 날짜" required type="date" value={form.date} onChange={set("date")} />
              </div>
              {manual && layouts.length > 0 && <Select label={previous ? "지난 예약의 배치안" : "시작 배치안"} value={designId}
                onChange={event => {
                  const id = event.target.value;
                  setDesignId(id);
                  setRevisionText(String(layouts.find(item => item.id === id)?.revision ?? ""));
                }}>
                {!previous && <option value="">빈 배치안</option>}
                {layouts.map(plan => <option key={plan.id} value={plan.id}>{plan.name}{previous ? "" : ` · r${plan.revision}`}</option>)}
              </Select>}
              {previous && manual && sourcePlan && <div className="mn-source-plan">
                <div><TextInput label="가져올 배치 버전" type="number" required min={0} max={sourcePlan.revision} step={1}
                  value={revisionText} onChange={event => setRevisionText(event.target.value)}
                  help={`최신 r${sourcePlan.revision} · 설치표에 적힌 버전도 선택할 수 있습니다.`} />
                  {sharedVersions.length > 0 && <div className="mn-issued-versions">
                    <Select label="공유 중인 버전" size="sm" value={revisionText !== "" && sharedVersions.includes(Number(revisionText)) ? revisionText : ""}
                      onChange={e => setRevisionText(e.target.value)}>
                      <option value="" disabled>버전 선택</option>
                      {sharedVersions.map(n => <option key={n} value={n}>고객 공유본 r{n}</option>)}
                    </Select></div>}
                  {sharesError && <small role="status">공유 목록을 불러오지 못했습니다. 설치표의 버전 번호를 입력하세요.</small>}
                </div>
                {validRevision && <figure><img src={api.planThumbnail({id: sourcePlan.id, revision})}
                  width={480} height={276} alt={`${previous.name} ${sourcePlan.name} r${revision} 평면`} />
                  <figcaption>{sourcePlan.name} · r{revision}</figcaption></figure>}
              </div>}
              <div className="et-insp__pair">
                <TextInput label={chosen?.start_means ?? "시작 시각"} required type="time" value={form.start} onChange={set("start")} />
                <TextInput label="종료 시각" required type="time" value={form.end} onChange={set("end")} error={timeError} />
              </div>
              <div className="et-insp__pair">
                <TextInput label="예상 참가자 (명)" type="number" required min={1} step={1}
                  value={form.participants} onChange={set("participants")} />
                <TextInput label="운영 스태프 (명)" type="number" required min={0} step={1}
                  value={form.staff} onChange={set("staff")} />
              </div>
              {originalEvent && <p className="et-caption et-muted">배치에 저장된 스태프 근무 시각도 복사됩니다. 행사 시간이 바뀌면 배치에서 근무표를 확인하세요.</p>}
              </>}
              {submitError && <p role="alert" className="et-err">{submitError}</p>}
              </div>
              <div className="mn-modal__foot">
                <Button type="button" variant="secondary" disabled={busy} onClick={closeBooking}>
                  취소
                </Button>
                <Button
                  variant="primary"
                  type="submit"
                  icon={<ArrowRight className="et-ico et-ico--sm" />}
                  loading={busy}
                  disabled={busy || (!canRetryApproval && options.length === 0) || Boolean(timeError || participantsError) || (!canUseApproval && !canRetryApproval && !manual)}
                >
                  {busy ? "만드는 중…" : repeat ? "예약 만들고 배치 열기" : "행사 만들고 3D 배치 시작"}
                </Button>
              </div>
            </form>
        </>}
      </dialog>
    </div>
  );
}
