"use client";

import { Lock, Trash2 } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Checkbox, FieldError } from "@/components/ui/Form";

export type ConfirmOptions = {
  /** 대상 이름까지 넣은 질문: "배치안 B를 삭제할까요?" */
  title: string;
  /** 함께 사라지는 것과 남는 것을 숫자로 적습니다. */
  body?: ReactNode;
  /** 동작 이름 그대로: "배치안 삭제". "확인"·"예"는 쓰지 않습니다. */
  confirmLabel: string;
  tone?: "danger" | "primary";
  checkbox?: { label: ReactNode; description?: ReactNode; defaultChecked?: boolean };
  /** 넘기면 모달 안에서 실행하고, 실패하면 모달을 닫지 않고 오류를 보여 줍니다. */
  action?: (checked: boolean) => Promise<unknown>;
};

export type ConfirmResult = { confirmed: boolean; checked: boolean };

type Pending = ConfirmOptions & { resolve: (result: ConfirmResult) => void };

const ConfirmContext = createContext<((options: ConfirmOptions) => Promise<ConfirmResult>) | null>(null);

export function useConfirm(): (options: ConfirmOptions) => Promise<ConfirmResult> {
  const confirm = useContext(ConfirmContext);
  if (!confirm) throw new Error("ConfirmProvider 안에서만 쓸 수 있습니다");
  return confirm;
}

function Dialog({ pending, onDone }: { pending: Pending; onDone: (result: ConfirmResult) => void }) {
  const titleId = useId();
  const bodyId = useId();
  const box = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [checked, setChecked] = useState(pending.checkbox?.defaultChecked ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    cancel.current?.focus();
    return () => previous?.focus?.();
  }, []);

  const close = useCallback(() => !busy && onDone({ confirmed: false, checked }), [busy, checked, onDone]);

  const confirm = async () => {
    if (!pending.action) {
      onDone({ confirmed: true, checked });
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await pending.action(checked);
      onDone({ confirmed: true, checked });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "처리하지 못했습니다. 다시 시도하세요.");
      setBusy(false);
    }
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      close();
      return;
    }
    if (event.key !== "Tab" || !box.current) return;
    const focusable = [...box.current.querySelectorAll<HTMLElement>("button, input, [tabindex]:not([tabindex='-1'])")].filter((el) => !el.hasAttribute("disabled"));
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const tone = pending.tone ?? "danger";
  return (
    <div className="et-scrim" onMouseDown={(event) => event.target === event.currentTarget && close()}>
      <div ref={box} className="et-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={pending.body ? bodyId : undefined} onKeyDown={onKeyDown}>
        <div className="et-modal__head">
          <span className={`et-modal__icon et-modal__icon--${tone === "danger" ? "danger" : "brand"}`} aria-hidden="true">
            {tone === "danger" ? <Trash2 className="et-ico" /> : <Lock className="et-ico" />}
          </span>
          <h2 className="et-modal__title" id={titleId}>
            {pending.title}
          </h2>
        </div>
        <div className="et-modal__body" id={bodyId}>
          {pending.body}
          {pending.checkbox && (
            <div style={{ marginTop: 12 }}>
              <Checkbox label={pending.checkbox.label} description={pending.checkbox.description} checked={checked} onChange={(event) => setChecked(event.target.checked)} />
            </div>
          )}
          {error && (
            <div style={{ marginTop: 10 }}>
              <FieldError>{error}</FieldError>
            </div>
          )}
        </div>
        <div className="et-modal__foot">
          <Button ref={cancel} onClick={close} disabled={busy}>
            취소
          </Button>
          <Button variant={tone === "danger" ? "danger" : "primary"} loading={busy} onClick={() => void confirm()}>
            {pending.confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const confirm = useCallback((options: ConfirmOptions) => new Promise<ConfirmResult>((resolve) => setPending({ ...options, resolve })), []);
  const done = useCallback(
    (result: ConfirmResult) => {
      pending?.resolve(result);
      setPending(null);
    },
    [pending],
  );
  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {pending && <Dialog pending={pending} onDone={done} />}
    </ConfirmContext.Provider>
  );
}
