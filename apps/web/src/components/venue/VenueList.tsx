"use client";

import {
  ArrowRight,
  Box,
  Building2,
  CircleAlert,
  Coffee,
  FileUp,
  Image as ImageIcon,
  LayoutGrid,
  List,
  MapPin,
  Maximize2,
  PartyPopper,
  Plus,
  Ruler,
  Search,
  Sparkles,
  Store,
  Users,
  Video,
  X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { useToast } from "@/components/feedback/Toast";
import { AppBar } from "@/components/ui/AppBar";
import { Button, cx } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Data";
import { NumberBox, TextInput } from "@/components/ui/Form";
import { EmptyState, PageSkeleton } from "@/components/ui/Notice";
import { Card } from "@/components/ui/Surface";
import { SpaceThumbnail } from "@/components/venue/SpaceThumbnail";
import { listBundleSummaries } from "@/components/walkthrough/source";
import type { BundleSummary } from "@/components/walkthrough/source";
import { ApiError, api } from "@/lib/api";
import type { EventOut, VenueOut } from "@/lib/api";
import { fmtNum } from "@/lib/format";

const TYPES: readonly { id: string; label: string; desc: string; icon: LucideIcon }[] = [
  { id: "party_room", label: "파티룸 · 라운지", desc: "모임·파티·게임 공간", icon: PartyPopper },
  { id: "hall", label: "홀 · 강당", desc: "컨퍼런스·세미나·공연", icon: Building2 },
  { id: "exhibition", label: "전시장 · 팝업", desc: "부스·박람회·쇼룸", icon: Store },
  { id: "cafe", label: "카페 · 스튜디오", desc: "소규모 네트워킹", icon: Coffee },
  { id: "other", label: "기타 공간", desc: "야외·복합 실내", icon: Box },
];
const TYPE_LABEL: Record<string, string> = Object.fromEntries(TYPES.map((t) => [t.id, t.label]));

const TIER_LABEL: Record<string, string> = { basic: "Basic", standard: "Standard" };
const STATUS: Record<string, { label: string; tone: "success" | "neutral" | "info" }> = {
  draft: { label: "작성 중", tone: "neutral" },
  in_review: { label: "검수 중", tone: "info" },
  approved: { label: "3D 준비 완료", tone: "success" },
  superseded: { label: "이전 버전", tone: "neutral" },
};
type Filter = "all" | "approved" | "draft";
type LayoutMode = "grid" | "table";

const WORKFLOW_STEPS = [
  { num: "01", title: "도면·영상·사진 등록", desc: "PDF·DXF 도면과 내부 사진·영상을 한 곳에 업로드합니다.", icon: FileUp },
  { num: "02", title: "벽 그리기·실측 보정", desc: "실제 줄자 치수와 대조해 5cm 오차 이내로 공간을 맞춥니다.", icon: Ruler },
  { num: "03", title: "3D 공간 생성·승인", desc: "실측 기반 3D 공간과 고화질 인테리어 렌더를 연결합니다.", icon: Box },
  { num: "04", title: "3D 가구 배치·시뮬레이션", desc: "의자·테이블·GLB를 드래그 배치하고 혼잡도를 미리 검증합니다.", icon: Sparkles },
];

export default function VenueList() {
  const router = useRouter();
  const toast = useToast();
  const [venues, setVenues] = useState<VenueOut[] | null>(null);
  const [events, setEvents] = useState<EventOut[]>([]);
  const [bundles, setBundles] = useState<BundleSummary[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [layoutMode, setLayoutMode] = useState<LayoutMode>("grid");
  const [query, setQuery] = useState("");
  const [createOpen, setCreateOpen] = useState(false);

  const [name, setName] = useState("");
  const [type, setType] = useState<string>("party_room");
  const [address, setAddress] = useState("");
  const [area, setArea] = useState("");
  const [capacity, setCapacity] = useState("");
  const [busy, setBusy] = useState(false);
  const [openingId, setOpeningId] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([
      api.listVenues(),
      api.listEvents().catch(() => [] as EventOut[]),
      listBundleSummaries().catch(() => [] as BundleSummary[]),
    ])
      .then(([loadedVenues, loadedEvents, loadedBundles]) => {
        setVenues(loadedVenues);
        setEvents(loadedEvents);
        setBundles(loadedBundles);
      })
      .catch(() => setLoadError("API 서버에 연결하지 못했습니다. 서버가 실행 중인지 확인하세요."));
  }, []);

  const latestOf = (venue: VenueOut) => venue.versions[venue.versions.length - 1];

  const bundleByVersion = useMemo(() => {
    const map = new Map<string, BundleSummary>();
    for (const b of bundles) {
      if (b.venueVersionId) map.set(b.venueVersionId, b);
    }
    return map;
  }, [bundles]);

  const counts = useMemo(() => {
    const list = venues ?? [];
    return {
      all: list.length,
      approved: list.filter((v) => latestOf(v).status === "approved").length,
      draft: list.filter((v) => latestOf(v).status !== "approved").length,
    };
  }, [venues]);

  const featured = useMemo(() => {
    if (!venues || venues.length === 0) return null;
    const withBundle = venues.find((v) => bundleByVersion.has(latestOf(v).id));
    if (withBundle) return withBundle;
    return venues.find((v) => latestOf(v).status === "approved") ?? venues[0];
  }, [venues, bundleByVersion]);

  const visible = (venues ?? []).filter((venue) => {
    const status = latestOf(venue).status;
    if (filter === "approved" && status !== "approved") return false;
    if (filter === "draft" && status === "approved") return false;
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      venue.name.toLowerCase().includes(q) ||
      (venue.address ?? "").toLowerCase().includes(q) ||
      (TYPE_LABEL[venue.venue_type] ?? venue.venue_type).toLowerCase().includes(q)
    );
  });

  async function openStudio(versionId: string) {
    setOpeningId(versionId);
    try {
      const studio = await api.openStudio(versionId);
      router.push(`/layouts/${studio.layout_id}?view=render`);
    } catch (caught) {
      toast.error(caught instanceof ApiError ? caught.message : "3D 공간 꾸미기 화면을 열지 못했습니다.");
      setOpeningId(null);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const venue = await api.createVenue({
        name,
        venue_type: type,
        address,
        declared_area_m2: area ? Number(area) : null,
        declared_capacity: capacity ? Number(capacity) : null,
        floor_count: 1,
        permitted_uses: [],
      });
      toast.success(`${venue.name}을(를) 만들었습니다`, { sub: "도면·사진 입력 화면으로 이동합니다." });
      router.push(`/venue-versions/${venue.versions[0].id}`);
    } catch (caught) {
      toast.error(caught instanceof ApiError ? caught.message : "공간을 만들지 못했습니다.");
      setBusy(false);
    }
  }

  const featuredLatest = featured ? latestOf(featured) : null;
  const featuredBundle = featuredLatest ? bundleByVersion.get(featuredLatest.id) ?? null : null;

  return (
    <div className="mn-shell">
      <AppBar
        current="venues"
        action={
          <Button size="sm" variant="primary" icon={<Plus className="et-ico et-ico--sm" />} onClick={() => setCreateOpen(true)}>
            새 공간 등록
          </Button>
        }
      />

      <main className="mn-main">
        {/* Hero Section */}
        <section className="mn-hero" aria-label="스튜디오 개요">
          <div className="mn-hero__copy">
            <span className="mn-eyebrow">
              <Sparkles className="et-ico et-ico--sm" aria-hidden="true" /> AI 3D 공간 트윈 스튜디오
            </span>
            <h1 className="mn-hero__title">
              도면과 사진으로 3D 공간을 만들고
              <br />
              가구 배치부터 행사 시뮬레이션까지
            </h1>
            <p className="mn-hero__desc">
              실측 도면과 현장 사진으로 정밀한 3D 실내를 생성한 뒤, 의자·테이블·소파·커스텀 .glb 오브젝트를 검색·드래그해 배치하고 1인칭 둘러보기와 인원 혼잡도를 바로 확인하세요.
            </p>
            <div className="mn-hero__actions">
              <Button size="lg" variant="primary" icon={<Plus className="et-ico" />} onClick={() => setCreateOpen(true)}>
                새 공간 등록하기
              </Button>
              {featured && featuredLatest?.status === "approved" && (
                <Button
                  size="lg"
                  variant="secondary"
                  icon={<Sparkles className="et-ico" />}
                  loading={openingId === featuredLatest.id}
                  onClick={() => void openStudio(featuredLatest.id)}
                >
                  {featured.name} 3D 꾸미기 열기
                </Button>
              )}
            </div>
            <dl className="mn-stats">
              <div>
                <dt>등록 공간</dt>
                <dd className="et-num">{venues === null ? "–" : counts.all}</dd>
              </div>
              <div>
                <dt>3D 준비 완료</dt>
                <dd className="et-num">{venues === null ? "–" : counts.approved}</dd>
              </div>
              <div>
                <dt>진행 중인 행사</dt>
                <dd className="et-num">{venues === null ? "–" : events.length}</dd>
              </div>
            </dl>
          </div>

          {/* Featured 3D Space Preview Card */}
          <div className="mn-hero__showcase">
            {venues === null ? (
              <div className="mn-feature-card mn-feature-card--loading" aria-hidden="true" />
            ) : featured && featuredLatest ? (
              <div className="mn-feature-card">
                <SpaceThumbnail venue={featured} bundle={featuredBundle} preferHero className="mn-feature-card__thumb" />
                <div className="mn-feature-card__overlay">
                  <div className="mn-feature-card__meta">
                    <span className="mn-live-pill">
                      <span className="mn-live-dot" aria-hidden="true" /> 추천 3D 공간
                    </span>
                    {featuredLatest.fidelity_tier && (
                      <span className="mn-glass-pill">{TIER_LABEL[featuredLatest.fidelity_tier]}</span>
                    )}
                  </div>
                  <div className="mn-feature-card__foot">
                    <div>
                      <div className="mn-feature-card__name">{featured.name}</div>
                      <div className="mn-feature-card__sub">
                        {TYPE_LABEL[featured.venue_type] ?? featured.venue_type}
                        {featured.declared_area_m2 ? ` · ${fmtNum(featured.declared_area_m2)}㎡` : ""}
                        {featured.declared_capacity ? ` · 최대 ${featured.declared_capacity}명` : ""}
                      </div>
                    </div>
                    <div className="mn-feature-card__btns">
                      {featuredLatest.status === "approved" ? (
                        <Button
                          size="sm"
                          variant="primary"
                          icon={<Sparkles className="et-ico et-ico--sm" />}
                          loading={openingId === featuredLatest.id}
                          onClick={() => void openStudio(featuredLatest.id)}
                        >
                          3D 꾸미기
                        </Button>
                      ) : (
                        <Link className="et-btn et-btn--primary et-btn--sm" href={`/venue-versions/${featuredLatest.id}`}>
                          계속 등록 <ArrowRight className="et-ico et-ico--sm" aria-hidden="true" />
                        </Link>
                      )}
                      <Link className="mn-glass-btn" href={`/venue-versions/${featuredLatest.id}`}>
                        도면 · 자료
                      </Link>
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="mn-feature-card">
                <SpaceThumbnail venueType="party_room" className="mn-feature-card__thumb" />
                <div className="mn-feature-card__overlay">
                  <div className="mn-feature-card__foot">
                    <div>
                      <div className="mn-feature-card__name">첫 3D 공간을 만들어 보세요</div>
                      <div className="mn-feature-card__sub">도면·사진만 올리면 3D 배치와 동선 검증이 시작됩니다</div>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </section>

        {/* 4-Step Visual Workflow Strip */}
        <section className="mn-flow" aria-label="이용 흐름">
          {WORKFLOW_STEPS.map((s) => {
            const Icon = s.icon;
            return (
              <div key={s.num} className="mn-flow__item">
                <div className="mn-flow__head">
                  <span className="mn-flow__ico" aria-hidden="true">
                    <Icon className="et-ico et-ico--sm" />
                  </span>
                  <span className="mn-flow__num">{s.num}</span>
                  <strong>{s.title}</strong>
                </div>
                <p>{s.desc}</p>
              </div>
            );
          })}
        </section>

        {/* Space Library Section */}
        <section className="mn-section" aria-label="내 공간 목록">
          <div className="mn-sec-bar">
            <div className="mn-sec-bar__left">
              <h2 className="t-title" style={{ margin: 0 }}>
                내 공간 라이브러리
              </h2>
              <div className="mn-pills" role="tablist" aria-label="상태 필터">
                {(
                  [
                    ["all", "전체"],
                    ["approved", "3D 준비 완료"],
                    ["draft", "작성 중"],
                  ] as const
                ).map(([value, text]) => (
                  <button
                    key={value}
                    type="button"
                    role="tab"
                    aria-selected={filter === value}
                    className={cx("mn-pill", filter === value && "is-active")}
                    onClick={() => setFilter(value)}
                  >
                    {text} <span className="et-num">{counts[value]}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="mn-sec-bar__right">
              <div className="mn-search">
                <Search className="et-ico et-ico--sm" aria-hidden="true" />
                <input
                  className="et-input et-input--sm"
                  placeholder="공간 이름·주소·유형 검색…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label="공간 찾기"
                />
                {query && (
                  <button type="button" className="ed-search__clear" onClick={() => setQuery("")} aria-label="검색어 지우기">
                    <X className="et-ico et-ico--sm" aria-hidden="true" />
                  </button>
                )}
              </div>
              <div className="et-seg" role="group" aria-label="보기 방식">
                <button
                  type="button"
                  className="et-seg__btn"
                  aria-pressed={layoutMode === "grid"}
                  onClick={() => setLayoutMode("grid")}
                  title="카드 보기"
                >
                  <LayoutGrid className="et-ico et-ico--sm" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="et-seg__btn"
                  aria-pressed={layoutMode === "table"}
                  onClick={() => setLayoutMode("table")}
                  title="목록 보기"
                >
                  <List className="et-ico et-ico--sm" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>

          {loadError ? (
            <EmptyState tone="error" icon={<CircleAlert className="et-ico" />} title="공간 목록을 불러오지 못했습니다" text={loadError} />
          ) : venues === null ? (
            <PageSkeleton rows={3} />
          ) : venues.length === 0 ? (
            <Card>
              <EmptyState
                icon={<Building2 className="et-ico" />}
                title="아직 등록된 공간이 없습니다"
                text="첫 공간을 등록하고 도면과 사진을 올려 3D 공간 꾸미기를 시작해 보세요."
                action={
                  <Button variant="primary" icon={<Plus className="et-ico" />} onClick={() => setCreateOpen(true)}>
                    첫 공간 등록하기
                  </Button>
                }
              />
            </Card>
          ) : layoutMode === "grid" ? (
            <div className="mn-grid">
              {visible.map((venue) => {
                const latest = latestOf(venue);
                const status = STATUS[latest.status] ?? { label: latest.status, tone: "neutral" as const };
                const bundle = bundleByVersion.get(latest.id) ?? null;
                const photoCount = venue.assets.filter((a) => a.kind === "photo_ref").length;
                const videoCount = venue.assets.filter((a) => a.kind.startsWith("video_")).length;
                const planCount = venue.assets.filter((a) => a.kind === "floor_plan").length;
                const isApproved = latest.status === "approved";

                return (
                  <article key={venue.id} className="mn-card">
                    <Link
                      href={isApproved ? `/venue-versions/${latest.id}` : `/venue-versions/${latest.id}`}
                      className="mn-card__media"
                      aria-label={`${venue.name} 상세 보기`}
                    >
                      <SpaceThumbnail venue={venue} bundle={bundle} />
                      <div className="mn-card__badges">
                        <span className={cx("mn-status-pill", isApproved ? "is-ready" : "is-draft")}>
                          <span className="mn-status-dot" aria-hidden="true" />
                          {status.label}
                        </span>
                        {latest.fidelity_tier && (
                          <span className="mn-glass-pill">{TIER_LABEL[latest.fidelity_tier]}</span>
                        )}
                      </div>
                      {(planCount > 0 || photoCount > 0 || videoCount > 0) && (
                        <div className="mn-card__assets">
                          {planCount > 0 && <span>도면 {planCount}</span>}
                          {photoCount > 0 && (
                            <span>
                              <ImageIcon className="et-ico et-ico--sm" aria-hidden="true" /> {photoCount}
                            </span>
                          )}
                          {videoCount > 0 && (
                            <span>
                              <Video className="et-ico et-ico--sm" aria-hidden="true" /> {videoCount}
                            </span>
                          )}
                        </div>
                      )}
                    </Link>

                    <div className="mn-card__body">
                      <div className="mn-card__title-row">
                        <Link href={`/venue-versions/${latest.id}`} className="mn-card__title">
                          {venue.name}
                        </Link>
                        <span className="mn-card__ver et-num">v{latest.number}</span>
                      </div>
                      {venue.address && (
                        <div className="mn-card__addr">
                          <MapPin className="et-ico et-ico--sm" aria-hidden="true" />
                          <span>{venue.address}</span>
                        </div>
                      )}
                      <div className="mn-card__specs">
                        <span>{TYPE_LABEL[venue.venue_type] ?? venue.venue_type}</span>
                        {venue.declared_area_m2 && (
                          <span className="et-num">
                            <Maximize2 className="et-ico et-ico--sm" aria-hidden="true" /> {fmtNum(venue.declared_area_m2)}㎡
                          </span>
                        )}
                        {venue.declared_capacity && (
                          <span className="et-num">
                            <Users className="et-ico et-ico--sm" aria-hidden="true" /> 최대 {venue.declared_capacity}명
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="mn-card__foot">
                      {isApproved ? (
                        <>
                          <Button
                            size="sm"
                            variant="primary"
                            className="mn-card__primary"
                            icon={<Sparkles className="et-ico et-ico--sm" />}
                            loading={openingId === latest.id}
                            onClick={() => void openStudio(latest.id)}
                          >
                            3D 꾸미기 · 배치
                          </Button>
                          <Link className="et-btn et-btn--secondary et-btn--sm" href={`/venue-versions/${latest.id}`}>
                            도면 · 검수
                          </Link>
                        </>
                      ) : (
                        <Link className="et-btn et-btn--primary et-btn--sm mn-card__primary" href={`/venue-versions/${latest.id}`}>
                          도면·실측 이어서 등록 <ArrowRight className="et-ico et-ico--sm" aria-hidden="true" />
                        </Link>
                      )}
                    </div>
                  </article>
                );
              })}

              {/* Quick-add dashed card */}
              <button type="button" className="mn-add-card" onClick={() => setCreateOpen(true)}>
                <span className="mn-add-card__ico" aria-hidden="true">
                  <Plus className="et-ico" />
                </span>
                <strong>새 공간 등록하기</strong>
                <span>도면·영상·사진을 올려 3D 공간을 만듭니다</span>
              </button>
            </div>
          ) : (
            <Card flush>
              <div className="et-table-wrap rs-flush">
                <table className="et-table">
                  <thead>
                    <tr>
                      <th>공간</th>
                      <th>유형</th>
                      <th className="n">면적</th>
                      <th>등급</th>
                      <th>상태</th>
                      <th className="n">버전</th>
                      <th>작업</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((venue) => {
                      const latest = latestOf(venue);
                      const status = STATUS[latest.status] ?? { label: latest.status, tone: "neutral" as const };
                      return (
                        <tr key={venue.id}>
                          <td>
                            <Link className="et-link" href={`/venue-versions/${latest.id}`}>
                              {venue.name}
                            </Link>
                            {venue.address && <div className="et-caption et-muted">{venue.address}</div>}
                          </td>
                          <td>{TYPE_LABEL[venue.venue_type] ?? venue.venue_type}</td>
                          <td className="n">{venue.declared_area_m2 ? `${fmtNum(venue.declared_area_m2)}㎡` : "–"}</td>
                          <td>{latest.fidelity_tier ? <Badge tone="info">{TIER_LABEL[latest.fidelity_tier]}</Badge> : <span className="et-muted">–</span>}</td>
                          <td>
                            <Badge tone={status.tone}>{status.label}</Badge>
                          </td>
                          <td className="n">v{latest.number}</td>
                          <td>
                            {latest.status === "approved" ? (
                              <Button
                                size="sm"
                                variant="primary"
                                icon={<Sparkles className="et-ico et-ico--sm" />}
                                loading={openingId === latest.id}
                                onClick={() => void openStudio(latest.id)}
                              >
                                3D 꾸미기
                              </Button>
                            ) : (
                              <Link className="et-btn et-btn--secondary et-btn--sm" href={`/venue-versions/${latest.id}`}>
                                계속 등록
                              </Link>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                    {visible.length === 0 && (
                      <tr>
                        <td colSpan={7} className="et-table-empty">
                          조건에 맞는 공간이 없습니다.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </section>
      </main>

      {/* New Space Modal Dialog */}
      {createOpen && (
        <div
          className="et-scrim"
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-venue-title"
          onMouseDown={(e) => e.target === e.currentTarget && setCreateOpen(false)}
          onKeyDown={(e) => e.key === "Escape" && setCreateOpen(false)}
        >
          <div className="mn-modal">
            <div className="mn-modal__head">
              <div>
                <h2 id="create-venue-title" className="t-title" style={{ margin: 0 }}>
                  새 3D 공간 등록
                </h2>
                <p className="et-caption et-muted" style={{ margin: "4px 0 0" }}>
                  기본 정보를 입력한 뒤 도면·영상·사진을 올려 3D 공간을 생성합니다.
                </p>
              </div>
              <button type="button" className="et-btn et-btn--icon" onClick={() => setCreateOpen(false)} aria-label="닫기">
                <X className="et-ico" aria-hidden="true" />
              </button>
            </div>
            <form className="mn-modal__body et-stack" onSubmit={submit}>
              <TextInput label="공간 이름" required value={name} onChange={(e) => setName(e.target.value)} placeholder="예: 성수 팝업 라운지, 강남 파티룸" autoFocus />

              <div className="et-field">
                <span className="et-label">공간 유형</span>
                <div className="mn-type-grid" role="radiogroup" aria-label="공간 유형">
                  {TYPES.map((item) => {
                    const Icon = item.icon;
                    const active = type === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        className={cx("mn-type-card", active && "is-active")}
                        onClick={() => setType(item.id)}
                      >
                        <Icon className="et-ico et-ico--sm" aria-hidden="true" />
                        <strong>{item.label}</strong>
                        <small>{item.desc}</small>
                      </button>
                    );
                  })}
                </div>
              </div>

              <TextInput label="주소 (선택)" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="서울시 OO구 OO로" />

              <div className="et-insp__pair">
                <div className="et-field">
                  <label className="et-label" htmlFor="venue-area">
                    대략적인 면적
                  </label>
                  <NumberBox id="venue-area" unit="㎡" value={area} onChange={setArea} placeholder="240" />
                </div>
                <div className="et-field">
                  <label className="et-label" htmlFor="venue-capacity">
                    공칭 수용 인원
                  </label>
                  <NumberBox id="venue-capacity" unit="명" value={capacity} onChange={setCapacity} placeholder="60" />
                </div>
              </div>

              <div className="mn-modal__foot">
                <Button type="button" variant="secondary" onClick={() => setCreateOpen(false)}>
                  취소
                </Button>
                <Button variant="primary" type="submit" icon={<ArrowRight className="et-ico et-ico--sm" />} loading={busy} disabled={!name.trim()}>
                  {busy ? "생성 중…" : "만들고 도면 입력하기"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
