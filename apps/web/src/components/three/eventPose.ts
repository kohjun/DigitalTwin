import type { EventChat, EventInterval, SceneObject } from "../../lib/playback.ts";

// Intervals are half-open. Using the simulation clock also makes paused and
// backward seeks independent of animation frame rate.
export function eventIntervals(intervals: readonly EventInterval[], count: number) {
  const tracks = Array.from({ length: count }, (): EventInterval[] => []);
  for (const interval of intervals) tracks[interval.agent]?.push(interval);
  for (const track of tracks) track.sort((a, b) => a.start_s - b.start_s);
  return (agent: number, seconds: number): EventInterval | undefined => {
    const track = tracks[agent];
    if (!track) return;
    let low = 0, high = track.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (track[mid].start_s <= seconds) low = mid + 1;
      else high = mid;
    }
    if (low && seconds < track[low - 1].end_s) return track[low - 1];
  };
}

// Match the top surface of the generated models in PropModels.
export function seatHeight({ model_preset, height_m: h }: Pick<SceneObject, "model_preset" | "height_m">) {
  switch (model_preset) {
    case "chair_wood": return h * .53 + Math.min(.0275, h * .035);
    case "chair_row": return Math.min(.46, h * .52) + .03;
    case "armchair": return Math.min(.18, h * .22) + h * .26;
    case "sofa_3seat": return Math.min(.14, h * .18) + h * .38;
    case "bar_stool": return h * .78 + Math.min(.035, h * .04);
    default: return Math.min(.45, h);
  }
}

function ease(f: number) {
  const t = Math.max(0, Math.min(1, f));
  return t * t * (3 - 2 * t);
}

/** Local coordinates from the shoulder in rig units, to the palm centre. */
type Reach = [number, number, number];
type Gesture = {
  headPitch: number;
  headYaw: number;
  lean: number;
  left: Reach;
  right: Reach;
};

export function seatedPose(elapsed: number, remaining: number, scale: number, surface: number, phase: number) {
  const sit = ease(Math.min(elapsed, remaining) / .65);
  const pelvis = .785 * scale * (1 - sit) + (surface + .073 * scale) * sit;
  // Limit the knee drop by the cushion as well as the floor. Shorter legs
  // and feet on a bar stool dangle instead of folding through the seat.
  const toFloor = (pelvis / scale - .425) / .36;
  const thigh = Math.acos(Math.min(1 - .94 * sit, Math.max(-.26, toFloor)));
  const lean = .06 * sit + .31 * Math.sin(sit * Math.PI);
  const breath = Math.sin(elapsed * 1.9 + phase);
  const gesture: Gesture = {
    lean,
    headPitch: -.6 * lean + .028 * breath,
    headYaw: Math.sin(elapsed * .73 + phase) * .15,
    left: [.045 - .12 * sit, -.468 + .108 * sit, .05 + .19 * sit],
    right: [-.045 + .13 * sit, -.468 + .11 * sit, .06 + (.16 + .02 * breath) * sit],
  };
  return { pelvis, thigh, gesture, forward: .28 * (1 - sit) };
}

export function conversationPose(
  elapsed: number, remaining: number, first: boolean,
  distance: number, scale: number, partnerScale: number, floorDelta: number,
): Gesture {
  const duration = Math.max(.01, elapsed + remaining);
  const beat = elapsed * Math.PI * 2;
  const look = Math.max(-.32, Math.min(.32, Math.atan2((scale - partnerScale) * 1.45 - floorDelta, distance)));
  const blend = ease(Math.min(elapsed, remaining) / Math.min(.46, duration * .24));
  // Alternate speaker and listener while looking at the other person's face.
  const turn = Math.sin(beat / 4.8) * (first ? 1 : -1);
  const speaker = ease(.5 + turn) * blend;
  const emphasis = (1 + Math.sin(beat * 1.1 + (first ? 0 : 1))) * .5;
  const lean = .025 + .06 * speaker;
  return {
    lean, headPitch: look - lean + (.13 - .09 * speaker) * emphasis,
    headYaw: Math.sin(beat * .31) * (.07 + .1 * speaker),
    left: [.05 + .07 * speaker, -.46 + .2 * speaker, .06 + .19 * speaker],
    right: [-.05 - .12 * speaker * emphasis, -.46 + (.29 + .13 * emphasis) * speaker, .07 + .25 * speaker],
  };
}

type Listener = { x: number; y: number; visible: boolean };
const limit = (v: number, extent: number) => Math.max(-extent, Math.min(extent, v));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** All members share the floor, but take different amounts of time to turn
 * towards the next speaker. The clock is absolute so a seek needs no history. */
