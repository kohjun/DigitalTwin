"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CopyPlus } from "lucide-react";
import { ApiError, api, setActiveWorkspace } from "@/lib/api";

export default function CopyExample({ slug, next, floorId, trialCm, arrival, disabled = false }: {
  slug: string; next: string; floorId?: string; trialCm?: number; arrival?: "together" | "spread"; disabled?: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function copy() {
    setBusy(true);
    setError("");
    const signIn = "/account?next=" + encodeURIComponent(next);
    try {
      const account = await api.account();
      if (!account.active && account.mode !== "local") {
        router.push(signIn);
        return;
      }
      if (account.workspaces.find(w => w.id === account.active)?.role === "viewer") {
        setError("현재 워크스페이스에서 프로젝트를 복제하려면 편집 권한이 필요합니다.");
        setBusy(false);
        return;
      }
      setActiveWorkspace(account.active ?? null);
      const project = await api.copyExample(slug, floorId, trialCm);
      router.push("/layouts/" + project.layout_id + (arrival ? "/compare?revision=0&arrival=" + arrival + "#building-flow" : ""));
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        router.push(signIn);
        return;
      }
      setBusy(false);
      setError(e instanceof Error ? e.message : "프로젝트를 만들지 못했습니다.");
    }
  }

  return <div className="example-copy-action">
    <button type="button" className="example-copy" onClick={copy} disabled={disabled || busy}>
      <CopyPlus size={17} aria-hidden="true" />{busy ? "프로젝트 생성 중…" : arrival ? "내 팀에서 조건 바꾸기" : "복제해서 편집"}
    </button>
    {error && <p role="alert">{error}</p>}
  </div>;
}
