"use client";

import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, type RefObject } from "react";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { mergeParts } from "@/components/three/PropModels";
import { floorLevelAt } from "@/components/walkthrough/collision";
import type { Manifest, SceneObject, SceneStaff } from "@/lib/playback";
import { WC_PALETTE, createWatercolorStandardMaterial } from "@/lib/watercolorMaterial";
import type { LiveFrameData } from "./ArticulatedAvatars";
import { createHumanFabric } from "./humanFabric";
import { heightScale, peopleGeometry, staffKind } from "./peopleGeometry";
import { humanProfiles } from "./humanProfiles";

const HIP_HEIGHT = 0.785;
const WRIST_Y = -0.425;

function staffFacingYaw(staff: SceneStaff, objects: SceneObject[]): number {
  const target = objects.find((o) => o.id === staff.assigned_object);
  if (!target?.center) return 0;
  const dx = target.center[0] - staff.position[0];
  const dz = -(target.center[1] - staff.position[1]);
  if (target.size && target.size[1] > target.size[0] * 1.5 && Math.abs(dx) > 0.2) {
    return Math.atan2(dx, 0);
  }
  return Math.atan2(dx, dz);
}

function staffRig(staff: SceneStaff, yaw: number, ground: number, index: number) {
  const root = new THREE.Object3D();
  const kind = staffKind(index);
  root.scale.setScalar(heightScale(kind));
  root.position.set(staff.position[0], ground, -staff.position[1]);
  root.rotation.y = yaw;
  const body = new THREE.Object3D();
  const head = new THREE.Object3D();
  const leftArm = new THREE.Object3D();
  const rightArm = new THREE.Object3D();
  body.position.y = HIP_HEIGHT;
  head.position.y = 0.54;
  leftArm.position.set(0.195, 0.47, 0);
  rightArm.position.set(-0.195, 0.47, 0);
  root.add(body);
  body.add(head, leftArm, rightArm);
  root.updateMatrixWorld(true);
  return { staff, kind, root, body, head, leftArm, rightArm,
    reception: staff.role === "reception" || staff.assigned_object?.includes("reception"),
    bar: staff.role === "food" || staff.assigned_object?.includes("bar"),
    dj: staff.role === "stage" || staff.assigned_object?.includes("stage"),
  };
}

type StaffRig = ReturnType<typeof staffRig>;

function animateStaff(rig: StaffRig, t: number, frame: LiveFrameData | null) {
  const { staff, body, head, leftArm, rightArm, reception, bar, dj } = rig;
  const station = staff.assigned_object ? frame?.stations.get(staff.assigned_object) : undefined;
  const busy = !!station && (station.activeCount > 0 || station.queuedCount > 0);
  const live = dj && frame?.djActive;
  // Keep the shoes on the floor while the torso dips with the beat.
  body.position.y = HIP_HEIGHT + (live ? (Math.abs(Math.sin(t * 6.4)) - 1) * 0.055 : (Math.sin(t * 2.2) - 1) * 0.008);
  if (live) {
    head.rotation.set(Math.sin(t * 12.8) * 0.16, Math.sin(t * 3.2) * 0.24, 0);
  } else if (busy) {
    head.rotation.set(0.12 + Math.sin(t * 3.0) * 0.05, Math.sin(t * 1.8) * 0.2, 0);
  } else {
    head.rotation.set(0, Math.sin(t * 0.9) * 0.18, 0);
  }

  if (reception) {
    rightArm.rotation.set(busy ? -1.12 + Math.sin(t * 4.2) * 0.22 : -0.4, 0, -0.08);
    leftArm.rotation.x = busy ? -0.58 : -0.18;
  } else if (bar) {
    rightArm.rotation.x = busy ? -1.25 + Math.sin(t * 9.5) * 0.26 : -0.45;
    leftArm.rotation.x = busy ? -1.1 + Math.cos(t * 9.5) * 0.2 : -0.35;
  } else if (dj) {
    const hype = live && Math.sin(t * 1.6) > 0.35;
    leftArm.rotation.x = live ? -0.92 + Math.sin(t * 8.0) * 0.14 : -0.74;
    rightArm.rotation.x = live ? (hype ? -2.3 + Math.sin(t * 12.8) * 0.28 : -0.96 + Math.cos(t * 8.0) * 0.15) : -0.74;
    rightArm.rotation.z = live ? (hype ? -0.34 : -0.06) : -0.08;
  } else {
    rightArm.rotation.x = busy ? -1.0 + Math.sin(t * 4.8) * 0.22 : -0.45;
    leftArm.rotation.x = busy ? -0.78 : -0.3;
  }
}

