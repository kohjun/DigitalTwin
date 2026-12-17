import type { Floor, LayoutDoc, Opening } from "./api";

export function doorName(floor: Floor, opening: Opening) {
  const name = (id: string | null | undefined) => floor.spaces.find(s => s.id === id)?.name || id || "연결 미지정";
  if (opening.photo_candidate) return `${name(opening.space_id)} · 사진에서 추정한 문`;
  const destination = opening.connects_to === "outside" ? "시설 외부" : name(opening.connects_to);
  return `${name(opening.space_id)} ↔ ${destination}`;
}

export function doorIsOpen(opening: Opening, doc: LayoutDoc) {
  if (opening.photo_candidate) return false;
  return doc.door_states?.find(s => s.opening_id === opening.id)?.passable ?? opening.passable;
}
