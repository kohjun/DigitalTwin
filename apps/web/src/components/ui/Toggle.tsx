"use client";

import type { ReactNode } from "react";
import { Spinner, cx } from "@/components/ui/Button";

export function SegmentedToggle<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string; icon?: ReactNode; disabled?: boolean; loading?: boolean }[];
  label: string;
}) {
  return (
    <div className="et-seg" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className="et-seg__btn"
          aria-pressed={option.value === value}
          disabled={option.disabled}
          onClick={() => onChange(option.value)}
        >
          {option.loading ? <Spinner /> : option.icon}
          {option.label}
        </button>
      ))}
    </div>
  );
}

export type TabItem = { id: string; label: string; href?: string; mark?: "a" | "b"; dirty?: boolean; hasError?: boolean; disabled?: boolean };

/** 배치안 탭처럼 링크로 이동하는 탭도 지원합니다. renderLink가 있으면 그걸로 감쌉니다. */
export function Tabs({
  value,
  items,
  onChange,
  renderLink,
  trailing,
  label,
}: {
  value: string;
  items: TabItem[];
  onChange?: (id: string) => void;
  renderLink?: (item: TabItem, className: string, content: ReactNode) => ReactNode;
  trailing?: ReactNode;
  label: string;
}) {
  return (
    <div className="et-tabs" role="tablist" aria-label={label}>
      {items.map((item) => {
        const content = (
          <>
            {item.mark && <span className={cx("et-tab__mark", `et-tab__mark--${item.mark}`)}>{item.mark.toUpperCase()}</span>}
            {item.label}
            {item.dirty && <span className="et-tab__dot" aria-label="저장 안 된 변경" />}
          </>
        );
        if (item.href && renderLink) {
          return <span key={item.id} role="presentation" style={{ display: "contents" }}>{renderLink(item, "et-tab", content)}</span>;
        }
        return (
          <button key={item.id} type="button" role="tab" className="et-tab" aria-selected={item.id === value} disabled={item.disabled} onClick={() => onChange?.(item.id)}>
            {content}
          </button>
        );
      })}
      {trailing}
    </div>
  );
}
