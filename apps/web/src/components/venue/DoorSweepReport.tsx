import { useId } from "react";
import type { Floor, LayoutDoc, LayoutReport } from "@/lib/api";
import { doorIsOpen, doorName } from "@/lib/doors";
import "./door-sweeps.css";

type Sweeps = NonNullable<LayoutReport["door_sweeps"]>;

export function DoorSweepOverlay({ sweeps }: { sweeps: Sweeps }) {
  return <g className="door-sweep-overlay" pointerEvents="none">{sweeps.flatMap(door => door.leaves.map((leaf, index) => {
    const [x, y] = leaf.hinge;
    const dx = leaf.closed_tip[0] - x, dy = leaf.closed_tip[1] - y;
    const ox = leaf.open_tip[0] - x, oy = leaf.open_tip[1] - y;
    const radius = Math.hypot(dx, dy);
    const flag = dx * oy - dy * ox > 0 ? 1 : 0;
    const hit = leaf.contacts[0];
    const angle = (hit?.angle_deg ?? 90) * Math.PI / 180;
    const path = `M ${x} ${y} L ${leaf.closed_tip.join(" ")} A ${radius} ${radius} 0 0 ${flag} ${leaf.open_tip.join(" ")} Z`;
    return <g key={door.opening_id + "-" + index} data-contact={hit ? "yes" : "no"}>
      <title>{hit ? `${hit.label} · 첫 접촉 ${hit.angle_deg}°` : "90° 회전"}</title>
      <path d={path} fillOpacity=".18" strokeWidth=".035" strokeDasharray=".09 .045" />
      <line x1={x} y1={y} x2={x + dx * Math.cos(angle) + ox * Math.sin(angle)}
        y2={y + dy * Math.cos(angle) + oy * Math.sin(angle)} strokeWidth={hit ? ".095" : ".045"} />
    </g>;
  }))}</g>;
}

export function DoorSweepReport({ floor, doc, report, installation = false, onSelect }: {
  floor: Floor; doc: LayoutDoc; report: LayoutReport; installation?: boolean; onSelect?: (id: string) => void;
}) {
  const caption = useId();
  const doors = floor.openings?.filter(o => o.kind === "door") ?? [];
  if (!doors.length) return null;
  return <div className="door-sweep-report" role="region" aria-labelledby={caption} tabIndex={0}>
    <table><caption id={caption}>{installation ? "문 통행 설정" : "문짝 회전 간섭"}</caption>
      <thead><tr><th scope="col">연결 구역</th><th scope="col">문짝 회전 검사</th></tr></thead>
      <tbody>{doors.map(door => {
        const sweep = report.door_sweeps?.find(s => s.opening_id === door.id);
        const name = doorName(floor, door);
        const repeated = doors.some(d => d.id !== door.id && doorName(floor, d) === name);
        return <tr key={door.id}><th scope="row">{name}{repeated && <small>{door.id}</small>}
          {installation && <small>폭 {door.width_m} m · {doorIsOpen(door, doc) ? "열림" : "닫힘"}</small>}</th>
          <td>{sweep ? sweep.leaves.map((leaf, i) => <div className="door-leaf-result" key={i}>
            {sweep.leaves.length > 1 && <small>{i === 0 ? "시작점 쪽 문짝" : "끝점 쪽 문짝"}</small>}
            {leaf.contacts.length ? <>
              <strong>첫 접촉 {leaf.contacts[0].angle_deg}°</strong>
              <ul>{leaf.contacts.map(hit => <li key={hit.kind + "-" + hit.ref}>
                {onSelect && hit.kind === "object"
                  ? <button type="button" onClick={() => onSelect(hit.ref)} aria-label={`${hit.label} 선택`}>{hit.label}</button>
                  : hit.label}{leaf.contacts.length > 1 && ` · ${hit.angle_deg}°`}
              </li>)}</ul></> : "90°까지 접촉 없음"}
          </div>) : !door.swing ? "여닫이 정보 미입력" : report.door_sweeps == null ? "이 버전에 검사 기록 없음" : "문 규격 확인 필요"}</td>
        </tr>;
      })}</tbody>
    </table>
    {Boolean(report.door_sweeps?.length) && <p>가구·시설물의 외곽과 설치 높이를 기준으로, 두께 0인 문짝의 90° 회전을 계산합니다.</p>}
  </div>;
}
