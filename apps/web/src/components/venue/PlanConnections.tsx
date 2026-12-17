"use client";

import { useState } from "react";
import type { VersionOut } from "@/lib/api";

type Link = VersionOut["vertical_links"][number];
type Floors = VersionOut["floors"];

function Endpoint({ label, field, floors, floor, point }: {
  label: string; field: string; floors: Floors; floor: string; point?: number[] | null;
}) {
  return <fieldset className="plan-endpoint"><legend>{label}</legend>
    <label>층<select className="et-select" name={field} defaultValue={floor}>
      {floors.map(f => <option key={f.id} value={f.id}>{f.name} · {f.elevation_m} m</option>)}
    </select></label>
    <div>{["X", "Y"].map((axis, i) => <label key={axis}>{axis} (m)
      <input className="et-input" type="number" name={field + axis} step="any" required defaultValue={point?.[i]} />
    </label>)}</div>
  </fieldset>;
}

function ConnectionForm({ link, floors, current, disabled, readOnly, save, remove }: {
  link?: Link; floors: Floors; current: string; disabled: boolean; readOnly: boolean;
  save: (value: Link) => void; remove: () => void;
}) {
  const [kind, setKind] = useState(link?.kind ?? "stairs");
  return <form aria-label="층간 통로 치수" onSubmit={event => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const value = (name: string) => String(values.get(name));
    const num = (name: string) => Number(values.get(name));
    save({ id: link?.id ?? "path_" + crypto.randomUUID(), kind, source: link?.source ?? "drawing",
      from_floor: value("from"), from_pos: [num("fromX"), num("fromY")],
      to_floor: value("to"), to_pos: [num("toX"), num("toY")], width_m: num("width"),
      step_count: kind === "stairs" ? num("count") : null });
  }}>
    <fieldset className="plan-connection-fields" disabled={disabled || readOnly}>
      <label>통로 종류<select className="et-select" value={kind} onChange={e => setKind(e.target.value as Link["kind"])}>
        <option value="stairs">외부 계단</option><option value="ramp">외부 경사로</option>
      </select></label>
      <Endpoint label="출발 지점" field="from" floors={floors} floor={link?.from_floor ?? current} point={link?.from_pos} />
      <Endpoint label="도착 지점" field="to" floors={floors} floor={link?.to_floor ?? floors.find(f => f.id !== current)!.id} point={link?.to_pos} />
      <label>통행 폭 (m)<input className="et-input" name="width" type="number" min="0.71" step="any" required defaultValue={link?.width_m ?? 1.2} /></label>
      {kind === "stairs" && <label>단 수<input className="et-input" name="count" type="number" min="1" max="512" step="1" required defaultValue={link?.step_count ?? 20} /></label>}
      {!readOnly && <div className="wt-row"><button className="et-btn et-btn--primary et-btn--sm" type="submit">통로 저장</button>
        {link && <button type="button" className="et-btn et-btn--secondary et-btn--sm" onClick={remove}>통로 삭제</button>}
      </div>}
    </fieldset>
  </form>;
}

export function PlanConnections({ version, floorId, disabled, readOnly, onSave }: {
  version: VersionOut; floorId: string; disabled: boolean; readOnly: boolean;
  onSave: (links: Link[]) => Promise<boolean>;
}) {
  const [selection, setSelection] = useState<string | null>(null);
  const links = version.vertical_links, floors = version.floors;
  const positioned = links.filter(l => l.from_pos && l.to_pos);
  const key = selection ?? positioned[0]?.id ?? "";
  const active = positioned.find(l => l.id === key);
  if (floors.length < 2 || (readOnly && !positioned.length)) return null;
  const name = (id: string) => floors.find(f => f.id === id)?.name ?? id;
  return <details className="plan-floors plan-connections">
    <summary>층간 통로</summary>
    <p className="et-caption">두 층의 마당이나 데크 가장자리에 닿는 통로 중심선의 양끝 좌표를 입력하세요.</p>
    <label>편집할 통로<select className="et-select" value={active?.id ?? ""} disabled={disabled}
      onChange={e => setSelection(e.target.value)}>
      {positioned.map((l, i) => <option key={l.id} value={l.id}>{i + 1}. {name(l.from_floor)} → {name(l.to_floor)} · {l.kind === "stairs" ? "계단" : "경사로"}</option>)}
      {!readOnly && <option value="">새 통로</option>}
    </select></label>
    <ConnectionForm key={JSON.stringify(active ?? floorId)} link={active} floors={floors} current={floorId} disabled={disabled} readOnly={readOnly}
      save={async value => {
        const next = active ? links.map(l => l.id === active.id ? value : l) : [...links, value];
        if (await onSave(next)) setSelection(value.id);
      }}
      remove={async () => {
        if (active && await onSave(links.filter(l => l.id !== active.id))) setSelection(null);
      }} />
  </details>;
}
