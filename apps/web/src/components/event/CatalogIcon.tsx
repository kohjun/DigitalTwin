"use client";

import { Armchair, Camera, ConciergeBell, DoorOpen, Monitor, Presentation, Signpost, Sofa, Store, Table2, Users, UtensilsCrossed, Warehouse } from "lucide-react";
import type { LucideIcon } from "lucide-react";

const ICONS: Record<string, LucideIcon> = {
  reception: ConciergeBell,
  gate: DoorOpen,
  queue_area: Users,
  booth: Store,
  stage: Presentation,
  photo_zone: Camera,
  food: UtensilsCrossed,
  rest_area: Sofa,
  table: Table2,
  chair_row: Armchair,
  hq: Warehouse,
  screen: Monitor,
  signage: Signpost,
};

export function CatalogIcon({ type, small }: { type: string; small?: boolean }) {
  const Icon = ICONS[type] ?? Store;
  return <Icon className={small ? "et-ico et-ico--sm" : "et-ico"} aria-hidden="true" />;
}
