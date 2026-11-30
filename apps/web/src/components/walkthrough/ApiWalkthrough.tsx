"use client";

/**
 * API 충돌 경계(`GET /v1/…/walkthrough`)로 여는 둘러보기.
 *
 * - 4-5 고화질 정적 번들 연결: `venueVersionId`와 API `walkthrough.geometry_sha256`이
 *   `public/walkthrough/index.json` + `<slug>/bundle.json`과 일치하면 고화질(라이트맵 + 기존 가구 토글)로 열고,
 *   없거나 지오메트리가 바뀌었으면 도메인 GLB(화이트박스)로 안전하게 내려갑니다.
 * - VenueWalkthrough: 공간 버전 3D 모델 확인 창(GlbPreview)에서 씁니다. 배치 없음.
 * - LayoutWalkthrough: 배치안 편집기(LayoutEditor)에서 "현재 배치 그대로" 씁니다. head 리비전의 시설물·소품과
 *   충돌 경계를 반영하며, 기본 가구는 숨긴 채 시작하고 HUD 토글로 켤 수 있습니다.
 */

import { useCallback, useEffect, useState } from "react";
import { ApiError, api } from "@/lib/api";
import type { LayoutDoc } from "@/lib/api";
import { resolveVenueBundle, type ResolvedVenueBundle } from "./source";
import type { Mode, WalkSource, WalkthroughDoc } from "./types";
import WalkthroughView from "./WalkthroughView";

type Load =
  | { state: "loading" }
  | { state: "error"; message: string; stale: boolean }
  | { state: "ready"; walk: WalkthroughDoc; bundle: ResolvedVenueBundle | null };

function useWalk(fetcher: () => Promise<{ walkthrough: WalkthroughDoc }>, venueVersionId?: string) {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let alive = true;
    setLoad({ state: "loading" });
    fetcher()
      .then(async (out) => {
        const bundle = await resolveVenueBundle(venueVersionId, out.walkthrough.geometry_sha256);
        if (alive) setLoad({ state: "ready", walk: out.walkthrough, bundle });
      })
      .catch((caught: unknown) => {
        if (!alive) return;
        const status = caught instanceof ApiError ? caught.status : 0;
        const message = caught instanceof Error ? caught.message : "둘러보기를 불러오지 못했습니다.";
        setLoad({ state: "error", message, stale: status === 409 });
      });
    return () => {
      alive = false;
    };
  }, [fetcher, venueVersionId, nonce]);
  return { load, retry: useCallback(() => setNonce((n) => n + 1), []) };
}

function Status({ load, retry, onClose, closeLabel }: { load: Exclude<Load, { state: "ready" }>; retry: () => void; onClose?: () => void; closeLabel: string }) {
  return (
    <div className="wt-root" style={{ display: "grid", placeItems: "center", background: "var(--canvas-bg)" }}>
      <div className="wt-panel" style={{ position: "static", maxWidth: 420, textAlign: "center" }}>
        {load.state === "loading" ? (
          <p className="et-muted">둘러보기 경로를 계산하는 중…</p>
        ) : (
          <>
            <p>{load.stale ? "배치안이 그사이 바뀌었습니다." : "둘러보기를 만들 수 없습니다."}</p>
            <p className="et-caption et-muted">{load.message}</p>
            <div className="wt-row" style={{ justifyContent: "center", marginTop: 8 }}>
              <button type="button" className="et-btn et-btn--secondary et-btn--sm" onClick={retry}>
                다시 불러오기
              </button>
              {onClose && (
                <button type="button" className="et-btn et-btn--secondary et-btn--sm" onClick={onClose}>
                  {closeLabel}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function makeSource(glbUrl: string, walk: WalkthroughDoc, bundle: ResolvedVenueBundle | null, title: string, layout?: LayoutDoc): WalkSource {
  if (bundle) {
    return {
      glb: bundle.glb,
      assetBase: bundle.assetBase,
      manifest: bundle.manifest,
      config: bundle.config,
      walk,
      layout: layout ?? null,
      title: bundle.title ? `${bundle.title} · ${title}` : title,
    };
  }
  return { glb: { static: glbUrl }, walk, layout: layout ?? null, title };
}

export function VenueWalkthrough({ versionId, glbUrl, initialMode = "fp" }: { versionId: string; glbUrl: string; initialMode?: Mode }) {
  const fetcher = useCallback(() => api.venueWalkthrough(versionId), [versionId]);
  const { load, retry } = useWalk(fetcher, versionId);
  if (load.state !== "ready") return <Status load={load} retry={retry} closeLabel="닫기" />;
  const source = makeSource(glbUrl, load.walk, load.bundle, "공간 둘러보기");
  return <WalkthroughView source={source} initialMode={initialMode} />;
}

export function LayoutWalkthrough({
  layoutId,
  venueVersionId,
  revision,
  doc,
  glbUrl,
  initialMode = "fp",
  onClose,
}: {
  layoutId: string;
  venueVersionId?: string;
  revision: number;
  doc: LayoutDoc;
  glbUrl: string;
  initialMode?: Mode;
  onClose: () => void;
}) {
  const fetcher = useCallback(() => api.layoutWalkthrough(layoutId, revision), [layoutId, revision]);
  const { load, retry } = useWalk(fetcher, venueVersionId);
  if (load.state !== "ready") return <Status load={load} retry={retry} onClose={onClose} closeLabel="편집으로 돌아가기" />;
  const source = makeSource(glbUrl, load.walk, load.bundle, `현재 배치 · 리비전 ${revision}`, doc);
  return <WalkthroughView source={source} initialMode={initialMode} onClose={onClose} closeLabel="편집으로 돌아가기" />;
}

export default VenueWalkthrough;
