"use client";

import { ChevronDown, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen } from "lucide-react";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { IconButton, cx } from "@/components/ui/Button";

export function Card({
  title,
  meta,
  actions,
  flush,
  selected,
  children,
  className,
  id,
}: {
  title?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  flush?: boolean;
  selected?: boolean;
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <section className={cx("et-card", selected && "is-selected", className)} id={id}>
      {(title || actions) && (
        <header className="et-card__head">
          {title && <h2 className="et-card__title">{title}</h2>}
          {meta && <span className="et-card__meta">{meta}</span>}
          {actions && <div className="et-card__actions">{actions}</div>}
        </header>
      )}
      <div className={cx("et-card__body", flush && "et-card__body--flush")}>{children}</div>
    </section>
  );
}

export function SectionHeader({ eyebrow, title, meta, actions, level = 2 }: { eyebrow?: ReactNode; title: ReactNode; meta?: ReactNode; actions?: ReactNode; level?: 2 | 3 }) {
  const Heading = level === 2 ? "h2" : "h3";
  return (
    <div>
      {eyebrow && <div className="et-eyebrow">{eyebrow}</div>}
      <div className="et-sec-head">
        <Heading>{title}</Heading>
        {meta && <span className="et-sec-head__meta">{meta}</span>}
        {actions && <div className="et-sec-head__actions">{actions}</div>}
      </div>
    </div>
  );
}

function readOpen(key: string, fallback: boolean): boolean {
  try {
    const stored = window.localStorage.getItem(key);
    return stored === null ? fallback : stored === "1";
  } catch {
    return fallback;
  }
}

/** 접이식 섹션. 펼침 상태를 id별로 기억하고, forceOpen이 바뀌면 그 값으로 펼칩니다. */
export function Collapsible({
  id,
  title,
  summary,
  defaultOpen = true,
  pinned,
  forceOpen,
  icon,
  children,
}: {
  id: string;
  title: ReactNode;
  summary?: ReactNode;
  defaultOpen?: boolean;
  pinned?: boolean;
  forceOpen?: boolean;
  icon?: ReactNode;
  children: ReactNode;
}) {
  const key = `et-acc:${id}`;
  const [open, setOpen] = useState(defaultOpen);
  useEffect(() => setOpen(readOpen(key, defaultOpen)), [key, defaultOpen]);
  useEffect(() => {
    if (forceOpen) setOpen(true);
  }, [forceOpen]);
  const toggle = () => {
    setOpen((current) => {
      try {
        window.localStorage.setItem(key, current ? "0" : "1");
      } catch {
        // 저장소를 쓸 수 없으면 이번 화면에서만 기억합니다.
      }
      return !current;
    });
  };
  return (
    <section className={cx("et-acc", pinned && "et-acc--pinned")} id={`sec-${id}`}>
      <button type="button" className="et-acc__head" aria-expanded={open} onClick={toggle}>
        <ChevronDown className="et-ico et-acc__chev" aria-hidden="true" />
        {icon}
        <span>{title}</span>
        {summary && <span className="et-acc__summary">{summary}</span>}
      </button>
      <div className="et-acc__body">{children}</div>
    </section>
  );
}

export type CollapsedIcon = { icon: ReactNode; label: string; alert?: boolean; onClick: () => void };

export function SidePanel({
  side,
  title,
  collapsed,
  onToggle,
  collapsedIcons = [],
  footer,
  children,
  shortcut,
}: {
  side: "left" | "right";
  title: ReactNode;
  collapsed: boolean;
  onToggle: () => void;
  collapsedIcons?: CollapsedIcon[];
  footer?: ReactNode;
  children: ReactNode;
  shortcut?: string;
}) {
  const ToggleIcon = side === "left" ? (collapsed ? PanelLeftOpen : PanelLeftClose) : collapsed ? PanelRightOpen : PanelRightClose;
  const label = collapsed ? "패널 펼치기" : "패널 접기";
  return (
    <aside className={cx("et-panel", side === "left" && "et-panel--left", collapsed && "is-collapsed")} aria-label={typeof title === "string" ? title : undefined}>
      <div className="et-panel__head">
        {!collapsed && <span className="et-panel__title">{title}</span>}
        <span style={{ marginLeft: "auto" }}>
          <IconButton icon={<ToggleIcon className="et-ico" />} label={label} shortcut={shortcut} size="sm" onClick={onToggle} />
        </span>
      </div>
      {collapsed ? (
        <div className="et-panel__rail">
          {collapsedIcons.map((item) => (
            <IconButton
              key={item.label}
              label={item.label}
              icon={
                <span className="et-panel__rail-ico">
                  {item.icon}
                  {item.alert && <i className="et-panel__rail-dot" aria-hidden="true" />}
                </span>
              }
              onClick={item.onClick}
            />
          ))}
        </div>
      ) : (
        <>
          <div className="et-panel__scroll">{children}</div>
          {footer && <div className="et-panel__foot">{footer}</div>}
        </>
      )}
    </aside>
  );
}

/** 2열 속성 표. 행은 InspectorRow로 넣습니다. */
export function Inspector({ children }: { children: ReactNode }) {
  return <div className="et-insp">{children}</div>;
}

export function InspectorRow({ label, help, error, children }: { label: ReactNode; help?: ReactNode; error?: ReactNode; children: ReactNode }) {
  return (
    <>
      <div className="et-insp__k">
        {label}
        {help}
      </div>
      <div className="et-insp__v">{children}</div>
      {error && <div className="et-insp__err et-err">{error}</div>}
    </>
  );
}

export function KeyValue({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <dl className="et-kv">
      {rows.map(([k, v], i) => (
        <div key={i} style={{ display: "contents" }}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}
