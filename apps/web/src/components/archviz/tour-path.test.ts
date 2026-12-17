import test from "node:test";
import assert from "node:assert/strict";
import type {Floor,LayoutDoc} from "@/lib/api";
import {connectedWalk,suggestStair} from "./connected-walk.ts";
import type {Level} from "./connected-types.ts";
import {guidedPath,pathChapters,pathStorageKey,poseAt,readPath,trace} from "./tour-path.ts";
import {houseWalk} from "./house-walk.ts";
import {goToSpot,startWalking} from "./walk-map.ts";

function level(i:number):Level{
  return {floor:{spaces:[{id:"a",kind:"room",ceiling_m:3,boundary:[[0,0],[10,0],[10,7],[0,7]]}]} as Floor,
    doc:{} as LayoutDoc,name:(i+1)+"층",offset:[0,0],elevation:3.2*i};
}

test("모든 연결 형식에서 실제 보행 좌표로 위층까지 촬영하고 중간 지점에서 재생한다",()=>{
  for(const kind of ["straight","ramp","turn","switchback","spiral","lift"] as const){
    const levels=[level(0),level(1)];
    const {flight,offset}=suggestStair(levels[0],levels[1],[],0,undefined,kind)!;
    levels[1].offset=offset;
    const map=connectedWalk({levels,flights:[flight]});
    const path=guidedPath(map);
    assert.ok(path,kind);
    assert.equal(poseAt(path,0).point.level,0);
    assert.equal(poseAt(path,1).point.level,1);
    assert.equal(poseAt(path,1).point.height,levels[1].elevation);
    assert.deepEqual(pathChapters(path).map(c=>c.level),[0,1]);
    const mid=path.frames.find(f=>f.point.stairProgress && f.point.stairProgress>.4)!;
    const sampled=poseAt(path,mid.time/path.duration);
    assert.ok(Math.abs(sampled.point.height-mid.point.height)<1e-4);
    assert.ok(Math.hypot(map.spots[1].point.x-path.frames.at(-1)!.point.x,
      map.spots[1].point.y-path.frames.at(-1)!.point.y)<.27);
  }
});

test("연결된 세 층의 별도 계단 사이에서 벽을 가로지르지 않고 컷 전환한다",()=>{
  const levels=[level(0),level(1),level(2)];
  const a=suggestStair(levels[0],levels[1],[],0)!;
  levels[1].offset=a.offset;
  const b=suggestStair(levels[1],levels[2],[a.flight],1)!;
  levels[2].offset=b.offset;
  const path=guidedPath(connectedWalk({levels,flights:[a.flight,b.flight]}))!;
  assert.deepEqual(pathChapters(path).map(s=>s.level),[0,1,1,2]);
  const i=path.frames.findIndex(f=>f.cut);
  assert.ok(i>0);
  const at=path.frames[i].time;
  assert.deepEqual(poseAt(path,(at-.01)/path.duration).point,path.frames[i-1].point);
  assert.equal(poseAt(path,1).point.level,2);
});

test("직접 걷기 기록은 정지 구간을 보존하고 순간 이동과 수동 지점을 구분한다",()=>{
  const visitor=startWalking(houseWalk())!;
  const route=trace(visitor);
  const start=visitor.point.x;
  visitor.point={...visitor.point,x:start+.1};
  route.sample(visitor,10,"mark");
  goToSpot(visitor,visitor.map.spots[2]);
  route.sample(visitor,11,"cut");
  const path=route.finish(visitor,12);
  assert.equal(poseAt(path,.6).point.x,start);
  assert.equal(poseAt(path,10.999/12).point.level,0);
  assert.equal(poseAt(path,11/12).point.level,1);
  assert.deepEqual(pathChapters(path).map(m=>m.time),[0,10,11]);
  const stored=readPath(JSON.stringify(path),2)!;
  assert.equal(stored.duration,12);
  assert.equal(readPath(JSON.stringify(path),1),undefined);
  assert.equal(readPath("[]",2),undefined);
  assert.equal(readPath("{bad JSON",2),undefined);
  assert.equal(readPath(JSON.stringify({...path,duration:100}),2),undefined);
});

test("장면 속성 순서가 달라도 저장 경로를 열되 발행본과 다른 구조를 분리한다",()=>{
  const a=pathStorageKey([{id:"v1",level:1}]);
  assert.equal(a,pathStorageKey([{level:1,id:"v1"}]));
  assert.notEqual(a,pathStorageKey([{id:"v2",level:1}]));
  assert.notEqual(a,pathStorageKey([{id:"v1",level:2}]));
});

test("경로 길이는 2분으로 제한하고 촬영 지점에 머물러도 재생 가능하다",()=>{
  const view=startWalking(houseWalk())!;
  assert.equal(trace(view).finish(view,0).duration,1);
  const rec=trace(view);
  for(let i=1;i<120*60;i++)rec.sample(view,i/60);
  const path=rec.finish(view,130);
  assert.equal(path.duration,120);
  assert.ok(readPath(JSON.stringify(path),2));
});
