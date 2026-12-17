"use client";

import { Layers3 } from "lucide-react";
import type { VersionOut } from "@/lib/api";
import "./plan-floors.css";

type Props = {
  floors: VersionOut["floors"];
  selected: string;
  disabled: boolean;
  readOnly: boolean;
  onSelect: (id: string) => void;
  onAdd: (name: string, elevation: number) => void;
  onEdit: (name: string, elevation: number) => void;
};

function FloorForm({ floor, disabled, onSave }: {
  floor?: VersionOut["floors"][number]; disabled: boolean; onSave: Props["onAdd"];
}) {
  const noteId = floor ? "edit-floor-height" : "new-floor-height";
  return <form aria-label={floor ? "현재 층 설정" : "새 층"} onSubmit={event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    onSave(String(data.get("name")).trim(), Number(data.get("elevation")));
  }}>
    <label>층 이름<input className="et-input" name="name" required maxLength={80} defaultValue={floor?.name} placeholder="예: 2층 연회장" /></label>
    <label>바닥 표고 (m)<input className="et-input" name="elevation" type="number" step="any" required defaultValue={floor?.elevation_m}
      placeholder="예: 3.60" aria-describedby={noteId} /></label>
    <small id={noteId}>프로젝트 기준 높이에서 이 층 바닥까지의 거리입니다. 지하는 음수로 입력하세요.</small>
    <button type="submit" className="et-btn et-btn--primary et-btn--sm" disabled={disabled}>{floor ? "층 설정 적용" : "층 만들기"}</button>
  </form>;
}

export function PlanFloors({ floors, selected, disabled, readOnly, onSelect, onAdd, onEdit }: Props) {
  const current = floors.find(floor => floor.id === selected);
  return <section className="plan-floors" aria-label="층 관리">
    <label className="plan-floors-choice">
      <span><Layers3 size={16} aria-hidden="true" /> 작업 층</span>
      <select name="floor" value={selected} disabled={disabled} onChange={event => onSelect(event.target.value)}>
        {floors.map(floor => <option key={floor.id} value={floor.id}>{floor.name} · 표고 {floor.elevation_m}m</option>)}
      </select>
    </label>
    {!readOnly && <>
      <details><summary>층 이름·표고 수정</summary>
        {current && <FloorForm key={JSON.stringify(current)} floor={current} disabled={disabled} onSave={onEdit} />}
      </details>
      <details><summary>층 추가</summary><FloorForm disabled={disabled} onSave={onAdd} /></details>
    </>}
  </section>;
}
