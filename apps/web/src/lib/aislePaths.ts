import type { LayoutDoc, LayoutReport } from "./api";

export type AislePath = NonNullable<LayoutDoc["aisle_paths"]>[number];
export type AisleMeasurement = NonNullable<LayoutReport["aisle_paths"]>[number];

export function aisleWidth(result?: AisleMeasurement) {
  if (result?.status === "blocked") return "통행 차단";
  if (result?.width_m != null) return `${result.width_m.toFixed(3)} m`;
  return "측정 불가";
}
