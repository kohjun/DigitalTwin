"use client";

import { Building2, CircleAlert, Plus, Search } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { useToast } from "@/components/feedback/Toast";
import { AppBar } from "@/components/ui/AppBar";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Data";
import { NumberBox, Select, TextInput } from "@/components/ui/Form";
import { EmptyState, PageSkeleton } from "@/components/ui/Notice";
import { Card } from "@/components/ui/Surface";
import { ApiError, api } from "@/lib/api";
import type { VenueOut } from "@/lib/api";
import { fmtNum } from "@/lib/format";

const TYPES = [
  ["hall", "홀·강당"],
  ["party_room", "파티룸"],
  ["cafe", "카페"],
  ["exhibition", "전시장"],
  ["other", "기타"],
] as const;
const TYPE_LABEL: Record<string, string> = Object.fromEntries(TYPES);

const TIER_LABEL: Record<string, string> = { basic: "Basic", standard: "Standard" };
const STATUS: Record<string, { label: string; tone: "success" | "neutral" | "info" }> = {
  draft: { label: "작성 중", tone: "neutral" },
  in_review: { label: "검수 중", tone: "info" },
  approved: { label: "승인됨", tone: "success" },
  superseded: { label: "이전 버전", tone: "neutral" },
};
type Filter = "all" | "approved" | "draft";

export default function VenueList() {
  const router = useRouter();
  const toast = useToast();
  const [venues, setVenues] = useState<VenueOut[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [name, setName] = useState("");
  const [type, setType] = useState<string>("hall");
  const [address, setAddress] = useState("");
  const [area, setArea] = useState("");
  const [capacity, setCapacity] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .listVenues()
      .then(setVenues)
      .catch(() => setLoadError("API 서버에 연결하지 못했습니다. 서버가 실행 중인지 확인하세요."));
  }, []);

  const latestOf = (venue: VenueOut) => venue.versions[venue.versions.length - 1];
  const counts = useMemo(() => {
    const list = venues ?? [];
    return {
      all: list.length,
      approved: list.filter((v) => latestOf(v).status === "approved").length,
      draft: list.filter((v) => latestOf(v).status !== "approved").length,
    };
  }, [venues]);
  const visible = (venues ?? []).filter((venue) => {
    const status = latestOf(venue).status;
    if (filter === "approved" && status !== "approved") return false;
    if (filter === "draft" && status === "approved") return false;
    return !query.trim() || venue.name.includes(query.trim()) || (venue.address ?? "").includes(query.trim());
  });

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
      toast.success(`${venue.name}을(를) 만들었습니다`, { sub: "도면 입력 화면으로 이동합니다." });
      router.push(`/venue-versions/${venue.versions[0].id}`);
    } catch (caught) {
      toast.error(caught instanceof ApiError ? caught.message : "공간을 만들지 못했습니다.");
      setBusy(false);
    }
  }

  return (
    <div className="rs-shell">
      <AppBar current="venues" />
      <main className="ap-main">
        <div className="ap-head">
          <div>
            <h1 className="t-display" style={{ margin: 0 }}>
              공간
            </h1>
            <p className="et-muted" style={{ margin: "4px 0 0" }}>
              실측 기반으로 등록한 행사 공간입니다. 승인된 공간에서만 행사를 만들 수 있습니다.
            </p>
          </div>
        </div>
        {loadError && <EmptyState tone="error" icon={<CircleAlert className="et-ico" />} title="공간 목록을 불러오지 못했습니다" text={loadError} />}
        {!loadError && (
          <div className="ap-grid">
            <div className="et-stack">
              <div className="ap-filters">
                {(
                  [
                    ["all", "전체"],
                    ["approved", "승인됨"],
                    ["draft", "작성 중"],
                  ] as const
                ).map(([value, text]) => (
                  <button key={value} type="button" className="et-chip" aria-pressed={filter === value} onClick={() => setFilter(value)}>
                    {text} <span className="et-num et-muted">{counts[value]}</span>
                  </button>
                ))}
                <div className="ed-search ap-search">
                  <Search className="et-ico et-ico--sm" aria-hidden="true" />
                  <input className="et-input et-input--sm" placeholder="이름·주소 찾기" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="공간 찾기" />
                </div>
              </div>
              {venues === null ? (
                <PageSkeleton rows={3} />
              ) : venues.length === 0 ? (
                <Card>
                  <EmptyState icon={<Building2 className="et-ico" />} title="아직 등록된 공간이 없습니다" text="오른쪽 폼에서 첫 공간을 만들고 도면과 실측 치수를 입력하세요." />
                </Card>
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
                          <th>주소</th>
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
                              </td>
                              <td>{TYPE_LABEL[venue.venue_type] ?? venue.venue_type}</td>
                              <td className="n">{venue.declared_area_m2 ? `${fmtNum(venue.declared_area_m2)}㎡` : "–"}</td>
                              <td>{latest.fidelity_tier ? <Badge tone="info">{TIER_LABEL[latest.fidelity_tier]}</Badge> : <span className="et-muted">–</span>}</td>
                              <td>
                                <Badge tone={status.tone}>{status.label}</Badge>
                              </td>
                              <td className="n">v{latest.number}</td>
                              <td className="et-muted">{venue.address || "–"}</td>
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
            </div>

            <Card title="새 공간 등록">
              <form className="et-stack" onSubmit={submit}>
                <TextInput label="공간 이름" required value={name} onChange={(e) => setName(e.target.value)} placeholder="OO 컨벤션홀" />
                <Select label="공간 유형" value={type} onChange={(e) => setType(e.target.value)}>
                  {TYPES.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </Select>
                <TextInput label="주소" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="서울시 OO구" />
                <div className="et-insp__pair">
                  <div className="et-field">
                    <label className="et-label" htmlFor="venue-area">
                      면적
                    </label>
                    <NumberBox id="venue-area" unit="㎡" value={area} onChange={setArea} />
                  </div>
                  <div className="et-field">
                    <label className="et-label" htmlFor="venue-capacity">
                      공칭 수용 인원
                    </label>
                    <NumberBox id="venue-capacity" unit="명" value={capacity} onChange={setCapacity} />
                  </div>
                </div>
                <Button variant="primary" type="submit" icon={<Plus className="et-ico" />} loading={busy} disabled={!name.trim()}>
                  {busy ? "만드는 중" : "만들고 도면 입력하기"}
                </Button>
              </form>
            </Card>
          </div>
        )}
      </main>
    </div>
  );
}
