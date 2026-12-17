import { useState } from "react";
import { Sparkles } from "lucide-react";
import { api, ApiError, type LayoutCommand, type LayoutOut, type Floor } from "@/lib/api";
import { CATALOG, makeObject } from "@/lib/catalog";
import { findDiningSpots } from "@/lib/furnitureSearch";
import { chairClearance } from "@/lib/chairClearance";
import type { Appearance } from "./AppearancePanel";
import type { AgentPreview } from "./AgentPanel";
import "./design-ideas.css";

export type DesignIdea = AgentPreview & { commands: LayoutCommand[]; revision: number; note: string };
const palettes: Record<string, Appearance> = {
  "따뜻한 다이닝": { wall_color: "#F8F1E4", floor_color: "#BF9872", floor_finish: "oak", light: "warm", exposure: 1.08, contrast: 1.04, saturation: .96 },
  "밝은 연회장": { wall_color: "#FFFDF5", floor_color: "#DDD6C9", floor_finish: "stone", light: "day", exposure: 1.12, contrast: 1.08, saturation: .87 },
  "저녁 라운지": { wall_color: "#C3CABC", floor_color: "#886D5D", floor_finish: "oak", light: "evening", exposure: .95, contrast: 1.1, saturation: .9 },
};

function doorHits(l: LayoutOut) {
  return (l.report.door_sweeps ?? []).flatMap(d => d.leaves.flatMap(leaf => leaf.contacts.map(c => d.opening_id + ":" + c.ref)));
}

export default function DesignIdeas({ layout, floor, baked, disabled, show }: {
  layout: LayoutOut; floor: Floor; baked: boolean; disabled: boolean; show: (ideas: DesignIdea[]) => void;
}) {
  const [seats, setSeats] = useState<2|4>(4);
  const [finish, setFinish] = useState("");
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  async function suggest() {
    setLoading(true);
    setMessage("");
    try {
      const table = CATALOG.find(item=>item.id === "table_party")!;
      const chair = CATALOG.find(item=>item.id === "chair_wood")!;
      const { doc, revision } = layout;
      const spots = findDiningSpots(doc, floor, seats, table.size, chair.size);
      const ideas: DesignIdea[] = [];
      const hits = new Set(doorHits(layout));
      const oldAccess = layout.report.seat_access;
      const previous = new Set(chairClearance(doc, floor).filter(c=>c.status==="clear").map(c=>c.objectId));
      const count = (preset: string) => doc.objects.filter(o=>o.model_preset===preset).length;
      for (const spot of spots) {
        const objects = [makeObject(table, spot.table, count(table.id), spot.rotation),
          ...spot.chairs.map((p,i)=>makeObject(chair, p.center, count(chair.id)+i, p.rotation))];
        const commands: LayoutCommand[] = objects.map(object=>({ op: "add_object", object }));
        if (finish && !baked) commands.push({ op: "set_appearance", appearance: palettes[finish] });
        const trial = await api.dryRun(layout.id, revision, commands, "user");
        const access = trial.report.seat_access;
        if (trial.report.blocked || doorHits(trial).some(k=>!hits.has(k)) ||
          (access?.blocked ?? 0) > (oldAccess?.blocked ?? 0) ||
          (access?.reachable ?? 0) < (oldAccess?.reachable ?? 0)) continue;
        const added = new Set(objects.slice(1).map(o=>o.id));
        const checks = chairClearance(trial.doc, floor);
        if (checks.some(c=>(previous.has(c.objectId) || added.has(c.objectId)) && c.status!=="clear")) continue;
        const unverified = !access || access.rows.filter(r=>added.has(r.object_id) && r.status==="measured").length < seats;
        const warnings = trial.report.issues.filter(i=>i.severity==="warning").length;
        ideas.push({ proposalId: "dining", option: ideas.length, revision, label: `${seats}인 식탁 · ${baked || !finish ? "기존 마감" : finish}`,
          doc: trial.doc, report: trial.report, commands, note: `의자 45cm 후퇴 후 여유 ${Math.floor(spot.margin*100)}cm · ${unverified ? "좌석 접근 미판정" : "좌석 접근 가능"}${warnings ? " · 주의 "+warnings+"건" : ""}` });
        if (ideas.length === 3) break;
      }
      if (ideas.length) show(ideas);
      else setMessage(spots.length ? "검사를 통과한 후보가 없습니다. 배치 점검에서 기존 문제를 확인하거나 주변 가구를 옮겨 주세요." : "현재 도면에서 여유 있는 후보를 찾지 못했습니다. 주변 가구를 옮겨 다시 시도해 보세요.");
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : "추천을 계산하지 못했습니다. 현재 배치를 다시 확인해 주세요.");
    } finally { setLoading(false); }
  }
  return <details className="idea-start">
    <summary><Sparkles size={16} aria-hidden="true"/> 식탁 배치 추천</summary>
    <fieldset disabled={disabled || loading}>
      <legend>기존 가구를 두고 빈자리를 찾습니다.</legend>
      <label>좌석 수<select value={seats} onChange={e => { setSeats(Number(e.target.value) === 2 ? 2 : 4); setMessage(""); }}>
        <option value="2">2인</option><option value="4">4인</option>
      </select></label>
      {!baked && <label>공간 전체 마감<select value={finish} onChange={e=>setFinish(e.target.value)}>
        <option value="">기존 마감 유지</option>{Object.keys(palettes).map(label=><option key={label}>{label}</option>)}
      </select></label>}
      <button type="button" className="et-btn et-btn--primary" onClick={suggest}>{loading ? "배치 점검 중…" : "추천안 보기"}</button>
    </fieldset>
    {message && <p role="status">{message}</p>}
  </details>;
}
