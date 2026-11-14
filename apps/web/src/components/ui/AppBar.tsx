"use client";

import { Building2, CalendarDays, PlayCircle } from "lucide-react";
import Link from "next/link";

/** 목록 화면의 앱 상단 바: 앱 이름 + 공간/행사 탭. */
export function AppBar({ current }: { current: "venues" | "events" }) {
  return (
    <header className="et-topbar">
      <Link href="/" className="ap-brand">
        AI Event Digital Twin
      </Link>
      <div className="et-vsep" />
      <nav className="et-tabs" aria-label="주 메뉴">
        <Link href="/" className="et-tab" aria-selected={current === "venues"} aria-current={current === "venues" ? "page" : undefined}>
          <Building2 className="et-ico et-ico--sm" aria-hidden="true" /> 공간
        </Link>
        <Link href="/events" className="et-tab" aria-selected={current === "events"} aria-current={current === "events" ? "page" : undefined}>
          <CalendarDays className="et-ico et-ico--sm" aria-hidden="true" /> 행사
        </Link>
      </nav>
      <span className="ed-spacer" />
      <Link href="/playback" className="et-link et-caption">
        <PlayCircle className="et-ico et-ico--sm" aria-hidden="true" /> 샘플 시뮬레이션 재생
      </Link>
    </header>
  );
}
