"use client";

import { Building2, CalendarDays, Cuboid, PlayCircle } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

/** 목록·대시보드 화면의 모던 글래스 상단 내비게이션 바 */
export function AppBar({ current, action }: { current: "venues" | "events"; action?: ReactNode }) {
  return (
    <header className="mn-appbar">
      <div className="mn-appbar__inner">
        <Link href="/" className="mn-brand">
          <span className="mn-brand__mark" aria-hidden="true">
            <Cuboid className="et-ico" />
          </span>
          <span className="mn-brand__text">
            <strong>Event Twin</strong>
            <span className="mn-brand__pill">3D Studio</span>
          </span>
        </Link>

        <nav className="mn-nav" aria-label="주 메뉴">
          <Link
            href="/"
            className="mn-nav__item"
            aria-current={current === "venues" ? "page" : undefined}
          >
            <Building2 className="et-ico et-ico--sm" aria-hidden="true" /> 공간 스튜디오
          </Link>
          <Link
            href="/events"
            className="mn-nav__item"
            aria-current={current === "events" ? "page" : undefined}
          >
            <CalendarDays className="et-ico et-ico--sm" aria-hidden="true" /> 행사 · 시뮬레이션
          </Link>
        </nav>

        <div className="mn-appbar__right">
          <Link href="/playback" className="mn-ghost-pill">
            <PlayCircle className="et-ico et-ico--sm" aria-hidden="true" /> 시뮬레이션 데모
          </Link>
          {action}
        </div>
      </div>
    </header>
  );
}
