"use client";

import { useEffect, useId, useState } from "react";
import type { ReactNode } from "react";
import { NumberBox } from "@/components/ui/Form";

/** 입력 중에는 문자열로 두고 포커스가 빠지거나 Enter를 누를 때 값을 확정합니다. 화살표는 ±step, Shift는 ±10step. */
export function NumberField({
  label,
  value,
  onCommit,
  min = 0.01,
  disabled,
  placeholder,
  unit,
  step = 0.1,
  size = "sm",
  inline,
}: {
  label: ReactNode;
  value: number | null | undefined;
  onCommit: (value: number | null) => void;
  min?: number;
  disabled?: boolean;
  placeholder?: string;
  unit?: string;
  step?: number;
  size?: "sm" | "md";
  /** 인스펙터 행 안에서는 라벨을 숨기고 aria-label로만 씁니다. */
  inline?: boolean;
}) {
  const id = useId();
  const [text, setText] = useState(value == null ? "" : String(value));
  useEffect(() => setText(value == null ? "" : String(value)), [value]);

  const commit = (raw = text) => {
    if (raw.trim() === "") {
      if (value != null) onCommit(null);
      return;
    }
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= min) {
      if (parsed !== value) onCommit(parsed);
    } else {
      setText(value == null ? "" : String(value));
    }
  };

  const box = (
    <NumberBox
      id={id}
      value={text}
      unit={unit}
      size={size}
      disabled={disabled}
      placeholder={placeholder}
      aria-label={inline && typeof label === "string" ? label : undefined}
      onChange={setText}
      onBlur={() => commit()}
      onKeyDown={(event) => {
        if (event.key === "Enter") (event.target as HTMLInputElement).blur();
        if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          event.preventDefault();
          const base = Number(text) || 0;
          const delta = (event.shiftKey ? 10 : 1) * step * (event.key === "ArrowUp" ? 1 : -1);
          const next = String(Math.round((base + delta) * 1000) / 1000);
          setText(next);
          commit(next);
        }
      }}
    />
  );
  if (inline) return box;
  return (
    <div className="et-field">
      <label className="et-label" htmlFor={id}>
        {label}
      </label>
      {box}
    </div>
  );
}

export function TextField({ label, value, onCommit, disabled, inline }: { label: string; value: string; onCommit: (value: string) => void; disabled?: boolean; inline?: boolean }) {
  const id = useId();
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const input = (
    <input
      id={id}
      className="et-input et-input--sm"
      value={text}
      disabled={disabled}
      aria-label={inline ? label : undefined}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => text !== value && onCommit(text)}
      onKeyDown={(event) => event.key === "Enter" && (event.target as HTMLInputElement).blur()}
    />
  );
  if (inline) return input;
  return (
    <div className="et-field">
      <label className="et-label" htmlFor={id}>
        {label}
      </label>
      {input}
    </div>
  );
}

export function SelectField<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
  inline,
}: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
  disabled?: boolean;
  inline?: boolean;
}) {
  const id = useId();
  const select = (
    <select id={id} className="et-select et-select--sm" value={value} disabled={disabled} aria-label={inline ? label : undefined} onChange={(event) => onChange(event.target.value as T)}>
      {options.map(([option, text]) => (
        <option key={option} value={option}>
          {text}
        </option>
      ))}
    </select>
  );
  if (inline) return select;
  return (
    <div className="et-field">
      <label className="et-label" htmlFor={id}>
        {label}
      </label>
      {select}
    </div>
  );
}
