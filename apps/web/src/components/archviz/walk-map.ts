import type { Vec2 } from "../walkthrough/collision.ts";
import type { TravelDirection } from "../walkthrough/TouchMovement.tsx";

/** Venue metres (x, y) map to Three (x, height, -y). Heading is CCW from +x. */
export type WalkPoint = Vec2 & { level: number; height: number; stairProgress?: number; pathHeading?: number };
export type WalkSpot = { label: string; point: WalkPoint; heading: number; pitch?: number;
  guide?: {distance:number; targetLevel:number} };
export type WalkMap = {
  spots: WalkSpot[];
  move: (from: WalkPoint, delta: Vec2) => WalkPoint;
};

export type Walker = {
  map: WalkMap;
  point: WalkPoint;
  heading: number;
  pitch: number;
  stairPitch?: number;
  followBend?: boolean;
  touch: Map<number, TravelDirection>;
  refreshMap?: () => void;
};

export function startWalking(map: WalkMap): Walker | undefined {
  const spot = map.spots[0];
  if (!spot) return;
  return { map, point: spot.point, heading: spot.heading, pitch: spot.pitch ?? -.12, stairPitch:spot.pitch, touch: new Map() };
}

export function goToSpot(walker: Walker, spot: WalkSpot) {
  walker.point = spot.point;
  walker.heading = spot.heading;
  walker.pitch = spot.pitch ?? -.12;
  walker.stairPitch = spot.pitch;
  walker.followBend=false;
  walker.touch.clear();
  walker.refreshMap?.();
}

export function turn(walker: Walker, dx: number, dy: number) {
  walker.stairPitch = undefined;
  walker.followBend=false;
  walker.heading -= dx;
  walker.pitch = Math.max(-1.35, Math.min(1.35, walker.pitch - dy));
  walker.refreshMap?.();
}

/** Limit the first frame after an idle camera. The map handles sliding and floor changes. */
export function advance(walker: Walker, elapsed: number, forward: number, right: number, rotation: number) {
  for (const direction of walker.touch.values()) {
    if (direction === "forward") forward++;
    if (direction === "back") forward--;
    if (direction === "right") right++;
    if (direction === "left") right--;
  }
  if (!forward && !right && !rotation) return false;
  const dt = Math.min(.065, elapsed);
  if (rotation || right) walker.followBend=false;
  walker.heading += rotation * dt * 1.75;
  if (forward || right) {
    // Resample the tangent at a stable cadence so slower displays do not
    // send a spiral walker drifting outwards towards the rail.
    const steps = walker.followBend ? Math.max(1,Math.ceil(dt*60)) : 1;
    const distance = 1.65 * dt / steps / Math.hypot(forward, right);
    const prev=walker.point.stairProgress;
    for(let i=0;i<steps;i++) {
      const c = Math.cos(walker.heading), s = Math.sin(walker.heading);
      walker.point = walker.map.move(walker.point, {
        x: distance * (c * forward + s * right),
        y: distance * (s * forward - c * right),
      });
      // Follow a head-on entrance even when walking backwards. Manual
      // steering or dragging the view cancels this for the current flight.
      const next=walker.point.pathHeading;
      if(next===undefined){walker.followBend=false;continue;}
      if(prev===undefined)walker.followBend=!rotation && !right && Math.abs(Math.sin(next-walker.heading))<.24;
      if(walker.followBend){
        const angle=next-walker.heading;
        walker.heading+=.5*Math.atan2(Math.sin(2*angle),Math.cos(2*angle));
      }
    }
    // Ease a stair shortcut's initial tilt back to eye level near the landing.
    // A manual look gesture always takes precedence.
    const t=walker.point.stairProgress, pitch=walker.stairPitch;
    if (pitch!==undefined && t!==undefined) {
      const k=Math.max(0,Math.min(1,((pitch>0?t:1-t)-.45)/.55));
      walker.pitch=pitch+(-.14-pitch)*k*k*(3-2*k);
    } else if (prev!==undefined && t===undefined) walker.stairPitch=undefined;
  }
  walker.refreshMap?.();
  return true;
}
