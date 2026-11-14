"use client";

import Link from "next/link";
import type { ButtonHTMLAttributes, ComponentProps, ReactNode } from "react";
import { Tooltip } from "@/components/feedback/Tooltip";

type Size = "sm" | "md" | "lg";
type Variant = "primary" | "secondary" | "danger" | "ghost";

export function cx(...names: (string | false | null | undefined)[]): string {
  return names.filter(Boolean).join(" ");
}

export function Spinner() {
  return <span className="et-spinner" aria-hidden="true" />;
}

type ButtonProps = Omit<ComponentProps<"button">, "type"> & {
  variant?: Variant;
  size?: Size;
  icon?: ReactNode;
  loading?: boolean;
  type?: "button" | "submit";
};

/** 진행형 글자("실행 중 12/20")는 호출하는 쪽이 children으로 넘깁니다. */
export function Button({ variant = "secondary", size = "md", icon, loading, disabled, className, children, type = "button", ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      className={cx("et-btn", `et-btn--${variant}`, size !== "md" && `et-btn--${size}`, className)}
      disabled={disabled}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <Spinner /> : icon}
      {children}
    </button>
  );
}

/** 아이콘만 있는 버튼은 이름을 aria-label과 툴팁으로 함께 보여 줍니다. */
export function IconButton({
  icon,
  label,
  shortcut,
  size = "md",
  className,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "children"> & { icon: ReactNode; label: string; shortcut?: string; size?: "sm" | "md" }) {
  return (
    <Tooltip content={shortcut ? `${label} (${shortcut})` : label}>
      <button type="button" className={cx("et-btn", "et-btn--icon", size === "sm" && "et-btn--sm", className)} aria-label={label} {...rest}>
        {icon}
      </button>
    </Tooltip>
  );
}

export function LinkButton({
  href,
  onClick,
  children,
  disabled,
  className,
}: {
  href?: string;
  onClick?: () => void;
  children: ReactNode;
  disabled?: boolean;
  className?: string;
}) {
  if (href && !disabled) {
    return (
      <Link href={href} className={cx("et-link", className)}>
        {children}
      </Link>
    );
  }
  return (
    <button type="button" className={cx("et-link", className)} onClick={onClick} disabled={disabled}>
      {children}
    </button>
  );
}

/** 페이지 이동을 버튼 모양으로 보여 줄 때 씁니다. */
export function ButtonLink({ href, variant = "secondary", size = "md", icon, children }: { href: string; variant?: Variant; size?: Size; icon?: ReactNode; children: ReactNode }) {
  return (
    <Link href={href} className={cx("et-btn", `et-btn--${variant}`, size !== "md" && `et-btn--${size}`)} style={{ textDecoration: "none" }}>
      {icon}
      {children}
    </Link>
  );
}
