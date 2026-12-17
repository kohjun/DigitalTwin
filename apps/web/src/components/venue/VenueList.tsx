"use client";

import { Plus, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useContext, useEffect, useRef, useState } from "react";
import { AppBar } from "@/components/ui/AppBar";
import { RecentReviews } from "@/components/workspace/DesignReview";
import { ActiveWorkspace, ReadOnlyWorkspace } from "@/components/workspace/WorkspaceGate";
import { api } from "@/lib/api";
import { DrawingProjectRegistration } from "./PublicDrawingStart";
import ProjectLibrary from "./ProjectLibrary";
import PublicationDialog, { type PublicationSource } from "./PublicationDialog";
import { SizedProjectForm, venueTypeNames } from "./SizedProjectForm";
import "./project-library.css";

function CreateVenueDialog({ close }: { close: () => void }) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const [method, setMethod] = useState<"size" | "documents">("size");
  const [busy, setBusy] = useState(false);
  const dismiss = () => dialog.current?.close();

  return <dialog ref={dialog} className="gp-create-project" aria-labelledby="create-venue-title"
    onCancel={event => { if (busy) event.preventDefault(); }} onClose={close}>
    <div className="mn-modal__head">
      <div>
        <h2 id="create-venue-title">새 공간 등록</h2>
      </div>
      <button type="button" className="et-btn et-btn--icon" onClick={dismiss} disabled={busy} aria-label="닫기">
        <X className="et-ico" aria-hidden="true" />
      </button>
    </div>
    <div className="gp-create-project__method" role="group" aria-label="공간 등록 방법">
      <button type="button" aria-pressed={method === "size"} disabled={busy} onClick={() => setMethod("size")}>치수</button>
      <button type="button" aria-pressed={method === "documents"} disabled={busy} onClick={() => setMethod("documents")}>도면·사진</button>
    </div>
    <div hidden={method !== "size"} className="mn-modal__body">
      <SizedProjectForm onBusyChange={setBusy} onCancel={dismiss} onSave={async input => {
        const created = await api.createSizedProject(input);
        router.push(`/layouts/${created.layout_id}?view=top`);
      }} />
    </div>
    <div className="gp-register-documents" hidden={method !== "documents"}><DrawingProjectRegistration onCancel={dismiss} onBusyChange={setBusy}/></div>
  </dialog>;
}

export default function VenueList() {
  const readOnly = useContext(ReadOnlyWorkspace);
  const team = useContext(ActiveWorkspace);
  const [creating, setCreating] = useState(false);
  const [publication, setPublication] = useState<PublicationSource | "mine" | null>(null);
  const [acceptedRevision, setAcceptedRevision] = useState(0);
  return <div className="mn-shell project-shell">
    <AppBar current="venues" />
    <main className="project-main">
      <header className="project-heading">
        <h1>공간 프로젝트</h1>
        <div>
          <nav className="pub-nav" aria-label="배치 탐색">
            <Link href="/collections" className="project-inline">컬렉션</Link>
            {team && !readOnly && <>
              <Link href="/hosts" className="project-inline">호스트 관리</Link>
              <Link href="/rentals" className="project-inline">대관 문의함</Link>
            </>}
            {team && !readOnly && <button type="button" className="project-inline" aria-haspopup="dialog"
              onClick={() => setPublication("mine")}>내 공개 배치</button>}
            {!team && !readOnly && process.env.NODE_ENV==="development" && <Link className="project-inline project-local" href="/cases/joinus/studio?from=spaces">로컬 조인어스</Link>}
            {!readOnly && <Link href="/examples" className="project-secondary">예제 보기</Link>}
          </nav>
          {!readOnly && <button type="button" className="project-primary" onClick={() => setCreating(true)}>
            <Plus size={16} aria-hidden="true" />새 공간 등록
          </button>}
        </div>
      </header>
      <ProjectLibrary typeNames={venueTypeNames} readOnly={readOnly} publish={setPublication} acceptedRevision={acceptedRevision} />
      {team && !readOnly && publication && <PublicationDialog key={team} source={publication}
        close={() => setPublication(null)} onRevision={() => setAcceptedRevision(n => n + 1)} />}
      <RecentReviews canBook={!readOnly} />
    </main>
    {creating && <CreateVenueDialog close={() => setCreating(false)} />}
  </div>;
}
