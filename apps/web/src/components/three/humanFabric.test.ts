import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { createHumanFabric } from "./humanFabric.ts";

test("fabric uses sRGB dye and linear normal and roughness data, shared across independent rigs", () => {
  const a = createHumanFabric(), b = createHumanFabric();
  assert.equal(a.map.colorSpace, THREE.SRGBColorSpace);
  assert.equal(a.normalMap.colorSpace, THREE.NoColorSpace);
  assert.equal(a.roughnessMap.colorSpace, THREE.NoColorSpace);
  let disposed = 0;
  for (const key of ["map", "normalMap", "roughnessMap"] as const) {
    const texture = a[key];
    assert.notEqual(texture, b[key]);
    assert.equal(texture.image.data, b[key].image.data);
    assert.ok(texture.image.data);
    assert.equal(texture.image.data.length, 128 * 128 * 4);
    assert.equal(texture.wrapS, THREE.RepeatWrapping);
    assert.equal(texture.wrapT, THREE.RepeatWrapping);
    assert.ok(new Set(texture.image.data).size > 3);
    texture.addEventListener("dispose", () => disposed++);
    b[key].addEventListener("dispose", () => disposed++);
  }
  a.dispose();
  assert.equal(disposed, 3);
  b.dispose();
  assert.equal(disposed, 6);
});
