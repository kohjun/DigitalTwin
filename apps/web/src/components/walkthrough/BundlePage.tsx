"use client";

/**
 * 개발용 검증 화면: `/walkthrough?bundle=<slug>`로 정적 번들(apps/web/public/walkthrough/<slug>/, gitignore)을
 * 전체 화면 둘러보기로 엽니다. `&layout=demo`를 붙이면 "현재 배치 그대로" 진입(빈 배치안)을 흉내 내서
 * 기본 가구 숨김과 "기존 가구 표시" 토글을 확인할 수 있습니다. `&mode=tp|dollhouse`로 시작 시점을 고릅니다.
 * `&profile=whitebox`는 같은 번들의 whitebox.glb(도메인 mesh.py 출력)를 라이트맵 없이 열어 화이트박스 폴백을 확인합니다.
 */

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import type { LayoutDoc } from "@/lib/api";
import { isBundleSlug, listBundles, loadBundleSource } from "./source";
import type { Mode, WalkSource } from "./types";

const WalkthroughView = dynamic(() => import("./WalkthroughView"), {
  ssr: false,
  loading: () => <div className="wt-loading">둘러보기를 준비하는 중…</div>,
});

/** 도메인 LayoutDoc 기본값과 같은 빈 배치안 */
const DEMO_LAYOUT: LayoutDoc = { schema_version: "1.0", objects: [], zones: [], staff: [], door_states: [], min_aisle_m: 1.2 };

export default function BundlePage({ bundle, layout, mode, profile }: { bundle: string | null; layout: string | null; mode: string | null; profile: string | null }) {
  const [source, setSource] = useState<WalkSource | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [bundles, setBundles] = useState<string[]>([]);
  const slug = isBundleSlug(bundle) ? bundle : null;
  const initialMode: Mode = mode === "tp" || mode === "dollhouse" ? mode : "fp";

  useEffect(() => {
    if (!slug) {
      void listBundles().then(setBundles);
      return;
    }
    let alive = true;
    loadBundleSource(slug, { whitebox: profile === "whitebox" }).then(
      (loaded) => alive && setSource(layout === "demo" ? { ...loaded, layout: DEMO_LAYOUT, title: `${loaded.title} · 배치안 진입(데모)` } : loaded),
      (e: unknown) => alive && setError(String(e)),
    );
    return () => {
      alive = false;
    };
  }, [slug, layout, profile]);

  if (!slug) {
    return (
      <main style={{ padding: 24, maxWidth: 720 }}>
        <h1 className="t-heading">실내 둘러보기 (개발용)</h1>
        <p className="et-muted">
          <code>/walkthrough?bundle=&lt;slug&gt;</code>로 <code>apps/web/public/walkthrough/&lt;slug&gt;/</code>의 정적 번들을 엽니다. 번들은 고객 자료라 커밋되지 않습니다(.gitignore).
        </p>
        <p className="et-muted">
          선택: <code>&amp;layout=demo</code>(배치안 진입 흉내: 기본 가구 숨김 + 토글), <code>&amp;mode=tp</code> 또는 <code>&amp;mode=dollhouse</code>, <code>&amp;profile=whitebox</code>(번들의 whitebox.glb로 화이트박스 확인).
        </p>
        {bundles.length > 0 && (
          <ul>
            {bundles.map((b) => (
              <li key={b}>
                <a href={`/walkthrough?bundle=${b}`}>{b}</a>
              </li>
            ))}
          </ul>
        )}
      </main>
    );
  }
  if (error) {
    return (
      <main style={{ padding: 24 }}>
        <p className="et-muted">번들을 읽지 못했습니다: {error}</p>
      </main>
    );
  }
  return <div style={{ position: "fixed", inset: 0, background: "var(--ui-paper)" }}>{source ? <WalkthroughView source={source} initialMode={initialMode} /> : <div className="wt-loading">번들을 읽는 중…</div>}</div>;
}
