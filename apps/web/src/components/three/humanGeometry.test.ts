import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { humanGeometry } from "./humanGeometry.ts";
import { guestKind, heightScale, peopleGeometry, staffKind } from "./peopleGeometry.ts";
import { humanKinds, humanProfiles } from "./humanProfiles.ts";

test("시간 이동과 입퇴장으로 인스턴스 순서가 바뀌어도 인물별 메시와 키가 유지됩니다",()=>{
  for(const staff of [false,true]){
    const {base,apply}=peopleGeometry("distance",staff);
    const choose=staff?staffKind:guestKind;
    const kinds=Array.from({length:staff?4:8},(_,i)=>choose(i));
    assert.equal(new Set(kinds).size,kinds.length);
    for(const key of ["head","hair","torso"] as const){
      const mesh=new THREE.InstancedMesh(base[key],[],128);
      apply(mesh,0,kinds[0]);
      mesh.count=0;
      for(let i=0;i<128;i++){
        const kind=choose(127-i);
        apply(mesh,i,kind);
        assert.ok(Math.abs(1.655*heightScale(kind)-humanProfiles[kind].height)<.001);
        const pose=new THREE.Mesh(base[key],[]);
        mesh.getMorphAt(i,pose);
        const index=staff?kinds.indexOf(kind):humanKinds.indexOf(kind);
        assert.deepEqual(pose.morphTargetInfluences,Array.from({length:kinds.length-1},(_,j)=>Number(j+1===index)));
      }
      mesh.dispose();
    }
    Object.values(base).forEach(part=>part.dispose());
  }
});

for (const kind of humanKinds) {
  for (const detail of ["full", "distance"] as const) {
    test(`${kind} ${detail} 인체의 표면, UV 이음매와 한 사람당 삼각형 예산을 검증합니다`, () => {
      const body = humanGeometry(detail, kind);
      let total = 0;
      for (const [name, part] of Object.entries(body)) {
        const { position, normal, color, uv } = part.attributes;
        const indices = part.index!.array;
        total += indices.length / 3 * (["torso", "head", "hair"].includes(name) ? 1 : 2);
        for (const attribute of [position, normal, color, uv]) {
          assert.equal(attribute.count, position.count);
          assert.ok(attribute.array.every(Number.isFinite));
        }
        assert.ok(color.array.every(v => v >= 0 && v <= 1));
        assert.ok(color.array.some(v => v < .95));
        const seams = new Map<number, number>();
        const n = new THREE.Vector3();
        for (let i = 0; i < position.count; i++) {
          assert.ok(Math.abs(n.fromBufferAttribute(normal, i).length() - 1) < 1e-5);
          if (uv.getX(i) === 0) seams.set(uv.getY(i), i);
          if (uv.getX(i) !== 2) continue;
          const j = seams.get(uv.getY(i))!;
          assert.ok(j !== undefined);
          for (const attribute of [position, normal, color]) {
            assert.deepEqual(n.fromBufferAttribute(attribute, i).toArray(), n.fromBufferAttribute(attribute, j).toArray());
          }
        }
        assert.ok(seams.size);
        const ab = new THREE.Vector3(), ac = new THREE.Vector3(), a = new THREE.Vector3();
        for (let i = 0; i < indices.length; i += 3) {
          const x = indices[i], y = indices[i + 1], z = indices[i + 2];
          a.fromBufferAttribute(position, x);
          ab.fromBufferAttribute(position, y).sub(a);
          ac.fromBufferAttribute(position, z).sub(a);
          assert.ok(ab.cross(ac).lengthSq() > 1e-14, `${name} 삼각형 ${i / 3}`);
          const area = (uv.getX(y) - uv.getX(x)) * (uv.getY(z) - uv.getY(x))
            - (uv.getX(z) - uv.getX(x)) * (uv.getY(y) - uv.getY(x));
          assert.ok(Math.abs(area) > 1e-8, `${name} UV ${i / 3}`);
        }
        part.dispose();
      }
      assert.ok(total <= (detail === "full" ? 3500 : 1900), `삼각형 ${total}개`);
    });
  }

  test(kind + " 거리에 따라 그물망을 바꿔도 관절 연결점, 키와 발바닥 위치가 유지됩니다", () => {
    const close = humanGeometry("full", kind), distant = humanGeometry("distance", kind);
    for (const key of Object.keys(close) as (keyof typeof close)[]) {
      const near = close[key], far = distant[key];
      near.computeBoundingBox();
      far.computeBoundingBox();
      assert.ok(far.index!.count < near.index!.count);
      for (const edge of ["min", "max"] as const) {
        assert.ok(Math.abs(near.boundingBox![edge].y - far.boundingBox![edge].y) < 1e-5);
        assert.ok(Math.abs(near.boundingBox![edge].z - far.boundingBox![edge].z) < .005);
      }
    }
    for (const parts of [close, distant]) {
      const min = (name: keyof typeof parts) => parts[name].boundingBox!.min.y;
      assert.ok(Math.abs(min("arm") + .425) < 1e-5);
      assert.ok(Math.abs(min("hand") + .115) < 1e-5);
      assert.ok(min("thigh") < -.36 && parts.shin.boundingBox!.max.y > 0);
      assert.ok(Math.abs(min("shin") + .425) < 1e-5);
      assert.ok(Math.abs(parts.hair.boundingBox!.max.y + .54 + .36 - min("shin") - 1.655) < 1e-5);
      assert.ok(parts.head.boundingBox!.max.z > .12 && parts.shin.boundingBox!.max.z > .15);
      Object.values(parts).forEach(part => part.dispose());
    }
  });
}

for (const detail of ["full", "distance"] as const) {
  test(detail + " 인물 여덟 종류는 인스턴스에 사용할 인덱스와 관절을 공유하고 얼굴·의상·헤어 실루엣이 구분됩니다", () => {
    const variants = humanKinds.map(kind => humanGeometry(detail, kind));
    assert.equal(variants.length, 8);
    assert.equal(new Set(humanKinds.map(kind=>humanProfiles[kind].label)).size, variants.length);
    const base = variants[0];
    for (const key of Object.keys(base) as (keyof typeof base)[]) {
      const shapes = new Set<string>();
      for (const body of variants) {
        assert.equal(body[key].attributes.position.count, base[key].attributes.position.count);
        assert.deepEqual(body[key].index!.array, base[key].index!.array);
        assert.deepEqual(body[key].attributes.color.array, base[key].attributes.color.array);
        shapes.add(body[key].attributes.position.array.join(","));
      }
      assert.equal(shapes.size, ["torso", "hair", "head"].includes(key) ? 8 : 1, key);
    }
    for (const body of variants) Object.values(body).forEach(g => g.dispose());
  });
}
