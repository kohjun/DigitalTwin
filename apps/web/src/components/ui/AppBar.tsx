"use client";

import { SITE_NAME } from "@/lib/brand";
import { Building2, CalendarDays, Cuboid, Settings } from "lucide-react";
import Link from "next/link";
import { useContext, type ReactNode } from "react";
import { WorkspaceName } from "../workspace/WorkspaceGate";

/** 공간과 행사 목록에 공통으로 쓰는 상단 메뉴 */
export function AppBar({ current, action }: { current: "venues" | "events"; action?: ReactNode }) {
  const workspace = useContext(WorkspaceName);
  return (
    <header className="mn-appbar">
      <div className="mn-appbar__inner">
        <Link href="/" className="mn-brand">
          <span className="mn-brand__mark" aria-hidden="true">
            <Cuboid className="et-ico" />
          </span>
          <span className="mn-brand__text">
            <strong>{SITE_NAME}</strong>
            {workspace && <small className="mn-mobile-team" title={workspace}>{workspace}</small>}
          </span>
        </Link>

        <nav className="mn-nav" aria-label="주 메뉴">
          <Link
            href="/spaces"
            aria-label="공간 스튜디오"
            className="mn-nav__item"
            aria-current={current === "venues" ? "page" : undefined}
          >
            <Building2 className="et-ico et-ico--sm" aria-hidden="true" /> 공간
          </Link>
          <Link
            href="/events"
            aria-label="행사 · 시뮬레이션"
            className="mn-nav__item"
            aria-current={current === "events" ? "page" : undefined}
          >
            <CalendarDays className="et-ico et-ico--sm" aria-hidden="true" /> 행사
          </Link>
        </nav>

        <div className="mn-appbar__right">
          <Link href="/account" className="mn-ghost-pill project-account" aria-label="워크스페이스 설정" title={workspace || "워크스페이스 설정"}>
            <Settings className="et-ico et-ico--sm" aria-hidden="true" /><span>{workspace || "설정"}</span>
          </Link>
          {action}
        </div>
      </div>
    </header>
  );
}
