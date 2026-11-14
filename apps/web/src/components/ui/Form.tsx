"use client";

import { AlertCircle } from "lucide-react";
import { useId } from "react";
import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";
import { cx } from "@/components/ui/Button";

export function FieldError({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <span className="et-err" id={id}>
      <AlertCircle className="et-ico et-ico--sm" aria-hidden="true" />
      {children}
    </span>
  );
}

/** 라벨, 도움말, 오류를 한 묶음으로 그립니다. 오류가 있으면 컨트롤과 aria-describedby로 이어 줍니다. */
export function Field({
  label,
  help,
  error,
  children,
  htmlFor,
}: {
  label?: ReactNode;
  help?: ReactNode;
  error?: ReactNode;
  children: (ids: { describedBy?: string; invalid: boolean }) => ReactNode;
  htmlFor?: string;
}) {
  const id = useId();
  const helpId = help ? `${id}-help` : undefined;
  const errorId = error ? `${id}-err` : undefined;
  const describedBy = [helpId, errorId].filter(Boolean).join(" ") || undefined;
  return (
    <div className="et-field">
      {label && (
        <label className="et-label" htmlFor={htmlFor}>
          {label}
        </label>
      )}
      {children({ describedBy, invalid: Boolean(error) })}
      {help && !error && (
        <span className="et-help" id={helpId}>
          {help}
        </span>
      )}
      {error && <FieldError id={errorId}>{error}</FieldError>}
    </div>
  );
}

export function TextInput({ label, help, error, size = "md", className, id, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, "size"> & { label?: ReactNode; help?: ReactNode; error?: ReactNode; size?: "sm" | "md" }) {
  const auto = useId();
  const inputId = id ?? auto;
  return (
    <Field label={label} help={help} error={error} htmlFor={inputId}>
      {({ describedBy, invalid }) => (
        <input id={inputId} className={cx("et-input", size === "sm" && "et-input--sm", className)} aria-invalid={invalid || undefined} aria-describedby={describedBy} {...rest} />
      )}
    </Field>
  );
}

export function Select({
  label,
  help,
  error,
  size = "md",
  className,
  id,
  children,
  ...rest
}: Omit<SelectHTMLAttributes<HTMLSelectElement>, "size"> & { label?: ReactNode; help?: ReactNode; error?: ReactNode; size?: "sm" | "md" }) {
  const auto = useId();
  const selectId = id ?? auto;
  return (
    <Field label={label} help={help} error={error} htmlFor={selectId}>
      {({ describedBy, invalid }) => (
        <select id={selectId} className={cx("et-select", size === "sm" && "et-select--sm", className)} aria-invalid={invalid || undefined} aria-describedby={describedBy} {...rest}>
          {children}
        </select>
      )}
    </Field>
  );
}

export function Textarea({ label, help, error, className, id, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement> & { label?: ReactNode; help?: ReactNode; error?: ReactNode }) {
  const auto = useId();
  const areaId = id ?? auto;
  return (
    <Field label={label} help={help} error={error} htmlFor={areaId}>
      {({ describedBy, invalid }) => (
        <textarea
          id={areaId}
          className={cx("et-textarea", className)}
          style={{ height: "auto", padding: "6px 12px" }}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          {...rest}
        />
      )}
    </Field>
  );
}

export type LineIssue = { line: number; message: string };

/**
 * 줄 단위 입력. 줄 번호 거터를 두고, 오류 줄은 거터와 줄 배경으로 표시합니다.
 * 입력은 그대로 textarea가 받고, 오류 표시만 아래 목록으로 보여 줍니다.
 */
export function LineTextarea({
  label,
  format,
  value,
  onChange,
  errors = [],
  rows = 6,
  placeholder,
  help,
}: {
  label: string;
  format?: string;
  value: string;
  onChange: (value: string) => void;
  errors?: LineIssue[];
  rows?: number;
  placeholder?: string;
  help?: ReactNode;
}) {
  const id = useId();
  const lines = Math.max(rows, value.split("\n").length);
  const bad = new Set(errors.map((e) => e.line));
  return (
    <div className="et-field">
      <label className="et-label" htmlFor={id}>
        {label}
        {format && <span className="et-help">{format}</span>}
      </label>
      <div className={cx("et-lines", errors.length > 0 && "is-invalid")}>
        <div className="et-lines__gutter" aria-hidden="true">
          {Array.from({ length: lines }, (_, i) => (
            <span key={i} className={bad.has(i + 1) ? "is-err" : undefined}>
              {i + 1}
            </span>
          ))}
        </div>
        <textarea
          id={id}
          className="et-lines__input"
          rows={lines}
          value={value}
          placeholder={placeholder}
          spellCheck={false}
          aria-invalid={errors.length > 0 || undefined}
          aria-describedby={errors.length ? `${id}-errs` : undefined}
          onChange={(event) => onChange(event.target.value)}
        />
        {errors.length > 0 && (
          <div className="et-lines__errs" id={`${id}-errs`} role="alert">
            {errors.map((e) => (
              <div key={`${e.line}-${e.message}`}>
                {e.line}번째 줄: {e.message}
              </div>
            ))}
          </div>
        )}
      </div>
      {help && <span className="et-help">{help}</span>}
    </div>
  );
}

export function Checkbox({ label, description, type = "checkbox", ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: ReactNode; description?: ReactNode }) {
  return (
    <label className="et-check">
      <input type={type} {...rest} />
      <span>
        {label}
        {description && <small>{description}</small>}
      </span>
    </label>
  );
}

export function NumberBox({
  value,
  onChange,
  unit,
  size = "md",
  invalid,
  disabled,
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, "size" | "onChange" | "value"> & {
  value: string;
  onChange: (text: string) => void;
  unit?: string;
  size?: "sm" | "md";
  invalid?: boolean;
}) {
  return (
    <div className={cx("et-num-input", size === "sm" && "et-num-input--sm", invalid && "is-invalid", disabled && "is-disabled")}>
      <input inputMode="decimal" value={value} disabled={disabled} aria-invalid={invalid || undefined} onChange={(event) => onChange(event.target.value)} {...rest} />
      {unit && <span className="et-num-input__unit">{unit}</span>}
    </div>
  );
}
