import { useEffect, useMemo, useState } from "react";
import type { Arrangement } from "@/components/SeatArrayPanel";
import { api, type LayoutCommand, type LayoutObject, type LayoutOut, type Point } from "@/lib/api";
import { newId } from "@/lib/plan-geometry";
import { distributeSeats, repeatSeats, type SeatBox } from "@/lib/seatArray";
import type { Movable } from "./selectionGeometry";

function seatBox({ id, footprint: fp }: Movable): SeatBox {
  const [x, y] = fp.center;
  if (fp.shape === "circle") {
    return { id, x, y, angle: 0, width: 2 * fp.radius_m, depth: 2 * fp.radius_m };
  }
  return { id, x, y, width: fp.size[0], depth: fp.size[1], angle: fp.rotation_deg ?? 0 };
}

function proposal(layout: LayoutOut, picked: Movable[], request: Arrangement) {
  const commands: LayoutCommand[] = [];
  let objects: LayoutObject[];
  let ids: string[];
  if (typeof request !== "string") {
    if (picked.length !== 1) throw new Error("기준 가구 한 개를 선택하세요.");
    const source = picked[0];
    const copies = repeatSeats(seatBox(source), request).map(({ x, y }, i): LayoutObject => ({
      ...source, id: newId(source.model_preset || source.type), label: source.label + " " + (i + 2),
      footprint: { ...source.footprint, center: [x, y] }, repeat_position: null, service: null,
    }));
    for (const object of copies) commands.push({ op: "add_object", object });
    objects = [...layout.doc.objects, ...copies];
    ids = copies.map(o => o.id);
  } else {
    const positions = distributeSeats(picked.map(seatBox), request);
    const moved = new Map<string, Point>();
    positions.forEach(({ id, x, y }, index) => {
      const [cx, cy] = picked[index].footprint.center;
      if (Math.abs(cx-x) < 1e-6 && Math.abs(cy-y) < 1e-6) return;
      const center: Point = [x, y];
      moved.set(id, center);
      commands.push({ op: "move_object", id, center });
    });
    if (!commands.length) throw new Error("이미 간격이 일정합니다.");
    objects = layout.doc.objects.map(item => {
      const center = moved.get(item.id);
      return center && item.footprint.shape !== "polygon" ?
        { ...item, footprint: { ...item.footprint, center } } : item;
    });
    ids = picked.map(p => p.id);
  }
  return { commands, ids, doc: { ...layout.doc, objects }, revision: layout.revision };
}

// Preserve existing unrelated issues. New collisions or boundary violations must be resolved first.
function newError(before: LayoutOut, after: LayoutOut, ids: string[]) {
  const existing = new Map<string, number>();
  const key = (i: LayoutOut["report"]["issues"][number]) => JSON.stringify([i.code, i.ref, i.message]);
  for (const i of before.report.issues) {
    if (i.severity === "error") existing.set(key(i), (existing.get(key(i)) ?? 0) + 1);
  }
  for (const i of after.report.issues) {
    if (i.severity !== "error") continue;
    const n = existing.get(key(i)) ?? 0;
    if (!n || (i.ref && ids.includes(i.ref) && (i.code === "L-01" || i.code === "L-02"))) return i.message;
    existing.set(key(i), n - 1);
  }
  return "";
}

export function useSeatPlacement(layout: LayoutOut | null, picked: Movable[], enabled: boolean) {
  const [open, setOpen] = useState(false);
  const [request, setRequest] = useState<Arrangement | null>(null);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{ plan: ReturnType<typeof proposal>; checked?: LayoutOut; error: string }>();
  const key = JSON.stringify([layout?.revision, ...picked.map(o => o.id)]);
  useEffect(() => {
    setOpen(false);
    setRequest(null);
    setResult(undefined);
  }, [key, enabled]);
  const active = open && enabled;
  const draft = useMemo(() => {
    if (!active || !layout || !request) return {};
    try { return { plan: proposal(layout, picked, request) }; }
    catch (error) { return { error: error instanceof Error ? error.message : "배치 조건을 확인하세요." }; }
  }, [layout, picked, request, active]);
  const plan = draft.plan;
  useEffect(() => {
    if (!plan || !layout) return;
    let live = true;
    const timer = window.setTimeout(async () => {
      try {
        const checked = await api.dryRun(layout.id, plan.revision, plan.commands, "user");
        if (!live) return;
        const error = checked.revision !== plan.revision ? "배치가 변경됐습니다. 다시 열어 주세요." :
          newError(layout, checked, plan.ids);
        setResult({ plan, checked, error });
      } catch (e) {
        if (live) setResult({ plan, error: e instanceof Error ? e.message : "배치 검사에 실패했습니다." });
      }
    }, 200);
    return () => { live = false; window.clearTimeout(timer); };
  }, [plan, layout, retry]);
  const verified = result && result.plan === plan ? result : null;
  const error = draft.error || verified?.error || (plan && !verified ? "배치 확인 중…" : "");
  return {
    key, active, setOpen, setRequest, plan, error, checked: verified?.checked,
    canApply: !!verified?.checked && !error,
    retry: verified && !verified.checked ? () => { setResult(undefined); setRetry(i => i + 1); } : undefined,
  };
}
