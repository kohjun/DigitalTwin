"use client";

import { SITE_NAME } from "@/lib/brand";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, type EventOut, type LayoutBrief, type VenueOut } from "@/lib/api";
import "@/components/venue/design-comparison.css";
import { RecentReviews } from "./DesignReview";

export default function ViewerLibrary({ versionId }: { versionId?: string }) {
  const [venues, setVenues] = useState<VenueOut[]>([]);
  const [events, setEvents] = useState<EventOut[]>([]);
  const [version, setVersion] = useState("");
  const [layouts, setLayouts] = useState<LayoutBrief[] | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    Promise.all([api.listVenues(), api.listEvents()]).then(([spaces, operations]) => {
      if (!active) return;
      setVenues(spaces); setEvents(operations); setLoaded(true);
      setVersion(versionId ?? spaces[0]?.versions.at(-1)?.id ?? "");
    }).catch((e: Error) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [versionId]);
  useEffect(() => {
    if (!version) return;
    let active = true;
    setLayouts(null);
    api.listDesignLayouts(version).then((value) => { if (active) setLayouts(value); })
      .catch((e: Error) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [version]);
  const items = [...(layouts ?? []).map((l) => ({ ...l, project: "공간 설계", bookingId: null })),
    ...events.filter((e) => e.venue_version_id === version).flatMap((e) => e.layouts.map((l, i) => ({ ...l, project: e.name, bookingId: i === 0 ? e.id : null })))];
  return <main className="design-compare"><header><Link href="/">{SITE_NAME}</Link><Link href="/account">워크스페이스 설정</Link></header>
    <h1>공간 열람</h1><p>팀에서 만든 배치안의 도면과 설치 자료를 확인하세요.</p>
    <RecentReviews />
    {error && <p role="alert">{error}</p>}
    {loaded && !venues.length && <p>이 워크스페이스에 등록된 공간이 없습니다.</p>}
    {!!venues.length && <label>공간과 버전 <select value={version} onChange={(e) => setVersion(e.target.value)}>
      {venues.flatMap((v) => v.versions.map((entry) => <option key={entry.id} value={entry.id}>{v.name} · v{entry.number}</option>))}
    </select></label>}
    {version && layouts && (items.length ? <div className="design-sheets">{items.map((item) =>
      <article className="design-sheet" key={item.id}><small>{item.project}</small><h2>{item.name} <small>r{item.revision}</small></h2>
        <p>배치 물품 {item.object_count}개</p><Link href={`/layouts/${item.id}/compare`}>도면·설치 자료 열기</Link>
        {item.bookingId && <p><Link prefetch={false} href={`/events/${item.bookingId}/operations-plan`}>행사 운영표</Link>
          {" · "}<Link prefetch={false} href={`/events/${item.bookingId}/approval`}>고객 확정 기록</Link></p>}</article>)}</div>
      : <p>선택한 공간에는 아직 배치안이 없습니다.</p>)}
    {!error && (!loaded || (version && !layouts)) && <p role="status">배치 목록을 여는 중…</p>}
  </main>;
}
