"use client";

import { useId } from "react";
import type { Floor, LayoutCommand, LayoutObject } from "@/lib/api";
import { surfaceDescription, surfaceName } from "@/lib/installation";

export default function InstallationHeight({ floor, item, base, disabled, onApply }: {
  floor: Floor; item: LayoutObject; base: number | undefined; disabled: boolean;
  onApply: (command: Extract<LayoutCommand, { op: "update_object" }>) => void;
}) {
  const id = useId();
  const zones = floor.floor_zones ?? [];
  const missing = item.support_zone_id && !zones.some(z => z.id === item.support_zone_id);
  return <details className="ed-align">
    <summary id={id}>설치 기준면·높이</summary>
    <form key={JSON.stringify([item.id, item.support_zone_id, item.mount_offset_m])} aria-labelledby={id}
      onSubmit={event => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        onApply({ op: "update_object", id: item.id, support_zone_id: String(fields.get("surface")),
          mount_offset_m: Number(fields.get("offset")) });
      }}>
      <fieldset className="et-stack" disabled={disabled}>
        <legend className="et-caption">집기 밑면 위치</legend>
        <div className="et-field">
          <label htmlFor={id + "-surface"}>설치 기준면</label>
          <select id={id + "-surface"} className="et-select" name="surface" defaultValue={item.support_zone_id ?? ""}>
            <option value="">{surfaceName(floor)} · 0 m</option>
            {missing && <option value={item.support_zone_id!} disabled>{surfaceName(floor, item.support_zone_id)}</option>}
            {zones.map(zone => <option key={zone.id} value={zone.id}>{surfaceName(floor, zone.id)} · {surfaceDescription(zone)}</option>)}
          </select>
        </div>
        <div className="et-field">
          <label htmlFor={id + "-offset"}>기준면에서 밑면까지 (m)</label>
          <input id={id + "-offset"} className="et-input" type="number" inputMode="decimal" step="any" min="0"
            name="offset" required defaultValue={item.mount_offset_m ?? 0} aria-describedby={id + "-hint"} />
          <small id={id + "-hint"}>{zones.some(z => z.id === item.support_zone_id && (z.slope || z.survey))
            ? "경사면에서는 집기 밑면의 가장 높은 접점을 기준으로 수평 설치합니다."
            : "기준면에 바로 놓으려면 0을 입력하세요."}</small>
        </div>
        <p className="et-caption" role="status">{base == null ? "기준면의 위치를 확인하세요." : `저장된 밑면 · 층 바닥에서 ${base.toFixed(3)} m`}</p>
        <button className="et-btn et-btn--secondary" type="submit">설치 높이 적용</button>
      </fieldset>
    </form>
  </details>;
}
