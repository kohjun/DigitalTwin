import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { Floor } from "./api";
import { catalogHeightChange, catalogMountOffset, findCatalogItem, makeObject, matchesCatalog } from "./catalog.ts";
import { plantGeometry } from "../components/three/plantGeometry.ts";

const floor: Floor = {
  id: "ground", name: "1층", elevation_m: 0,
  openings: [], columns: [], fixed_objects: [], floor_zones: [],
  overhead_obstructions: [], no_go_zones: [], safety_assets: [],
  spaces: [
    { id: "hall", name: "홀", kind: "hall", boundary: [[0, 0], [6, 0], [6, 5], [0, 5]],
      ceiling_m: 3.6, clear_height_m: 3.6, source: "measured" },
    { id: "room", name: "방", kind: "room", boundary: [[6, 0], [9, 0], [9, 5], [6, 5]],
      ceiling_m: 2.7, clear_height_m: 2.4, source: "measured" },
  ],
};

test("실내 장식 다섯 종은 검색과 회전이 가능하고 보행을 막지 않는다", () => {
  for (const [key, keyword, width, depth, height, mount] of [
    ["pendant_lamp", "천장등", .38, .38, .78, 2.82],
    ["framed_art", "액자", .78, .055, .98, 1.1],
    ["linen_curtain", "커튼", 1.8, .16, 2.35, .15],
    ["wall_sconce", "벽등", .2, .17, .36, 1.7],
    ["woven_rug", "러그", 1.8, 1.2, .018, 0],
  ] as const) {
    const preset = findCatalogItem(key);
    assert.ok(preset && matchesCatalog(preset, keyword));
    assert.equal(preset.group, "decor");
    const item = makeObject(preset, [3, 2], 1, 90, floor);
    assert.equal(item.type, "prop");
    assert.equal(item.label, preset.label + " 2");
    assert.equal(item.model_preset, key);
    assert.equal(item.height_m, height);
    assert.equal(item.mount_offset_m, mount);
    assert.equal(item.blocks_walking, false);
    assert.equal(item.color, preset.color);
    assert.deepEqual(item.footprint, { shape: "rect", center: [3, 2], size: [width, depth], rotation_deg: 90 });
  }
});

test("관엽 화분은 기존 대형 화분과 따로 검색되며 도기와 잎이 보행 경계 안에 있다", () => {
  const preset = findCatalogItem("plant_indoor")!;
  assert.ok(matchesCatalog(preset, "관엽"));
  const item = makeObject(preset, [3, 2], 0, 0, floor);
  assert.equal(item.blocks_walking, true);
  assert.equal(item.mount_offset_m, 0);
  assert.equal(item.model_preset, "plant_indoor");
  assert.equal(findCatalogItem("plant_tall")?.modelPreset, "plant_tall");
  for (const [w, d, h] of [[...preset.size, preset.height], [.54, .84, 1.15]]) {
    const { foliage, pot } = plantGeometry(w, d, h);
    for (const part of [foliage, pot]) {
      part.computeBoundingBox();
      const { min, max } = part.boundingBox!;
      assert.ok(min.y >= 0 && max.y <= h + .0001);
      assert.ok(Math.max(-min.x, max.x) <= w / 2 + .0001);
      assert.ok(Math.max(-min.z, max.z) <= d / 2 + .0001);
      assert.ok(part.attributes.normal.array.every(Number.isFinite));
      part.dispose();
    }
  }
});

test("설치 높이는 배치한 방의 사용 가능 높이를 따르고 기존 가구는 바닥에 놓인다", () => {
  const lamp = findCatalogItem("pendant_lamp")!;
  const offset = catalogMountOffset(lamp, [7, 3], floor);
  assert.ok(offset + lamp.height <= 2.4 && offset + lamp.height >= 2.399);
  assert.equal(catalogMountOffset(lamp, [1, 1]), 2.22);
  assert.equal(catalogMountOffset(findCatalogItem("linen_curtain")!, [7, 3], floor), .05);
  assert.equal(catalogMountOffset(findCatalogItem("floor_lamp")!, [1, 1], floor), 0);
});

test("펜던트 길이 편집은 천장 고정과 수동 설치 높이를 구분한다", () => {
  const item = makeObject(findCatalogItem("pendant_lamp")!, [3, 2], 0, 0, floor);
  assert.deepEqual(catalogHeightChange(item, 1, floor), { height_m: 1, mount_offset_m: 2.6 });
  assert.deepEqual(catalogHeightChange({ ...item, mount_offset_m: 1.9 }, 1, floor), { height_m: 1 });
  assert.deepEqual(catalogHeightChange({ ...item, support_zone_id: "step" }, 1, floor), { height_m: 1 });
});
