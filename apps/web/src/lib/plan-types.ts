import type { components } from "@edt/api-types";

export type Calibration = components["schemas"]["Calibration"];

export type Tool =
  | "select"
  | "calibrate"
  | "space"
  | "rect"
  | "door"
  | "window"
  | "column"
  | "fixed"
  | "nogo"
  | "zone"
  | "safety"
  | "span";

export type Selection =
  | { kind: "space"; id: string }
  | { kind: "edge"; id: string; index: number }
  | { kind: "opening"; id: string }
  | { kind: "column"; id: string }
  | { kind: "fixed"; id: string }
  | { kind: "nogo"; id: string }
  | { kind: "zone"; id: string }
  | { kind: "safety"; id: string }
  | null;
