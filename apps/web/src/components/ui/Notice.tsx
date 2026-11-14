"use client";

import { CircleAlert, CircleCheck, FlaskConical, Info, ShieldAlert, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { cx } from "@/components/ui/Button";

type Tone = "info" | "success" | "warning" | "danger" | "flag";

const ICONS = { info: Info, success: CircleCheck, warning: TriangleAlert, danger: CircleAlert, flag: FlaskConical };

/** 해소될 때까지 계속되는 상태만 배너로 보여 줍니다. 저장 완료·명령 실패는 토스트를 씁니다. */
export function Banner({ tone, title, children, action, compact, icon }: { tone: Tone; title?: ReactNode; children?: ReactNode; action?: ReactNode; compact?: boolean; icon?: ReactNode }) {
  const Icon = ICONS[tone];
  return (
    <div className={cx("et-banner", `et-banner--${tone}`, compact && "et-banner--compact")} role={tone === "danger" ? "alert" : undefined}>
      {icon ?? <Icon className="et-ico" aria-hidden="true" />}
      <div className="et-banner__body">
        {title && <span className="et-banner__title">{title}</span>}
        {children}
      </div>
      {action && <div className="et-banner__actions">{action}</div>}
    </div>
  );
}

export const DISCLAIMER = "시뮬레이션 추정이며 대피 및 법적 안전 검증이 아닙니다.";

/** 결과·비교 화면의 상시 고지입니다. 문구는 바꾸지 않고 닫을 수 없습니다. */
export function Disclaimer({ inline, extra }: { inline?: boolean; extra?: string }) {
  return (
    <div className={cx("et-disclaimer", inline ? "et-disclaimer--inline" : "et-disclaimer--sticky")} role="note">
      <ShieldAlert className="et-ico" aria-hidden="true" />
      <span>
        {DISCLAIMER}
        {extra && ` ${extra}`}
      </span>
    </div>
  );
}

export function EmptyState({ icon, title, text, action, tone = "default" }: { icon: ReactNode; title: ReactNode; text?: ReactNode; action?: ReactNode; tone?: "default" | "error" }) {
  return (
    <div className={cx("et-empty", tone === "error" && "et-empty--error")}>
      <div className="et-empty__ico" aria-hidden="true">
        {icon}
      </div>
      <p className="et-empty__title">{title}</p>
      {text && <p className="et-empty__text">{text}</p>}
      {action && <div className="et-empty__actions">{action}</div>}
    </div>
  );
}

export function Skeleton({ width = "100%", height = 16 }: { width?: number | string; height?: number | string }) {
  return <span className="et-skel" style={{ width, height }} aria-hidden="true" />;
}

/** 불러오는 동안 페이지 자리를 잡아 줍니다. */
export function PageSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="et-page-skel" aria-busy="true" aria-label="불러오는 중">
      <Skeleton width="40%" height={24} />
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} height={56} />
      ))}
    </div>
  );
}