function standingLegs(thigh: THREE.BufferGeometry, shin: THREE.BufferGeometry) {
  // The staff stand at their stations. Bake both legs into one draw while
  // retaining the vertex colours for the creases, cuffs and shoes.
  const parts = [
    thigh.clone().translate(0.078, HIP_HEIGHT, 0),
    shin.clone().translate(0.078, HIP_HEIGHT - 0.36, 0),
    thigh.translate(-0.078, HIP_HEIGHT, 0),
    shin.translate(-0.078, HIP_HEIGHT - 0.36, 0),
  ];
  const legs = mergeGeometries(parts, false);
  for (const part of parts) part.dispose();
  if (!legs) throw new Error("스태프 다리 지오메트리 병합 실패");
  return legs;
}

function staffBatches(rigs: StaffRig[]) {
  const {base:human,apply} = peopleGeometry("full", true);
  const group = new THREE.Group();
  const batches: { mesh: THREE.InstancedMesh; pivots: THREE.Object3D[] }[] = [];
  const materials = new Set<THREE.Material>();

  function batch(name: string, geometry: THREE.BufferGeometry, material: THREE.Material, pivots: THREE.Object3D[],
    castShadow = false, colors?: string[]) {
    materials.add(material);
    if (!pivots.length) { geometry.dispose(); return; }
    const mesh = new THREE.InstancedMesh(geometry, material, pivots.length);
    mesh.name = "staff-" + name;
    mesh.castShadow = castShadow;
    pivots.forEach((pivot, i) => mesh.setMatrixAt(i, pivot.matrixWorld));
    if (geometry.morphAttributes.position) {
      rigs.forEach((rig,i)=>apply(mesh,i,rig.kind));
      if(mesh.morphTexture)mesh.morphTexture.needsUpdate=true;
    }
    if (colors) colors.forEach((color, i) => mesh.setColorAt(i, new THREE.Color(color)));
    mesh.computeBoundingSphere();
    // Cover the full head turn and arm sweep without rebuilding bounds each frame.
    if (mesh.boundingSphere) mesh.boundingSphere.radius += 1;
    group.add(mesh);
    batches.push({ mesh, pivots });
  }

  const bodies = rigs.map(r => r.body);
  const heads = rigs.map(r => r.head);
  const arms = rigs.flatMap(r => [r.leftArm, r.rightArm]);
  const roots = rigs.map(r => r.root);
  const djs = rigs.filter(r => r.dj);
  const accentColors = rigs.map(r => r.dj ? "#4B769E" : "#C4754B");
  const skinColors = rigs.map(r => humanProfiles[r.kind].skin);
  const hairColors = rigs.map(r => humanProfiles[r.kind].hair);
  const accent = createWatercolorStandardMaterial({ color: "white" }, { inkRim: 0.45 });
  const skin = createWatercolorStandardMaterial({ color: "white", vertexColors: true }, { inkRim: 0.36 });
  const fabric = createHumanFabric();
  const cloth = { map: fabric.map, normalMap: fabric.normalMap, roughnessMap: fabric.roughnessMap, vertexColors: true };
  batch("legs", standingLegs(human.thigh, human.shin),
    createWatercolorStandardMaterial({ color: "#3D424B", ...cloth }, { inkRim: 0.36 }), roots, true);
  batch("vest", human.torso,
    createWatercolorStandardMaterial({ color: "white", ...cloth }, { inkRim: 0.45, poolStrength: 0.25 }), bodies, true,
    rigs.map(r => r.dj ? "#46586E" : "#564336"));
  const badge = mergeParts([
    new THREE.BoxGeometry(0.094, 0.064, 0.012).translate(0, 0.334, 0.124),
    ...[-1, 1].map(side => new THREE.BoxGeometry(0.012, 0.15, 0.006)
      .rotateZ(-side * 0.48).rotateX(-0.29).translate(side * 0.035, 0.42, 0.112)),
  ]);
  batch("strap", badge, accent, bodies, false, accentColors);
  batch("face", human.head, skin, heads, true, skinColors);
  batch("hair", human.hair, createWatercolorStandardMaterial({ color: "white", vertexColors: true }, { inkRim: 0.38 }),
    heads, false, hairColors);
  batch("sleeves", human.arm,
    createWatercolorStandardMaterial({ color: "#F1E8D8", ...cloth }, { inkRim: 0.42, poolStrength: 0.2 }), arms, true);
  batch("hands", human.hand.translate(0, WRIST_Y, 0), skin, arms, false, skinColors.flatMap(color => [color, color]));

  const djHeads = djs.map(r => r.head);
  batch("headband", new THREE.TorusGeometry(0.116, 0.011, 8, 20, Math.PI).scale(1, 1.58, 1).translate(0, 0.152, 0),
    createWatercolorStandardMaterial({ color: WC_PALETTE.inkLine, roughness: 0.8 }), djHeads);
  const earcups = mergeParts([0.112, -0.112].map(x => new THREE.CylinderGeometry(0.044, 0.044, 0.038, 16)
    .rotateZ(Math.PI / 2).translate(x, 0.152, 0)));
  batch("earcups", earcups, accent, djHeads, false, djs.map(() => "#4B769E"));
  const scanner = mergeParts([
    new THREE.BoxGeometry(0.034, 0.036, 0.094).rotateX(0.18).translate(0.02, WRIST_Y - 0.05, 0.038),
    new THREE.BoxGeometry(0.059, 0.098, 0.032).translate(0.02, WRIST_Y - 0.078, 0.086),
  ]);
  batch("scanner", scanner, createWatercolorStandardMaterial({ color: "#4D8B80", roughness: 0.75 }),
    rigs.filter(r => r.reception).map(r => r.rightArm));
  const shaker = mergeParts([
    new THREE.CylinderGeometry(0.035, 0.027, 0.122, 16).translate(0, -0.015, 0),
    new THREE.CylinderGeometry(0.019, 0.035, 0.026, 16).translate(0, 0.059, 0),
    new THREE.CylinderGeometry(0.021, 0.021, 0.024, 16).translate(0, 0.084, 0),
  ]).rotateX(0.95).translate(0.035, WRIST_Y - 0.05, 0.028);
  batch("shaker", shaker, createWatercolorStandardMaterial({ color: "#C8C4BA", roughness: 0.65 }),
    rigs.filter(r => r.bar).map(r => r.rightArm));
  batch("marker", new THREE.RingGeometry(0.3, 0.38, 24).rotateX(-Math.PI / 2).translate(0, 0.018, 0),
    new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.62, depthWrite: false }), roots, false, accentColors);

  // Station positions only change when the rigs are rebuilt. Keep the two
  // ground-level batches out of the per-frame matrix uploads.
  const animated = batches.filter(batch => batch.pivots !== roots);
  return { group, animated, dispose() {
    for (const { mesh } of batches) { mesh.dispose(); mesh.geometry.dispose(); }
    for (const material of materials) material.dispose();
    fabric.dispose();
  } };
}

export function ArticulatedStaff({ staff, objects, levels, liveFrameRef }: {
  staff: SceneStaff[]; objects: SceneObject[]; levels?: Manifest["scene"]["floor_levels"];
  liveFrameRef: RefObject<LiveFrameData | null>;
}) {
  const rigs = useMemo(() => {
    const walkable = levels?.filter(level => level.walkable);
    return staff.map((person,i) => staffRig(person, staffFacingYaw(person, objects),
      floorLevelAt(walkable, { x: person.position[0], y: person.position[1] }),i));
  }, [staff, objects, levels]);
  const scene = useMemo(() => rigs.length ? staffBatches(rigs) : null, [rigs]);
  useEffect(() => () => scene?.dispose(), [scene]);
  useFrame(({ clock }) => {
    if (!scene) return;
    for (const rig of rigs) {
      animateStaff(rig, clock.elapsedTime, liveFrameRef.current);
      rig.root.updateMatrixWorld(true);
    }
    for (const { mesh, pivots } of scene.animated) {
      for (let i = 0; i < pivots.length; i++) mesh.setMatrixAt(i, pivots[i].matrixWorld);
      mesh.instanceMatrix.needsUpdate = true;
    }
  });
  return scene && <primitive object={scene.group} />;
}