export function chatPose(
  chat: EventChat, seconds: number, id: number, people: readonly Listener[],
  eyeHeight: (index: number) => number, heading: number, seated?: ReturnType<typeof seatedPose>,
) {
  const { members, start_s: start, end_s: end } = chat;
  const self = people[id], n = members.length;
  if (seconds < start || seconds >= end || n < 2 || !self?.visible || !members.includes(id)) return;
  let dx = 0, dz = 0;
  for (const index of members) {
    if (index === id || !people[index]?.visible) continue;
    dx += people[index].x - self.x;
    dz += self.y - people[index].y;
  }
  // Stand in a loose circle. Seated hips and legs always face the chair front.
  const yaw = seated || Math.abs(dx) + Math.abs(dz) < .01 ? heading : Math.atan2(dx, dz);
  const elapsed = seconds - start;
  const seed = members[0] * 2.17 + start * .29;
  const phase = id * 2.4 + start * .43;
  const turns = elapsed / (2.65 + .35 * Math.sin(seed)) +
    .18 * (Math.sin(elapsed * .89 + seed) - Math.sin(seed));
  const turn = Math.floor(turns), fraction = turns - turn;
  // Member order often follows the seating circle. Alternate sides and
  // reverse the next round so the conversation can cross the group.
  function speakerAt(index: number) {
    const round = Math.floor(index / n);
    const slot = index - round * n;
    const side = (slot + round) % 2 ? 1 : -1;
    return members[(members[0] + n + side * Math.ceil(slot / 2)) % n];
  }
  const speaker = speakerAt(turn);
  const next = speakerAt(turn + 1), previous = speakerAt(turn - 1);
  // The speaker starts by acknowledging the previous speaker, then looks
  // towards another guest. Listeners follow the change a little later.
  const speaking = speaker === id;
  const from = previous === id ? speaker : previous;
  const to = speaking ? next : speaker;
  const attention = ease((fraction - (speaking ? .34 : .055 + .05 * Math.sin(phase))) / .23);
  const ownEye = eyeHeight(id);
  function gaze(index: number) {
    const peer = people[index];
    if (!peer?.visible) return { turn: 0, pitch: 0 };
    const x = peer.x - self.x, z = self.y - peer.y;
    const angle = Math.atan2(x, z) - yaw;
    return {
      turn: limit(Math.atan2(Math.sin(angle), Math.cos(angle)), seated ? 1.52 : 1.2),
      pitch: limit(Math.atan2(ownEye - eyeHeight(index), Math.hypot(x, z)), .33),
    };
  }
  const a = gaze(from), b = from === to ? a : gaze(to);
  const focus = mix(a.turn, b.turn, attention);
  const blend = ease(Math.min(elapsed, end - seconds) / .55) * (seated ? 1 - seated.forward / .28 : 1);
  const twist = limit(focus * .43, seated ? .55 : .47);
  const voice = speaking ? ease(Math.min(fraction, 1 - fraction) / .17) : 0;
  const beat = elapsed * (5.1 + .65 * Math.cos(phase)) + phase;
  const nod = (.025 + .08 * (1 - voice)) * Math.sin(beat) * (.5 + .5 * Math.sin(elapsed * 2.25 + phase));
  const idle = seated?.gesture;
  const lean = mix(idle?.lean ?? 0, (seated ? .065 : .025) + .055 * voice, blend);
  function arm(side: 1 | -1): Reach {
    const rest: Reach = (side === 1 ? idle?.left : idle?.right) ?? [side * .05, -.46, .06];
    const accent = .5 + .5 * Math.sin(beat + side * 1.3);
    const reach = voice * blend * (.72 + .28 * side * Math.sin(phase + turn));
    return [
      mix(rest[0], side * (.04 + .08 * accent), reach),
      mix(rest[1], -.2 + .19 * accent, reach),
      mix(rest[2], .29 + .04 * accent, reach),
    ];
  }
  const gesture: Gesture = {
    lean,
    headPitch: mix(idle?.headPitch ?? 0, mix(a.pitch, b.pitch, attention) + nod - lean, blend),
    headYaw: mix(idle?.headYaw ?? 0, focus - twist + .04 * Math.sin(beat * .4), blend),
    left: arm(1), right: arm(-1),
  };
  return { yaw, twist: twist * blend, gesture, speaker };
}

/** Two-link arm IK. Project an outward/downward elbow pole onto the plane
 * normal to the reach vector, then solve the triangle by the law of cosines.
 * Reuse the same sleeve mesh for the upper arm and forearm. */
export function armBend(side: -1 | 1, [x, y, z]: Reach) {
  const length = Math.max(.001, Math.hypot(x, y, z));
  const nx = x / length, ny = y / length, nz = z / length;
  const dot = side * .46 * nx - ny - .36 * nz;
  const px = side * .46 - nx * dot, py = -1 - ny * dot, pz = -.36 - nz * dot;
  const upper = .22, lower = .265;
  const along = (upper * upper - lower * lower + length * length) / (2 * length);
  const bend = Math.sqrt(Math.max(0, upper * upper - along * along)) / Math.max(.001, Math.hypot(px, py, pz));
  const ex = along * nx + bend * px, ey = along * ny + bend * py, ez = along * nz + bend * pz;
  const dx = x - ex, dy = y - ey, dz = z - ez;
  return {
    ex, ey, ez,
    upperX: -Math.atan2(Math.hypot(ex, ez), -ey), upperY: Math.atan2(ex, ez),
    lowerX: -Math.atan2(Math.hypot(dx, dz), -dy), lowerY: Math.atan2(dx, dz),
    upperScale: Math.hypot(ex, ey, ez) / .425,
    lowerScale: (Math.hypot(dx, dy, dz) - .055) / .425,
  };
}
