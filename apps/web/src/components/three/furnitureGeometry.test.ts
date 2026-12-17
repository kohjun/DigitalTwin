import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { furnitureGeometry, furnitureLook, isRoundTable } from "./furnitureGeometry.ts";
import { interiorSurface, projectedSurface } from "./interiorSurface.ts";
import type { Theme } from "./roomDesign.ts";

// These are upper bounds for one copy. Repetition in a tour only extends
// each material's instance matrix buffer.
const sizes = {
  chair_wood: [.46, .48, .82, 600],
  table_party: [1.6, .8, .75, 900],
  table: [.73, 1.81, .75, 900],
  table_round: [1.1, 1.1, .75, 960],
  table_high_round: [.7, .7, 1.08, 960],
  bar_counter_oak: [.8, 2.6, 1.05, 1200],
  sofa_3seat: [2.1, .88, .78, 2800],
  armchair: [.76, .74, .82, 1600],
};

function checkShape(preset: string, [w, d, h, budget]: number[], theme?: Theme) {
  const label = [theme, preset].join(" ");
  const parts = furnitureGeometry(preset, w, d, h, theme)!;
  const surface = theme ? furnitureLook(preset, theme)?.surface : interiorSurface(preset);
  assert.ok(surface, label);
  const body = projectedSurface(parts.body, surface);
  assert.ok(body.attributes.uv.array.every(Number.isFinite), label);
  assert.equal(parts.glow, null);
  const bounds = new THREE.Box3();
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3();
  let triangles = 0;
  const profile: string[] = [];
  for (const g of [body, parts.accent]) {
    assert.equal(g.groups.length, 0, label);
    assert.equal(g.index, null, label);
    g.computeBoundingBox();
    bounds.union(g.boundingBox!);
    const {position, normal} = g.attributes;
    assert.equal(position.count, normal.count, label);
    assert.ok(normal.array.every(Number.isFinite), label);
    triangles += position.count / 3;
    profile.push([position.count, ...g.boundingBox!.min.toArray(), ...g.boundingBox!.max.toArray()].join("/"));
    for (let i = 0; i < position.count; i += 3) {
      a.fromBufferAttribute(position, i);
      b.fromBufferAttribute(position, i+1).sub(a);
      c.fromBufferAttribute(position, i+2).sub(a);
      n.fromBufferAttribute(normal, i);
      assert.ok(b.cross(c).dot(n) > 1e-10, label + " 면적이 없거나 법선이 뒤집힌 삼각형 " + i);
    }
    g.dispose();
  }
  parts.body.dispose();
  assert.ok(triangles <= budget, label + " 삼각형 " + triangles + "개");
  assert.ok(bounds.min.distanceTo(new THREE.Vector3(-w/2, 0, -d/2)) < .0001, label);
  assert.ok(bounds.max.distanceTo(new THREE.Vector3(w/2, h, d/2)) < .0001, label);
  return profile.join("/");
}

for (const [preset, size] of Object.entries(sizes)) {
  test(`${preset} 가구의 실측 크기, 표면, 두 재질 병합과 삼각형 상한`, () => {
    checkShape(preset, size);
  });
}

