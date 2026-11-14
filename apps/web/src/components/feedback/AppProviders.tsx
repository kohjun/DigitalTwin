"use client";

import type { ReactNode } from "react";
import { ConfirmProvider } from "@/components/feedback/Confirm";
import { ToastProvider } from "@/components/feedback/Toast";

export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <ToastProvider>
      <ConfirmProvider>{children}</ConfirmProvider>
    </ToastProvider>
  );
}
