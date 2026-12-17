import { SITE_NAME } from "@/lib/brand";
import { parseTeamPath } from "@/lib/projectScope";
import AccountPanel from "@/components/workspace/AccountPanel";
import { drawingStartPath, placeStartPath, resumeDesignPath } from "@/lib/projectStartPaths";

export const metadata = { title: `워크스페이스 · ${SITE_NAME}` };

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ next?: string | string[]; mode?: string }> }) {
  const { next: requested, mode } = await searchParams;
  const allowed = typeof requested === "string" && (requested === "/" || requested === placeStartPath || requested === resumeDesignPath || requested === drawingStartPath || requested === "/billing" ||
    /^\/\?project=[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(requested) || !!parseTeamPath(requested) ||
    (/^\/(spaces|layouts|venue-versions|events|examples|collections|hosts|rentals|rehearsals|simulations|simulation-batches)([/?]|$)/.test(requested) && !requested.includes("\\")));
  const next = allowed ? requested : "/spaces";
  return <AccountPanel next={next} initialSignup={mode === "signup"} />;
}
