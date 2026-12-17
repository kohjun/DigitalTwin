"use client";

import { useId, useState } from "react";
import type { FloorZone } from "@/lib/api";
import { surfaceDescription } from "@/lib/installation";
import "./spatial-drawing.css";

export function SlopeEditor({ zone, disabled, onApply }: {
  zone: FloorZone; disabled: boolean; onApply: (slope: FloorZone["slope"]) => void;
}) {
  const id = useId();
  const [sloped, setSloped] = useState(Boolean(zone.slope));
  return <form className="slope-editor" aria-labelledby={id} onSubmit={event => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    onApply(sloped ? { end_level_m: Number(fields.get("end")), heading_deg: Number(fields.get("heading")) } : null);
  }}>
    <fieldset disabled={disabled} className="et-stack">
      <legend id={id}>바닥 경사</legend>
      <div><input id={id + "-enabled"} type="checkbox" name="sloped" checked={sloped}
        onChange={event => setSloped(event.target.checked)} /> <label htmlFor={id + "-enabled"}>경사면으로 설정</label></div>
      {sloped && <>
        <div className="et-field"><label htmlFor={id + "-end"}>끝 높이 (m)</label>
          <input id={id + "-end"} className="et-input" type="number" inputMode="decimal" name="end"
            step="any" required defaultValue={zone.slope?.end_level_m ?? zone.level_m} /></div>
        <div className="et-field"><label htmlFor={id + "-heading"}>끝점 방향 (°)</label>
          <input id={id + "-heading"} className="et-input" type="number" inputMode="decimal" name="heading"
            step="any" required defaultValue={zone.slope?.heading_deg ?? 0} aria-describedby={id + "-hint"} />
          <small id={id + "-hint"}>도면에서 오른쪽은 0°, 위쪽은 90°입니다.</small></div>
      </>}
      {(sloped || zone.slope) && <button className="et-btn et-btn--secondary" type="submit">경사 설정 적용</button>}
    </fieldset>
    {zone.slope && <p className="et-caption" role="status">{surfaceDescription(zone)}</p>}
  </form>;
}