test("방별 스타일을 바꿔도 가구의 실측 경계와 높이가 같고 표면과 실루엣만 달라진다", () => {
  const themed = {
    ...sizes,
    bar_stool: [.42, .4, .95, 600],
    banquet_chair: [.46, .48, .82, 600],
    banquet_round: [1.8, 1.8, .75, 960],
  };
  for (const [preset, size] of Object.entries(themed)) {
    assert.equal(furnitureLook(preset), undefined);
    const outlines = new Set<string>(), finishes = new Set<string>();
    for (const theme of ["natural", "modern", "lounge", "gallery"] as const) {
      const look = furnitureLook(preset, theme)!;
      assert.match(look.body, /^#[a-f0-9]{6}$/);
      assert.match(look.accent, /^#[a-f0-9]{6}$/);
      finishes.add([look.body, look.accent, look.surface].join("/"));
      outlines.add(checkShape(preset, size, theme));
    }
    assert.equal(outlines.size, 4, preset);
    assert.equal(finishes.size, 4, preset);
  }
  assert.equal(furnitureLook("custom_glb", "gallery"), undefined);
  assert.equal(furnitureGeometry("custom_glb", 1, 1, 1, "natural"), null);
});

test("같은 방에서 한 가구의 디자인, 본체 색상과 재질을 독립적으로 바꾼다",()=>{
  for (const preset of [...Object.keys(sizes),"bar_stool","banquet_chair","banquet_round"]) {
    const original=furnitureLook(preset,"modern")!;
    const themed=furnitureLook(preset,"lounge")!;
    const custom={style:"lounge" as const,color:"#2a735c",material:"leather" as const};
    const edited=furnitureLook(preset,"modern",custom)!;
    assert.equal(edited.theme,"lounge");
    assert.equal(edited.accent,themed.accent);
    assert.deepEqual(edited.frame,themed.frame);
    assert.equal(edited.body,custom.color);
    assert.equal(edited.surface,"leather");
    assert.deepEqual(furnitureLook(preset,"modern",{style:"lounge"}),themed);
    assert.deepEqual(furnitureLook(preset,"modern",{color:custom.color}),{...original,body:custom.color});
    assert.deepEqual(furnitureLook(preset,"gallery",custom),edited);
    assert.deepEqual(furnitureLook(preset,undefined,custom),edited);
    assert.deepEqual(furnitureLook(preset,"modern",{}),original);
    assert.deepEqual(furnitureLook(preset,"modern"),original);
  }
});

test("여섯 가지 본체 재질은 표면 맵과 반사 특성만 바꾸고 프레임을 유지한다",()=>{
  const preset="chair_wood",theme="gallery";
  const original=furnitureLook(preset,theme)!;
  const roughness=new Set<number>();
  for(const material of ["oak","linen","stone","concrete","leather","metal"] as const) {
    const look=furnitureLook(preset,theme,{material})!;
    assert.equal(look.body,original.body);
    assert.equal(look.accent,original.accent);
    assert.equal(look.surface,material);
    assert.equal(look.theme,theme);
    assert.deepEqual(look.frame,original.frame);
    assert.equal(look.metalness>.5,material==="metal");
    roughness.add(look.roughness);
  }
  assert.equal(roughness.size,6);
  assert.equal(furnitureLook("screen",theme,{color:"#abdea1"}),undefined);
  assert.equal(furnitureLook(preset,undefined,{material:"leather"})?.surface,"leather");
  assert.equal(furnitureLook(preset,undefined,{}),undefined);
});

test("카페 의자는 네 발로 지지되고 원형 테이블 아래는 중앙 기둥 주변이 비어 있습니다", () => {
  const chair = furnitureGeometry("chair_wood", .46, .48, .82)!;
  const feet = new Set<string>();
  const leg = chair.accent.attributes.position;
  for (let i = 0; i < leg.count; i++) {
    if (Math.abs(leg.getY(i)) > .0001) continue;
    const x = leg.getX(i), z = leg.getZ(i);
    assert.ok(Math.abs(Math.abs(x) - .46*.43) < .017);
    assert.ok(Math.abs(Math.abs(z) - .48*.39) < .017);
    feet.add([Math.sign(x),Math.sign(z)].join("/"));
  }
  assert.equal(feet.size, 4);
  const table = furnitureGeometry("table_round", 1.1, 1.1, .75)!;
  table.body.computeBoundingBox();
  assert.ok(table.body.boundingBox!.min.y > .69);
  const support = table.accent.attributes.position;
  for (let i = 0; i < support.count; i++) {
    if (support.getY(i) > .10) assert.ok(Math.hypot(support.getX(i), support.getZ(i)) < .21);
  }
  for (const parts of [chair,table]) {
    parts.body.dispose();
    parts.accent.dispose();
  }
  assert.equal(isRoundTable("table_high_round"), true);
  assert.equal(isRoundTable("table_party"), false);
  assert.equal(furnitureGeometry("dimension_block", 1, 1, 1), null);
});
