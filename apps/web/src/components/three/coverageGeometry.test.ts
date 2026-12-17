import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import type { Floor, LayoutDoc } from "@/lib/api";
import { planCutRings, unseenGeometry, unseenHatch } from "./coverageGeometry.ts";

test("두 방이 일부만 공유하는 벽에서 어느 방에 연결문을 등록해도 통로를 비운다", () => {
  const floor = {
    spaces:[
      {id:"hall", boundary:[[0,0],[6,0],[6,6],[0,6]]},
      {id:"annex", boundary:[[6,0],[10,0],[10,4],[6,4]]},
    ],
    openings:[{id:"door",kind:"door",space_id:"annex",connects_to:"hall",edge_index:3,offset_m:1,width_m:1,passable:true}],
  } as unknown as Floor;
  const spans = () => planCutRings(floor, {} as LayoutDoc).map(r=>[r[0][1], r[1][1]]);
  assert.deepEqual(spans(), [[0,2],[3,4]]);
  Object.assign(floor.openings[0], {space_id:"hall",connects_to:"annex",edge_index:1,offset_m:2});
  assert.deepEqual(spans(), [[0,2],[3,4]]);
  floor.openings[0].passable = false;
  assert.deepEqual(spans(), [[0,4]]);
});

test("구조 단면에는 기둥과 회전한 칸막이를 포함하고 일반 집기는 제외한다", () => {
  const footprint = { shape:"rect", center:[2,3], size:[2,.2], rotation_deg:90 };
  const floor = {
    spaces:[{id:"only"}], columns:[{footprint:{shape:"rect",center:[1,1],size:[.4,.4]}}],
    fixed_objects:[{kind:"partition",footprint},{kind:"counter",footprint}],
  } as unknown as Floor;
  const rings = planCutRings(floor, {} as LayoutDoc);
  assert.equal(rings.length,2);
  assert.deepEqual(rings[0][0], [.8,.8]);
  assert.deepEqual(rings[1].map(p=>p[1]), [2,4,4,2]);
});

test("ㄱ자와 ㄷ자 방의 빗금을 한 메시로 그리되 홈과 방 사이를 채우지 않는다", () => {
  const geometry = unseenGeometry([
    [[0,0],[4,0],[4,2],[2,2],[2,4],[0,4]],
    [[6,0],[12,0],[12,4],[10,4],[10,2],[8,2],[8,4],[6,4]],
  ]);
  const positions = geometry.attributes.position;
  const uv = geometry.attributes.uv;
  const indices = geometry.index!.array;
  let sum = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const [a,b,c] = [indices[i],indices[i+1],indices[i+2]].map(j=>{
      const x = positions.getX(j), y = positions.getY(j);
      assert.equal(x, uv.getX(j));
      assert.equal(y, uv.getY(j));
      return { x, y };
    });
    const area = ((b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x))/2;
    assert.ok(area > 0);
    assert.ok([a,b,c].every(p=>p.x <= 4) || [a,b,c].every(p=>p.x >= 6));
    sum += area;
  }
  assert.equal(sum, 12 + 20);
  geometry.dispose();
});

test("확인하지 못한 다각형이 없거나 좌표가 잘못되면 빈 영역을 새로 만들지 않는다", () => {
  const geometry = unseenGeometry([[],[[0,0],[1,0]],[[1,0],[1,1],[NaN,2]]]);
  assert.equal(geometry.attributes.position.count, 0);
  geometry.dispose();
});

test("바닥 빗금은 공간 크기에 맞춰 반복되고 두 색 모두 반투명이다", () => {
  for (const span of [4,12,80]) {
    const map = unseenHatch(span);
    assert.equal(map.wrapS, THREE.RepeatWrapping);
    assert.equal(map.wrapT, THREE.RepeatWrapping);
    assert.ok(map.repeat.x * span >= 16 && map.repeat.x * span <= 32);
    const data = map.image.data as Uint8Array;
    const opacity = new Set(data.filter((_,i)=>i%4===3));
    assert.equal(opacity.size, 2);
    assert.ok([...opacity].every(a=>a>0 && a<255));
    map.dispose();
  }
});
