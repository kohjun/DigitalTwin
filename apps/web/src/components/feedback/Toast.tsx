"use client";

import { CircleAlert, CircleCheck, Info, X } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";

type Tone = "success" | "danger" | "info";
type Action = { label: string; onClick: () => void; scope?: string };
type Options = { sub?: ReactNode; action?: Action; duration?: number };
type Item = { id: number; tone: Tone; message: string; sub?: ReactNode; action?: Action; duration: number | null; count: number };

const MAX = 3;
const DEFAULT_MS = { success: 4000, info: 4000 };
const WITH_ACTION_MS = 8000;

type ToastApi = {
  dismissActions: (scope: string) => void;
  success: (message: string, options?: Options) => void;
  info: (message: string, options?: Options) => void;
  error: (message: string, options?: Options) => void;
};

const ToastContext = createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
  const api = useContext(ToastContext);
  if (!api) throw new Error("ToastProvider 안에서만 쓸 수 있습니다");
  return api;
}

function ToastView({ item, onClose }: { item: Item; onClose: (id: number) => void }) {
  const remaining = useRef(item.duration);
  const started = useRef(Date.now());
  const timer = useRef<number | undefined>(undefined);

  const start = useCallback(() => {
    if (remaining.current == null) return;
    started.current = Date.now();
    timer.current = window.setTimeout(() => onClose(item.id), remaining.current);
  }, [item.id, onClose]);
  const pause = () => {
    if (remaining.current == null) return;
    window.clearTimeout(timer.current);
    remaining.current -= Date.now() - started.current;
  };

  useEffect(() => {
    remaining.current = item.duration;
    start();
    return () => window.clearTimeout(timer.current);
  }, [item.duration, item.count, start]);

  const Icon = item.tone === "success" ? CircleCheck : item.tone === "danger" ? CircleAlert : Info;
  return (
    <div className={`et-toast et-toast--${item.tone}`} role={item.tone === "danger" ? "alert" : "status"} onMouseEnter={pause} onMouseLeave={start}>
      <Icon className="et-ico et-toast__ico" aria-hidden="true" />
      <div className="et-toast__body">
        {item.message}
        {item.count > 1 && <span className="et-toast__count"> ×{item.count}</span>}
        {item.sub && <small>{item.sub}</small>}
      </div>
      {item.action && (
        <button
          type="button"
          className="et-toast__action"
          onClick={() => {
            item.action?.onClick();
            onClose(item.id);
          }}
        >
          {item.action.label}
        </button>
      )}
      <button type="button" className="et-toast__close" aria-label="알림 닫기" onClick={() => onClose(item.id)}>
        <X className="et-ico et-ico--sm" aria-hidden="true" />
      </button>
    </div>
  );
}

/** 오른쪽 아래에 최대 3개. 같은 내용은 합쳐 ×N으로 셉니다. 포커스를 빼앗지 않습니다. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Item[]>([]);
  const next = useRef(1);

  const close = useCallback((id: number) => setItems((current) => current.filter((t) => t.id !== id)), []);

  const push = useCallback((tone: Tone, message: string, options: Options = {}) => {
    const duration = tone === "danger" ? null : (options.duration ?? (options.action ? WITH_ACTION_MS : DEFAULT_MS[tone]));
    setItems((current) => {
      const same = current.find((t) => t.tone === tone && t.message === message);
      if (same) return current.map((t) => (t === same ? { ...t, sub: options.sub ?? t.sub, action: options.action ?? t.action, count: t.count + 1 } : t));
      const item: Item = { id: next.current++, tone, message, sub: options.sub, action: options.action, duration, count: 1 };
      return [...current, item].slice(-MAX);
    });
  }, []);

  const api = useMemo<ToastApi>(
    () => ({
      dismissActions: (scope) => setItems(current => current.filter(t => t.action?.scope !== scope)),
      success: (message, options) => push("success", message, options),
      info: (message, options) => push("info", message, options),
      error: (message, options) => push("danger", message, options),
    }),
    [push],
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="et-toasts" aria-live="polite">
        {items.map((item) => (
          <ToastView key={item.id} item={item} onClose={close} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}
