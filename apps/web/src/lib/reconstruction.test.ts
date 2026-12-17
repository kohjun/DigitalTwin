import assert from "node:assert/strict";
import test from "node:test";
import { decodeReconstruction, stationScene } from "./reconstruction.ts";
import { capturePaths } from "./capturePath.ts";

function fixture(patch = {}, frames?: {rotation: number[]; photoBytes: number}[]) {
  const stations = [1,2].map(id => ({
    id, start:id, end:id+1, extracted:3, path:[[0,0,0],[1,0,0],[2,0,0]],
    center:[1,0,0], rotation:id===1 ? [1,0,0,0,1,0,0,0,1] : [0,0,-1,0,1,0,1,0,0],
    width:480,height:860,fx:100,fy:100,cx:240,cy:430,focus:3,photoBytes:4,
    offsets:[[-1,0,0],[1,0,0]], frames,
  }));
  const json = JSON.stringify({version:1,stations,links:[{a:1,b:2,tracks:37}],points:48,
    error:1.1,missing:[3],cloud:[[0,0,1,255,0,0]],count:2,previewCount:1,...patch});
  const start = 8 + Math.ceil(json.length/4)*4;
  const data = new Uint8Array(start+120+8+(frames?.length ?? 0)*8);
  data.set([71,77,82,49]);
  new DataView(data.buffer).setUint32(4,start-8,true);
  data.set(new TextEncoder().encode(json.padEnd(start-8)),8);
  new Float32Array(data.buffer,start,30).set([
    4,0,1,1,2,3,4,5,6,0,
    2,0,3,1,2,3,4,5,6,0,
    8,0,8,1,2,3,4,5,6,0,
  ]);
  data.set([255,216,255,217,255,216,255,217],start+120);
  for (let i = start+128; i < data.length; i+=4) data.set([255,216,255,217],i);
  return data.buffer;
}

test("촬영 위치와 방향, 기준 사진을 동시에 바꾸고 낮은 해상도의 이동 모델을 생략한다",()=>{
  const frames = [0,1,2].map(() => ({rotation:[0,0,-1,0,1,0,1,0,0], photoBytes:4}));
  const model = decodeReconstruction(fixture({},frames));
  const scene = stationScene(model,0,0);
  assert.deepEqual([...new Float32Array(scene.splats.buffer).slice(0,3)],[-1,0,4]);
  assert.equal(scene.photo,model.sequences[0][0]);
  assert.equal(scene.splats.length,80);
  assert.throws(()=>stationScene(model,0,3),RangeError);
  assert.throws(()=>decodeReconstruction(fixture({},frames.slice(1))),/gmap/);
  assert.throws(()=>decodeReconstruction(fixture({},frames).slice(0,-1)),/gmap/);
  assert.throws(()=>decodeReconstruction(fixture({},[...frames.slice(1),{rotation:[],photoBytes:4}])),/gmap/);
});

test("검수한 연속 구간만 연결하고 촬영 공백과 구형 파일에서는 가짜 시점을 만들지 않는다",()=>{
  const model = decodeReconstruction(fixture());
  assert.deepEqual(capturePaths(model,true).paths.map(p=>p.length),[1,1]);
  model.stations = [1,2,3,4].map(id=>({...model.stations[0],id}));
  model.sequences = [7,14,14,13].map(n=>Array.from({length:n},()=>new Blob()));
  const { paths, presets, initial } = capturePaths(model,true);
  assert.deepEqual(paths.map(p=>p.length),[32,10]);
  assert.deepEqual(presets.map(p=>paths[p.path][p.position].frame),[3,8,7,6]);
  assert.equal(initial,presets[1]);
  assert.deepEqual(capturePaths(model,false).paths.map(p=>p.length),[7,14,14,13]);
});

test("공유 모델에서 기준 카메라별 깊이 정렬과 타원 방향을 바꾸고 이동용 모델을 분리한다",()=>{
  const model = decodeReconstruction(fixture());
  const a = new Float32Array(stationScene(model,0).splats.buffer);
  const b = new Float32Array(stationScene(model,1).splats.buffer);
  assert.deepEqual([...a.slice(0,3)],[1,0,3]);
  assert.deepEqual([...b.slice(0,9)],[-1,0,3,6,-5,-3,4,2,1]);
  assert.deepEqual([...b.slice(20,23)],[-8,0,7]);
  assert.equal(model.world[0],4);
  assert.equal(model.photos.length,2);
});

test("구간 단절, 잘못된 사진 크기, 등록 중복 및 잘린 파일을 거부한다",()=>{
  for (const data of [fixture({links:[]}),fixture({missing:[1]}),fixture({count:3}),
    fixture({links:[{a:1,b:3,tracks:40}]}),fixture().slice(0,-1),new ArrayBuffer(4)]) {
    assert.throws(()=>decodeReconstruction(data),/gmap/);
  }
});

test("다른 구간의 카메라 뒤와 시야 밖 가우시안이 이동 중 화면을 덮지 않는다",()=>{
  const model = decodeReconstruction(fixture());
  model.world[2] = -1;
  model.world[10] = 500;
  const scene = stationScene(model,0);
  assert.ok(scene.splats.slice(0,80).every(n => n === 0));
});
