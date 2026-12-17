"use client";

import { usePathname, useRouter } from "next/navigation";
import { createContext, type ReactNode, useEffect, useState } from "react";
import { api, setActiveWorkspace } from "@/lib/api";
import ViewerLibrary from "./ViewerLibrary";

export const ReadOnlyWorkspace = createContext(false);
export const ActiveWorkspace = createContext<string | null>(null);
export const WorkspaceName = createContext("");

export default function WorkspaceGate({ children }: { children: ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const publicPage = path === "/" || path === "/pricing" || path === "/design/new" || path === "/account" || path === "/examples" || path.startsWith("/examples/") || path.startsWith("/share/") || path === "/cases/joinus" || path === "/playback" ||
    path === "/collections" || path.startsWith("/collections/") ||
    (process.env.NODE_ENV === "development" && path === "/cases/joinus/studio");
  const [ready, setReady] = useState("");
  const [viewer, setViewer] = useState(false);
  const [workspace, setWorkspace] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (publicPage) { setReady(""); return; }
    let alive = true;
    setError("");
    api.account().then((account) => {
      if (!alive) return;
      const current = account.workspaces.find((w) => w.id === account.active);
      const readOnly = current?.role === "viewer";
      setName(current?.name ?? "");
      setActiveWorkspace(account.active ?? null);
      setViewer(readOnly);
      setWorkspace(account.active ?? null);
      if (readOnly && /^\/layouts\/[^/]+$/.test(path)) { router.replace(path + "/compare"); return; }
      if (account.active || account.mode === "local") setReady(path);
      else router.replace(`/account?next=${encodeURIComponent(path + window.location.search + window.location.hash)}`);
    }).catch((e: Error) => { if (alive) setError(e.message); });
    return () => { alive = false; };
  }, [path, publicPage, router]);
  if (publicPage) return children;
  if (!error && ready === path) {
    const library = viewer && (path === "/events" || path.startsWith("/venue-versions/"));
    return <WorkspaceName.Provider value={name}><ActiveWorkspace.Provider value={workspace}><ReadOnlyWorkspace.Provider value={viewer}>
      {library ? <ViewerLibrary key={path} versionId={path.startsWith("/venue-versions/") ? path.split("/")[2] : undefined} /> : children}
    </ReadOnlyWorkspace.Provider></ActiveWorkspace.Provider></WorkspaceName.Provider>;
  }
  return <main className="et-stack" style={{ padding: "3rem" }}>{error ? <p role="alert">{error} <button onClick={() => location.reload()}>다시 연결</button></p> : <p role="status">워크스페이스를 여는 중…</p>}</main>;
}
