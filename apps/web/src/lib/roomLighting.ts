import type { LayoutDoc } from "./api";

type Appearance = LayoutDoc["appearance"];

const lights = {
  day: { sky: "#f6efe4", fill: "#f2f7ff", key: "#fff7e7", energy: 1 },
  warm: { sky: "#f3e0cc", fill: "#fff0dd", key: "#ffc589", energy: .93 },
  evening: { sky: "#45546c", fill: "#a5b9e8", key: "#ffb374", energy: .62 },
};

export function roomLighting(appearance: Appearance) {
  return appearance ? lights[appearance.light] : undefined;
}

// Apply display adjustments only to the scene, leaving all HUD text untouched.
export function roomDisplay(appearance: Appearance) {
  if (!appearance || (appearance.contrast === 1 && appearance.saturation === 1)) return undefined;
  return { filter: `saturate(${appearance.saturation}) contrast(${appearance.contrast})` };
}
