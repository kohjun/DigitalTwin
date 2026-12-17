"use client";

import {
  Armchair,
  Blinds,
  Box,
  Camera,
  CircleDot,
  ConciergeBell,
  Disc3,
  DoorOpen,
  Gamepad2,
  Image as Picture,
  LampCeiling,
  LampFloor,
  LampWallUp,
  Monitor,
  PanelLeft,
  Presentation,
  RectangleHorizontal,
  Signpost,
  Sofa,
  Spade,
  Speaker,
  Store,
  Table2,
  Trees,
  Users,
  UtensilsCrossed,
  Warehouse,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

const ICONS: Record<string, LucideIcon> = {
  // seating
  chair_wood: Armchair,
  banquet_chair: Armchair,
  bar_stool: Armchair,
  armchair: Armchair,
  sofa_3seat: Sofa,
  beanbag: CircleDot,
  chair_row: Armchair,
  // tables
  table: Table2,
  table_party: Table2,
  table_round: CircleDot,
  banquet_round: CircleDot,
  table_high_round: CircleDot,
  table_buffet: UtensilsCrossed,
  table_poker: Spade,
  table_billiard: CircleDot,
  // program
  booth: Store,
  stage: Presentation,
  dj_booth: Disc3,
  photo_zone: Camera,
  food: UtensilsCrossed,
  arcade_machine: Gamepad2,
  // entry
  reception: ConciergeBell,
  gate: DoorOpen,
  queue_area: Users,
  rest_area: Sofa,
  hq: Warehouse,
  // decor & custom
  plant_tall: Trees,
  plant_indoor: Trees,
  floor_lamp: LampFloor,
  pendant_lamp: LampCeiling,
  framed_art: Picture,
  linen_curtain: Blinds,
  wall_sconce: LampWallUp,
  woven_rug: RectangleHorizontal,
  screen: Monitor,
  speaker: Speaker,
  signage: Signpost,
  partition_wall: PanelLeft,
  custom_glb: Box,
  prop: Box,
};

export function CatalogIcon({ type, small }: { type: string; small?: boolean }) {
  const Icon = ICONS[type] ?? Box;
  return <Icon className={small ? "et-ico et-ico--sm" : "et-ico"} aria-hidden="true" />;
}
