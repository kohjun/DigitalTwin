import type { SizedProjectInput } from "./api";

const draftKey = "groundplan.sized-project.v1";

const inRange = (value: unknown, max: number) => typeof value === "number" && value >= 1 && value <= max;

export function readSizedDraft(): SizedProjectInput | undefined {
  try {
    const raw = sessionStorage.getItem(draftKey);
    if (!raw) return;
    const draft = JSON.parse(raw);
    if (!draft || typeof draft.request_id !== "string" || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(draft.request_id) ||
      typeof draft.name !== "string" || !draft.name.trim() || draft.name.length > 200 ||
      typeof draft.venue_type !== "string" || !draft.venue_type.trim() || draft.venue_type.length > 50 ||
      !inRange(draft.width_m, 500) || !inRange(draft.depth_m, 500)) return;
    if ((draft.environment === "indoor" && inRange(draft.ceiling_m, 100)) ||
      (draft.environment === "outdoor" && draft.ceiling_m == null)) return draft;
  } catch { /* A new tab or restricted browser can still start a fresh design. */ }
}

export function retainSizedDraft(input: SizedProjectInput) {
  try {
    sessionStorage.setItem(draftKey, JSON.stringify(input));
  } catch {
    throw new Error("이 탭에 입력한 치수를 보관할 수 없습니다. 브라우저의 사이트 저장 기능을 허용한 뒤 다시 시도하세요.");
  }
}

export function forgetSizedDraft() {
  try { sessionStorage.removeItem(draftKey); } catch { /* Saving a project does not require browser storage. */ }
}
