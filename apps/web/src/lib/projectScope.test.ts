import assert from "node:assert/strict";
import test from "node:test";
import {parseTeamPath,teamPath,type TeamRequest} from "./projectScope.ts";
import {syncSceneKey} from "./syncSceneKey.ts";
import type {Connection} from "../components/archviz/connected-types.ts";

const venue="a41f59a5-e365-4eee-aea3-6e6affc84d62";
const choice="4c9cb508-cbe9-4818-b30a-20f4d3dd010a";
const draft={venue,choice,revision:0};

test("팀 링크는 발행본과 저장한 배치 버전을 구분하고 로그인 후에도 정확한 화면을 유지한다",()=>{
  const links:TeamRequest[]=[{venue,edition:1,view:"sheet"},{venue,edition:2,view:"walk",floor:0},{...draft,view:"walk"}];
  for(const link of links)assert.deepEqual(parseTeamPath(teamPath(link,link.view)),link);
  for(const bad of ["//example.org","/?project="+venue+"&teamView=walk&edition=-1",
    teamPath(draft,"walk").replace("revision=0","revision=NaN"),teamPath(draft,"sheet"),
    teamPath(links[0],"sheet")+"&edition=2",teamPath(links[0],"sheet")+"&next=https://example.org"])
    assert.equal(parseTeamPath(bad),undefined);
});

test("경로는 발행본, 구형 개별 층과 배치별로 분리하며 미리보기 주소는 무시한다",()=>{
  const published={venue,edition:1};
  const editionId=venue+"/v1";
  const original=syncSceneKey(published,{editionId},"legacy");
  assert.equal(original,syncSceneKey(published,{editionId},"another"));
  assert.notEqual(original,syncSceneKey(published,{editionId:editionId+"/floor/1"},"legacy"));
  assert.notEqual(original,syncSceneKey({...published,edition:2},{editionId},"legacy"));
  assert.notEqual(original,syncSceneKey(draft,{},"legacy"));
  assert.notEqual(syncSceneKey(draft,{},"x"),syncSceneKey({...draft,revision:1},{},"x"));
});

test("같은 단층 배치는 프로젝트와 배치 편집기에서 내 경로를 이어 볼 수 있다",()=>{
  const editor={venue,layout:"32400d0f-e088-4ae6-a740-2811c12d839f",revision:0};
  const fromProject={...editor,choice};
  assert.equal(teamPath(editor,"walk"),"/layouts/"+editor.layout+"?teamView=walk&revision=0");
  assert.equal(teamPath(fromProject,"walk"),teamPath(draft,"walk"));
  assert.equal(syncSceneKey(editor,{},"a"),syncSceneKey(fromProject,{},"b"));
  const connection={levels:[{yard:null}],flights:[]} as unknown as Connection;
  assert.equal(syncSceneKey(editor,{},"a"),syncSceneKey(fromProject,{connection},"b"));
});

test("같은 배치 버전에서도 연결한 층의 통행 구조나 가구 위치가 바뀌면 경로를 섞지 않는다",()=>{
  function scene(url:string,x:number,rise:number){
    const level={floor:{spaces:[]},doc:{objects:[{footprint:{center:[x,1]},glb_url:url}]},offset:[0,0]};
    const connection={levels:[{...level,elevation:0},{...level,elevation:rise}],flights:[]} as unknown as Connection;
    return syncSceneKey(draft,{connection},"fallback");
  }
  assert.equal(scene("old",2,3),scene("new",2,3));
  assert.notEqual(scene("old",2,3),scene("old",4,3));
  assert.notEqual(scene("old",2,3),scene("old",2,4));
});
