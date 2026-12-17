import { useId } from "react";
import type { Floor, LayoutCommand, LayoutDoc } from "@/lib/api";
import { doorName } from "@/lib/doors";

export function DoorPassages({ floor, doc, disabled, onApply }: {
  floor: Floor; doc: LayoutDoc; disabled: boolean; onApply: (commands: LayoutCommand[]) => void;
}) {
  const id = useId();
  const doors = (floor.openings ?? []).filter(o => o.kind === "door" && !o.photo_candidate);
  const candidates = floor.openings?.filter(o => o.kind === "door" && o.photo_candidate).length ?? 0;
  const states = new Map(doc.door_states?.map(s => [s.opening_id, s]));
  return <form aria-label="배치안의 문 통행 설정" key={JSON.stringify([doors, doc.door_states])} onSubmit={event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const commands: LayoutCommand[] = [];
    for (const door of doors) {
      const choice = data.get(door.id);
      const passable = choice === "default" ? null : choice === "open";
      const previous = states.get(door.id);
      if (passable !== (previous?.passable ?? null)) {
        commands.push({ op: "set_door_state", state: { opening_id: door.id, passable, use: previous?.use } });
      }
    }
    if (commands.length) onApply(commands);
  }}>
    <fieldset disabled={disabled} className="et-stack ed-door-fields">
      <legend className="et-caption">이 배치에서 사용할 문 상태</legend>
      {candidates > 0 && <p className="et-caption">사진에서 추정한 문 {candidates}개는 연결된 공간을 확인할 수 없어 닫힌 상태로 유지합니다.</p>}
      {doors.map((door, index) => {
        const state = states.get(door.id)?.passable;
        const name = doorName(floor, door);
        const duplicate = doors.some(other => other.id !== door.id && doorName(floor, other) === name);
        return <div className="et-field" key={door.id}>
          <label htmlFor={id + index}>{name}{duplicate && ` · ${door.id}`} · {door.width_m} m</label>
          <select className="et-select" id={id + index} name={door.id} defaultValue={state == null ? "default" : state ? "open" : "closed"}>
            <option value="default">도면 기본값 · {door.passable ? "열림" : "닫힘"}</option>
            <option value="open">열림</option>
            <option value="closed">닫힘</option>
          </select>
        </div>;
      })}
      {doors.length > 0 && <button className="et-btn et-btn--secondary" type="submit">문 상태 적용</button>}
    </fieldset>
  </form>;
}
