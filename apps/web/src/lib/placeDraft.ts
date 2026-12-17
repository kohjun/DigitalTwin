import type { PlaceDraft, PlaceResults } from "./api";

export const templates = {
  cafe: ["카페", 10, 8], restaurant: ["음식점", 12, 9], party: ["파티룸", 10, 7],
  hall: ["연회장", 18, 12], studio: ["스튜디오", 8, 6], outdoor: ["야외 공간", 20, 14],
  reading: ["열람 공간", 10, 8],
} as const;
export type Kind = keyof typeof templates;
export type Option = PlaceResults["matches"][number];

export function sketchFor(item: Option): PlaceDraft {
  const [, width, depth] = templates[item.category];
  const valid = (x?: number | null) => x != null && x >= 4 && x <= 80;
  return { ...item, width_m: valid(item.width_m) && valid(item.depth_m) ? item.width_m! : width,
    depth_m: valid(item.width_m) && valid(item.depth_m) ? item.depth_m! : depth };
}

export function fromInput(data: PlaceResults): PlaceDraft {
  const name = data.name || (data.latitude != null ? "선택한 위치" : "지도에서 가져온 장소");
  const category: Kind = /도서관|문고|서점|library|bookstore/i.test(name) ? "reading" :
    /카페|커피|스타벅스|투썸플레이스|할리스|caf[eé]|coffee/i.test(name) ? "cafe"
    : /음식점|식당|레스토랑|푸드|다이닝|restaurant/i.test(name) ? "restaurant"
    : /야외|공원|광장|마켓/.test(name) ? "outdoor" : /컨벤션|호텔|연회|웨딩|킨텍스|코엑스|성당|교회|church/i.test(name) ? "hall"
    : /스튜디오/.test(name) ? "studio" : "party";
  return sketchFor({ name, address:data.address || "", floor_label:"", category, latitude:data.latitude, longitude:data.longitude,
    source_label:data.reference.slice(0,100) || "직접 입력" });
}
