import { useId, useState } from "react";
import type { FloorChoice, LayoutPin } from "@/lib/api";

type FloorEntry = { choice: FloorChoice; revision: string };
export type FloorSelection = Map<string, FloorEntry>;

export function selectionPins(selection: FloorSelection): LayoutPin[] | null {
  const pins: LayoutPin[] = [];
  for (const { choice, revision } of selection.values()) {
    const number = Number(revision);
    if (!revision.trim() || !Number.isSafeInteger(number) || number < 0 || number > choice.revision) return null;
    pins.push({ layout_id: choice.layout_id, revision: number });
  }
  return pins;
}

export function matchesPins(first: LayoutPin[], second: LayoutPin[]) {
  return first.length === second.length && first.every(pin => second.some(other =>
    pin.layout_id === other.layout_id && pin.revision === other.revision));
}

export function ReservationFloors({ options, selection, onChange, disabled }: {
  options: FloorChoice[]; selection: FloorSelection; onChange: (selection: FloorSelection) => void; disabled: boolean;
}) {
  const id = useId();
  const [invalidFloor, setInvalidFloor] = useState<string | null>(null);
  const groups = new Map<string, FloorChoice[]>();
  for (const choice of [...options, ...Array.from(selection.values(), entry => entry.choice)]) {
    const group = groups.get(choice.floor_id) ?? [];
    if (!group.some(option => option.layout_id === choice.layout_id)) group.push(choice);
    groups.set(choice.floor_id, group);
  }
  if (!groups.size) return null;
  function choose(floorId: string, choice?: FloorChoice, revision = choice?.revision.toString()) {
    setInvalidFloor(null);
    const next = new Map(selection);
    if (choice && revision != null) next.set(floorId, { choice, revision });
    else next.delete(floorId);
    onChange(next);
  }
  return <fieldset className="ed-booking-floors" disabled={disabled}>
    <legend>함께 배정할 층</legend>
    {Array.from(groups, ([floorId, group], index) => {
      const entry = selection.get(floorId);
      const choice = entry?.choice ?? group[0];
      const field = id + "-" + index;
      return <div className="ed-booking-floor" key={floorId}>
        <label className="ed-booking-floor-toggle" htmlFor={field}>
          <input id={field} name="floor" type="checkbox" checked={Boolean(entry)}
            onChange={event => choose(floorId, event.target.checked ? group[0] : undefined)} />
          {choice.floor_name}
        </label>
        {entry && <div className="ed-booking-floor-fields">
          <label htmlFor={field + "-layout"}><span className="ed-booking-sr">{choice.floor_name} </span>배치안
            <select id={field + "-layout"} name="layout" value={choice.layout_id}
              onChange={event => choose(floorId, group.find(option => option.layout_id === event.target.value))}>
              {group.map(option => <option key={option.layout_id} value={option.layout_id}>{option.layout_name}</option>)}
            </select>
          </label>
          <label htmlFor={field + "-revision"}><span className="ed-booking-sr">{choice.floor_name} </span>버전 (0–{choice.revision})
            <input id={field + "-revision"} name="revision" type="number" min={0} max={choice.revision} required step={1}
              inputMode="numeric" value={entry.revision} aria-invalid={invalidFloor === floorId || undefined}
              aria-describedby={invalidFloor === floorId ? field + "-error" : undefined}
              onChange={event => choose(floorId, choice, event.target.value)}
              onBlur={event => { if (!event.currentTarget.validity.valid) setInvalidFloor(floorId); }} />
          </label>
          {invalidFloor === floorId && <small id={field + "-error"} role="alert">버전은 0부터 {choice.revision} 사이의 정수로 입력하세요.</small>}
        </div>}
      </div>;
    })}
  </fieldset>;
}
