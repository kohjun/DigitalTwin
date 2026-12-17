import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { humanGeometry } from "../three/humanGeometry.ts";
import { humanProfiles, type HumanKind } from "../three/humanProfiles.ts";

const THIGH = .36, SHIN = .33, SOLE = .095;
const HIP = THIGH + SHIN + SOLE;
const SHOULDER = .47, ELBOW = .23, WRIST = .425;
type Blend = [parent: THREE.Bone, child: THREE.Bone, weight: number];
const smooth = (x: number, from: number, to: number) => THREE.MathUtils.smoothstep(x, from, to);

/** One bound mesh, with separate material groups for woven clothing and exposed skin/hair. */
export function createPlayerRig(materials: [THREE.MeshStandardMaterial, THREE.MeshStandardMaterial], height: number, kind: HumanKind = "man") {
  const parts = humanGeometry("full", kind);
  const { top, trousers, skin, hair } = humanProfiles[kind];
  const bones: THREE.Bone[] = [];
  function joint(name: string, parent: THREE.Bone | null, x: number, y: number, z = 0) {
    const bone = new THREE.Bone();
    bone.name = name;
    bone.position.set(x, y, z);
    parent?.add(bone);
    bones.push(bone);
    return bone;
  }
  const hips = joint("hips", null, 0, HIP);
  const spine = joint("spine", hips, 0, 0);
  const head = joint("head", spine, 0, .54);
  const limbs = [-1, 1].map(side => {
    const suffix = side > 0 ? ".L" : ".R";
    const shoulder = joint("shoulder" + suffix, spine, side * .195, SHOULDER);
    const elbow = joint("elbow" + suffix, shoulder, 0, -ELBOW, -.028);
    const wrist = joint("wrist" + suffix, elbow, 0, ELBOW - WRIST, .028);
    const hip = joint("hip" + suffix, hips, side * .078, 0);
    const knee = joint("knee" + suffix, hip, 0, -THIGH);
    const ankle = joint("ankle" + suffix, knee, 0, -SHIN);
    return { side, shoulder, elbow, wrist, hip, knee, ankle };
  });
  hips.updateMatrixWorld(true);

  function bindPart(source: THREE.BufferGeometry, pivot: THREE.Bone, tint: string, blend: (y: number) => Blend) {
    const part = source.clone();
    const { position, color } = part.attributes;
    const indices = new Uint16Array(position.count * 4);
    const weights = new Float32Array(position.count * 4);
    const base = new THREE.Color(tint);
    for (let i = 0; i < position.count; i++) {
      const [a, b, w] = blend(position.getY(i));
      indices[4 * i] = bones.indexOf(a);
      indices[4 * i + 1] = bones.indexOf(b);
      weights[4 * i] = 1 - w;
      weights[4 * i + 1] = w;
      color.setXYZ(i, color.getX(i) * base.r, color.getY(i) * base.g, color.getZ(i) * base.b);
    }
    part.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(indices, 4));
    part.setAttribute("skinWeight", new THREE.Float32BufferAttribute(weights, 4));
    return part.applyMatrix4(pivot.matrixWorld);
  }

  const clothes = [bindPart(parts.torso, spine, top, y => [hips, spine, smooth(y, 0, .23)])];
  const bare = [
    bindPart(parts.head, head, skin, y => [spine, head, smooth(y, -.035, .055)]),
    bindPart(parts.hair, head, hair, () => [spine, head, 1]),
  ];
  for (const { shoulder, elbow, wrist, hip, knee, ankle } of limbs) {
    // Overlapping cuff and joint loops use the same weights on both sides of each seam.
    function sleeve(down: number): Blend {
      if (down < .12) return [spine, shoulder, smooth(down, -.045, .094)];
      if (down < .33) return [shoulder, elbow, smooth(down, ELBOW - .08, ELBOW + .08)];
      return [elbow, wrist, smooth(down, WRIST - .034, WRIST + .032)];
    }
    function leg(down: number): Blend {
      if (down < .20) return [hips, hip, smooth(down, -.042, .095)];
      if (down < .54) return [hip, knee, smooth(down, THIGH - .073, THIGH + .073)];
      return [knee, ankle, smooth(down, THIGH + SHIN - .05, THIGH + SHIN)];
    }
    clothes.push(bindPart(parts.arm, shoulder, top, y => sleeve(-y)),
      bindPart(parts.thigh, hip, trousers, y => leg(-y)),
      bindPart(parts.shin, knee, trousers, y => leg(THIGH - y)));
    bare.push(bindPart(parts.hand, wrist, skin, y => sleeve(WRIST - y)));
  }
  const pieces = [...clothes, ...bare];
  const geometry = mergeGeometries(pieces);
  const clothCount = clothes.reduce((n, part) => n + part.index!.count, 0);
  geometry.addGroup(0, clothCount, 0);
  geometry.addGroup(clothCount, geometry.index!.count - clothCount, 1);
  for (const part of [...Object.values(parts), ...pieces]) part.dispose();
  const mesh = new THREE.SkinnedMesh(geometry, materials);
  mesh.name = "player";
  mesh.add(hips);
  mesh.bind(new THREE.Skeleton(bones));
  // The player remains in view during an orbit. Avoid recomputing deformed bounds every frame.
  mesh.frustumCulled = false;
  const scale = height / (HIP + .54 + .33);
  mesh.scale.setScalar(scale);

  let cycle = 0;
  function pose(lookAngle: number, distance: number, speed: number, now: number) {
    const walking = Math.min(speed / 1.5, 1);
    const running = Math.max(0, Math.min((speed - 1.5) / 1.5, 1));
    const reach = .285 + .06 * running;
    cycle = (cycle + distance / (4 * reach * scale)) % 1;
    const phase = cycle * Math.PI * 2;
    const swing = Math.cos(phase) * walking;
    const breath = Math.sin(now * .0022) * (1 - walking);
    spine.rotation.set(.048 * walking + .09 * running + .006 * breath, -.09 * swing, .026 * swing);
    head.rotation.set(-spine.rotation.x * .7, .32 * Math.sin(lookAngle) - spine.rotation.y, -.018 * swing);
    hips.position.x = -.018 * Math.sin(phase) * walking;
    const heightToAnkle = Math.sqrt((THIGH + SHIN - .006 * walking) ** 2 - (reach * swing) ** 2);
    hips.position.y = heightToAnkle + SOLE;
    for (const { side, shoulder, elbow, wrist, hip, knee, ankle } of limbs) {
      shoulder.rotation.set(.04 - side * swing * (.34 + .18 * running), 0, side * (.09 + .012 * breath));
      elbow.rotation.x = -.14 - .16 * walking - .72 * running + .09 * side * swing;
      wrist.rotation.x = .035 + .065 * side * swing;
      // The planted foot moves back at ground speed. Solve the two links to the ankle
      // and counter-rotate the shoe so the sole stays flat throughout the stance.
      const step = (cycle + (side > 0 ? .5 : 0)) % 1;
      const t = (2 * step) % 1;
      const lift = step < .5 ? 0 : Math.sin(t * Math.PI) ** 2 * walking;
      const z = reach * walking * (step < .5 ? 1 - 2 * t : 2 * t * t * (3 - 2 * t) - 1);
      const y = heightToAnkle - lift * (.09 + .075 * running);
      const cos = (y*y + z*z - THIGH*THIGH - SHIN*SHIN) / (2 * THIGH * SHIN);
      const flex = Math.acos(Math.max(-1, Math.min(1, cos)));
      hip.rotation.x = -Math.atan2(z, y) - Math.atan2(SHIN * Math.sin(flex), THIGH + SHIN * Math.cos(flex));
      knee.rotation.x = flex;
      ankle.rotation.x = -hip.rotation.x - flex + lift * .18;
    }
  }

  return { mesh, pose, dispose() {
    mesh.skeleton.dispose();
    mesh.geometry.dispose();
  } };
}
