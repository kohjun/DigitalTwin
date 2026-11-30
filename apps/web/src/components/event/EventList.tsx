"use client";

import {
  ArrowRight,
  CalendarDays,
  CircleAlert,
  Clock,
  GitCompare,
  Layers,
  Plus,
  ShieldCheck,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { useToast } from "@/components/feedback/Toast";
import { AppBar } from "@/components/ui/AppBar";
import { Button } from "@/components/ui/Button";
import { NumberBox, Select, TextInput } from "@/components/ui/Form";
import { Banner, EmptyState, PageSkeleton } from "@/components/ui/Notice";
import { Card } from "@/components/ui/Surface";
import { SpaceThumbnail } from "@/components/venue/SpaceThumbnail";
import { listBundleSummaries } from "@/components/walkthrough/source";
import type { BundleSummary } from "@/components/walkthrough/source";
import { ApiError, api } from "@/lib/api";
import type { EventOut, VenueOut } from "@/lib/api";

const TYPES = [
  ["party", "파티 · 모임"],
  ["networking", "네트워킹"],
  ["expo", "박람회 · 팝업"],
  ["seminar", "세미나 · 컨퍼런스"],
  ["festival", "대학 축제"],
  ["game", "게임 행사"],
] as const;
const TYPE_LABEL: Record<string, string> = Object.fromEntries(TYPES);

export default function EventList() {
  const router = useRouter();
  const toast = useToast();
  const [events, setEvents] = useState<EventOut[] | null>(null);
  const [venues, setVenues] = useState<VenueOut[]>([]);
  const [bundles, setBundles] = useState<BundleSummary[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ name: "", version: "", type: "party", date: "", start: "18:00", end: "22:00", participants: "60", staff: "5" });

  useEffect(() => {
    Promise.all([
      api.listEvents(),
      api.listVenues(),
      listBundleSummaries().catch(() => [] as BundleSummary[]),
    ])
      .then(([loadedEvents, loadedVenues, loadedBundles]) => {
        setEvents(loadedEvents);
        setVenues(loadedVenues);
        setBundles(loadedBundles);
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
  const timeError = form.start && form.end && form.end <= form.start ? "종료는 시작보다 늦어야 합니다" : null;
  const participantsError = form.participants && (!Number.isInteger(Number(form.participants)) || Number(form.participants) < 1) ? "1명 이상의 정수로 적으세요" : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (timeError || participantsError) return;
    setBusy(true);
    try {
      const created = await api.createEvent({
        venue_version_id: version,
        name: form.name,
        event_type: form.type,
        event_date: form.date,
        starts_at: form.start,
        ends_at: form.end,
        expected_participants: Number(form.participants),
        staff_count: Number(form.staff),
        flow_mode: "free",
      });
      toast.success(`${created.name}을(를) 만들었습니다`, { sub: "3D 공간 꾸미기·배치 화면으로 이동합니다." });
      router.push(`/layouts/${created.layouts[0].id}?view=render`);
    } catch (caught) {
      toast.error(caught instanceof ApiError ? caught.message : "행사를 만들지 못했습니다.");
      setBusy(false);
    }
  }

  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });

  return (
    <div className="mn-shell">
      <AppBar
        current="events"
        action={
          <Button size="sm" variant="primary" icon={<Plus className="et-ico et-ico--sm" />} onClick={() => setCreateOpen(true)}>
            새 행사 만들기
          </Button>
        }
      />

      <main className="mn-main">
        <div className="mn-page-head">
          <div>
            <span className="mn-eyebrow">
              <CalendarDays className="et-ico et-ico--sm" aria-hidden="true" /> 행사 배치 &amp; 시뮬레이션
            </span>
            <h1 className="t-display" style={{ margin: "6px 0 0" }}>
              행사 프로젝트
            </h1>
            <p className="et-muted" style={{ margin: "6px 0 0" }}>
              승인된 3D 공간 위에 여러 배치안을 비교하고, 군중 혼잡도 시뮬레이션과 현장 검증을 이어 갑니다.
            </p>
          </div>
          <Button size="lg" variant="primary" icon={<Plus className="et-ico" />} onClick={() => setCreateOpen(true)}>
            새 행사 만들기
          </Button>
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
                <Button variant="primary" icon={<Plus className="et-ico" />} onClick={() => setCreateOpen(true)}>
                  첫 행사 만들기
                </Button>
              }
            />
          </Card>
        ) : (
          <div className="mn-grid">
            {events.map((item) => {
              const venue = venueById.get(item.venue_id) ?? null;
              const bundle = bundleByVersion.get(item.venue_version_id) ?? null;
              const firstLayout = item.layouts[0];
              return (
                <article key={item.id} className="mn-card">
                  <Link href={`/layouts/${firstLayout.id}?view=render`} className="mn-card__media" aria-label={`${item.name} 3D 배치 열기`}>
                    <SpaceThumbnail venue={venue} bundle={bundle} />
                    <div className="mn-card__badges">
                      <span className="mn-glass-pill">{TYPE_LABEL[item.event_type] ?? item.event_type}</span>
                      {item.venue_tier && (
                        <span className="mn-glass-pill">{item.venue_tier === "standard" ? "Standard" : "Basic"}</span>
                      )}
                    </div>
                  </Link>

                  <div className="mn-card__body">
                    <div className="mn-card__title-row">
                      <Link href={`/layouts/${firstLayout.id}?view=render`} className="mn-card__title">
                        {item.name}
                      </Link>
                    </div>
                    <div className="mn-card__addr">
                      <span>{item.venue_name}</span>
                    </div>
                    <div className="mn-card__specs">
                      <span className="et-num">
                        <CalendarDays className="et-ico et-ico--sm" aria-hidden="true" /> {item.event_date}
                      </span>
                      <span className="et-num">
                        <Clock className="et-ico et-ico--sm" aria-hidden="true" /> {String(item.starts_at).slice(0, 5)}–{String(item.ends_at).slice(0, 5)}
                      </span>
                      <span className="et-num">
                        <Users className="et-ico et-ico--sm" aria-hidden="true" /> {item.expected_participants}명
                      </span>
                      <span className="et-num">
                        <Layers className="et-ico et-ico--sm" aria-hidden="true" /> 배치안 {item.layouts.length}개
                      </span>
                    </div>
                  </div>

                  <div className="mn-card__foot">
                    <Link href={`/layouts/${firstLayout.id}?view=render`} className="et-btn et-btn--primary et-btn--sm mn-card__primary">
                      <Sparkles className="et-ico et-ico--sm" aria-hidden="true" /> 3D 배치 열기
                    </Link>
                    <Link href={`/events/${item.id}/compare`} className="et-btn et-btn--secondary et-btn--sm" title="배치안 비교">
                      <GitCompare className="et-ico et-ico--sm" aria-hidden="true" /> 비교
                    </Link>
                    <Link href={`/events/${item.id}/validation`} className="et-btn et-btn--secondary et-btn--sm" title="현장 검증">
                      <ShieldCheck className="et-ico et-ico--sm" aria-hidden="true" /> 검증
                    </Link>
                  </div>
                </article>
              );
            })}

            <button type="button" className="mn-add-card" onClick={() => setCreateOpen(true)}>
              <span className="mn-add-card__ico" aria-hidden="true">
                <Plus className="et-ico" />
              </span>
              <strong>새 행사 만들기</strong>
              <span>승인된 3D 공간에 새 행사 배치안을 추가합니다</span>
            </button>
          </div>
        )}
      </main>

      {createOpen && (
        <div
          className="et-scrim"
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-event-title"
          onMouseDown={(e) => e.target === e.currentTarget && setCreateOpen(false)}
          onKeyDown={(e) => e.key === "Escape" && setCreateOpen(false)}
        >
          <div className="mn-modal">
            <div className="mn-modal__head">
              <div>
                <h2 id="create-event-title" className="t-title" style={{ margin: 0 }}>
                  새 행사 만들기
                </h2>
                <p className="et-caption et-muted" style={{ margin: "4px 0 0" }}>
                  승인된 3D 공간에 행사 일정을 등록하고 3D 가구 배치와 동선 시뮬레이션을 시작합니다.
                </p>
              </div>
              <button type="button" className="et-btn et-btn--icon" onClick={() => setCreateOpen(false)} aria-label="닫기">
                <X className="et-ico" aria-hidden="true" />
              </button>
            </div>
            <form className="mn-modal__body et-stack" onSubmit={submit}>
              {options.length === 0 && <Banner tone="warning" compact>승인된 공간이 있어야 행사를 만들 수 있습니다.</Banner>}
              <TextInput label="행사 이름" required value={form.name} onChange={set("name")} placeholder="예: 연말 브랜드 네트워킹 파티" autoFocus />
              <Select label="공간" help="3D 준비 완료(승인됨) 공간만 선택할 수 있습니다." value={version} onChange={set("version")} required>
                {options.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </Select>
              <div className="et-insp__pair">
                <Select label="행사 유형" value={form.type} onChange={set("type")}>
                  {TYPES.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </Select>
                <TextInput label="행사 날짜" required type="date" value={form.date} onChange={set("date")} />
              </div>
              <div className="et-insp__pair">
                <TextInput label="시작 시각" required type="time" value={form.start} onChange={set("start")} />
                <TextInput label="종료 시각" required type="time" value={form.end} onChange={set("end")} error={timeError} />
              </div>
              <div className="et-insp__pair">
                <div className="et-field">
                  <label className="et-label" htmlFor="event-participants">
                    예상 참가자
                  </label>
                  <NumberBox id="event-participants" unit="명" value={form.participants} invalid={Boolean(participantsError)} onChange={(v) => setForm({ ...form, participants: v })} />
                  {participantsError && <span className="et-err">{participantsError}</span>}
                </div>
                <div className="et-field">
                  <label className="et-label" htmlFor="event-staff">
                    운영 스태프
                  </label>
                  <NumberBox id="event-staff" unit="명" value={form.staff} onChange={(v) => setForm({ ...form, staff: v })} />
                </div>
              </div>
              <div className="mn-modal__foot">
                <Button type="button" variant="secondary" onClick={() => setCreateOpen(false)}>
                  취소
                </Button>
                <Button
                  variant="primary"
                  type="submit"
                  icon={<ArrowRight className="et-ico et-ico--sm" />}
                  loading={busy}
                  disabled={busy || options.length === 0 || Boolean(timeError || participantsError)}
                >
                  {busy ? "만드는 중…" : "행사 만들고 3D 배치 시작"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
