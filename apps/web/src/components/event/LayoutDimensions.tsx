"use client";

import { useId, useState } from "react";
import type { Floor, LayoutCommand, LayoutOut } from "@/lib/api";
import { newId } from "@/lib/plan-geometry";

type Dimension = NonNullable<LayoutOut["doc"]["dimensions"]>[number];
type Target = { kind: Dimension["target_kind"]; id: string; label: string };

export default function LayoutDimensions({ layout, floor, disabled, onCommand }: {
  layout: LayoutOut; floor: Floor; disabled: boolean; onCommand: (command: LayoutCommand) => void;
}) {
  const formId = useId();
  const objects = layout.doc.objects ?? [];
  const [sourceKey, setSourceKey] = useState("");
  const [targetKey, setTargetKey] = useState("");
  const [name, setName] = useState("");
  const source = objects.find((o) => o.id === sourceKey) ?? objects[0];
  const targets: Target[] = [
    ...objects.filter((o) => o.id !== source?.id).map((o) => ({ kind: "object" as const, id: o.id, label: o.label })),
    ...(floor.columns ?? []).map((o) => ({ kind: "column" as const, id: o.id, label: "기둥" })),
    ...(floor.fixed_objects ?? []).map((o) => ({ kind: "fixed" as const, id: o.id, label: o.kind })),
    ...floor.spaces.map((s) => ({ kind: "boundary" as const, id: s.id, label: s.name + " 경계선" })),
  ];
  const keyOf = (t: Target) => JSON.stringify([t.kind, t.id]);
  const target = targets.find((t) => keyOf(t) === targetKey) ?? targets[0];
  const dimensions = layout.doc.dimensions ?? [];
  return <div className="et-stack">
    {dimensions.map((d) => {
      const m = layout.report.dimensions?.find((v) => v.id === d.id);
      return <div key={d.id} className="et-row" style={{ justifyContent: "space-between" }}>
        <span>{d.label} · <strong>{m?.distance_m == null ? "대상 확인 필요" : m.distance_m.toFixed(3) + " m"}</strong></span>
        <button type="button" disabled={disabled} aria-label={d.label + " 치수선 삭제"} className="et-link"
          onClick={() => onCommand({ op: "delete_dimension", id: d.id })}>삭제</button>
      </div>;
    })}
    {source && target ? <fieldset className="et-stack" disabled={disabled}>
      <legend>가장자리 간격 재기</legend>
      <label htmlFor={formId + "-source"}>시작 물품</label>
      <select id={formId + "-source"} className="et-select" value={source.id} onChange={(e) => setSourceKey(e.target.value)}>
        {objects.map((o) => <option key={o.id} value={o.id}>{o.label} · {o.id}</option>)}
      </select>
      <label htmlFor={formId + "-target"}>측정 대상</label>
      <select id={formId + "-target"} className="et-select" value={keyOf(target)} onChange={(e) => setTargetKey(e.target.value)}>
        {targets.map((t) => <option key={keyOf(t)} value={keyOf(t)}>{t.label} · {t.id}</option>)}
      </select>
      <label htmlFor={formId + "-name"}>치수선 이름</label>
      <input id={formId + "-name"} className="et-input" maxLength={80} placeholder="예: 테이블 사이" value={name} onChange={(e) => setName(e.target.value)} />
      <button type="button" className="et-btn et-btn--secondary" onClick={() => {
        onCommand({ op: "add_dimension", dimension: { id: newId("dim"), label: name.trim() || (source.label + " ↔ " + target.label).slice(0, 80),
          object_id: source.id, target_kind: target.kind, target_id: target.id } });
      }}>치수선 추가</button>
    </fieldset> : <p className="et-caption">치수선을 만들려면 공간에 물품을 배치하세요.</p>}
  </div>;
}
