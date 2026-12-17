import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { createPlayerRig } from "./playerRig.ts";
import { humanKinds, humanProfiles } from "../three/humanProfiles.ts";

function rigForTest() {
  return createPlayerRig([new THREE.MeshStandardMaterial(), new THREE.MeshStandardMaterial()], 1.75);
}

test("8가지 둘러보기 인물의 의상과 키가 선택과 일치하고 이동할 때 발이 바닥에 닿는다", () => {
  const point = new THREE.Vector3();
  assert.equal(humanKinds.length, 8);
  for (const kind of humanKinds) {
    const profile = humanProfiles[kind];
    const rig = createPlayerRig([new THREE.MeshStandardMaterial(), new THREE.MeshStandardMaterial()], profile.height, kind);
    const { mesh } = rig;
    const { color, position } = mesh.geometry.attributes;
    const tint = new THREE.Color(profile.top);
    assert.ok(Math.abs(color.getX(0) / tint.r - color.getY(0) / tint.g) < 1e-6, kind);
    assert.ok(Math.abs(color.getY(0) / tint.g - color.getZ(0) / tint.b) < 1e-6, kind);
    for (const speed of [0, 1.5, 3]) {
      for (let step = 0; step < (speed ? 10 : 1); step++) {
        rig.pose(.5, speed / 20, speed, step * 50);
        mesh.updateMatrixWorld(true);
        let floor = Infinity, crown = -Infinity;
        for (let i = 0; i < position.count; i++) {
          mesh.getVertexPosition(i, point).applyMatrix4(mesh.matrixWorld);
          floor = Math.min(floor, point.y);
          crown = Math.max(crown, point.y);
        }
        assert.ok(Math.abs(floor) < .001, kind);
        if (!speed) assert.ok(Math.abs(crown - profile.height) < .002, kind);
      }
    }
    rig.dispose();
    mesh.material.forEach(m => m.dispose());
  }
});

test("플레이어의 옷과 피부는 한 골격을 공유하고 모든 관절의 스킨 가중치 합은 1이다", () => {
  const rig = rigForTest();
  const { mesh } = rig;
  assert.ok(mesh.isSkinnedMesh);
  assert.equal(mesh.geometry.groups.length, 2);
  assert.equal(mesh.skeleton.bones.length, 15);
  const { position, skinWeight, skinIndex, uv, color } = mesh.geometry.attributes;
  assert.equal(position.count, uv.count);
  assert.equal(position.count, color.count);
  const blended = new Set<string>();
  for (let i = 0; i < position.count; i++) {
    const a = skinWeight.getX(i), b = skinWeight.getY(i);
    assert.ok(a >= 0 && b >= 0 && Math.abs(a + b - 1) < 1e-6);
    assert.ok(mesh.skeleton.bones[skinIndex.getX(i)]);
    const joint = mesh.skeleton.bones[skinIndex.getY(i)];
    assert.ok(joint);
    if (a * b > 0) blended.add(joint.name);
  }
  assert.equal(blended.size, mesh.skeleton.bones.length - 1);
  rig.dispose();
  mesh.material.forEach(m => m.dispose());
});

test("기립 높이는 1.75m이고 걷기와 달리기에서 지지하는 발은 바닥을 뚫지 않는다", () => {
  const rig = rigForTest();
  const { mesh } = rig;
  const point = new THREE.Vector3();
  mesh.position.set(3, .45, -5);
  mesh.rotation.y = 1.1;
  for (const speed of [0, 1.5, 3]) {
    for (let frame = 0; frame < 28; frame++) {
      rig.pose(.3, speed / 30, speed, frame * 1000 / 30);
      mesh.updateMatrixWorld(true);
      let bottom = Infinity, top = -Infinity;
      for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
        mesh.getVertexPosition(i, point).applyMatrix4(mesh.matrixWorld);
        bottom = Math.min(bottom, point.y);
        top = Math.max(top, point.y);
      }
      assert.ok(Math.abs(bottom - .45) < .001);
      if (!speed) assert.ok(Math.abs(top - bottom - 1.75) < .002);
    }
  }
  rig.dispose();
  mesh.material.forEach(m => m.dispose());
});
