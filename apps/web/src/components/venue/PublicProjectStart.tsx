"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, ApiError, setActiveWorkspace, type Identity } from "@/lib/api";
import { resumeDesignPath } from "@/lib/projectStartPaths";
import { forgetSizedDraft, readSizedDraft, retainSizedDraft } from "@/lib/sizedDraft";
import { SizedProjectForm, type SizedProjectInput } from "./SizedProjectForm";

export default function PublicProjectStart({ resume, measured }: { resume: boolean; measured?: SizedProjectInput }) {
  const router = useRouter();
  const [account, setAccount] = useState<Identity | null>(null);
  const [initial, setInitial] = useState<SizedProjectInput>();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let active = true;
    setInitial(measured ?? readSizedDraft());
    setReady(true);
    api.account().then(identity => {
      if (active) { setActiveWorkspace(identity.active ?? null); setAccount(identity); }
    }).catch(() => {
      // Visitors can preview their dimensions and retry the connection on submit.
    });
    return () => { active = false; };
  }, [resume, measured]);
  const team = account?.workspaces.find(workspace => workspace.id === account.active);
  const canSave = account?.mode === "local" || (team && team.role !== "viewer");
  const label = !account ? "가구 배치로 계속" : canSave ? "저장하고 가구 배치" : team?.role === "viewer" ? "워크스페이스 선택" : "로그인하고 가구 배치";
  function continueToAccount(input: SizedProjectInput) {
    retainSizedDraft(input);
    router.push("/account?next=" + encodeURIComponent(resumeDesignPath));
  }
  async function save(input: SizedProjectInput) {
    const current = await api.account();
    const currentTeam = current.workspaces.find(workspace => workspace.id === current.active);
    setAccount(current);
    setActiveWorkspace(current.active ?? null);
    if ((!currentTeam && current.mode !== "local") || currentTeam?.role === "viewer") return continueToAccount(input);
    if ((current.active ?? null) !== (account?.active ?? null)) {
      throw new Error("저장할 워크스페이스를 확인한 후 다시 저장하세요.");
    }
    try {
      const project = await api.createSizedProject(input);
      forgetSizedDraft();
      router.replace("/layouts/" + project.layout_id + "?view=render");
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return continueToAccount(input);
      throw error;
    }
  }
  return <div className="gp-start-card">
    {!ready ? <p role="status">설계 평면을 여는 중…</p> : <>
      {resume && !initial && <p className="gp-start-notice" role="status">이 탭에 보관된 평면이 없습니다. 새 공간의 치수를 입력하세요.</p>}
      {team && <p className="gp-start-notice">{team.role === "viewer" ? "현재 열람 권한입니다. 저장하려면 편집 권한이 있는 워크스페이스를 선택하세요." : <>저장할 워크스페이스 · <strong>{team.name}</strong></>}</p>}
      <SizedProjectForm initial={initial} submitLabel={label} onSave={save} />
    </>}
  </div>;
}
