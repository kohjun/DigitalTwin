import test from "node:test";
import assert from "node:assert/strict";
import type { Floor, LayoutDoc, PlaceSketch } from "@/lib/api";
import { assemble, exits, minimumRise, withYard } from "./connect-levels.ts";
import type { Upper } from "./connected-types.ts";
import { connectedWalk } from "./connected-walk.ts";
import { columnAlignment } from "./level-scale.ts";
import type { PlacePreview } from "@/lib/api";
import { advance, goToSpot, startWalking, turn } from "./walk-map.ts";
import { insideRing } from "../walkthrough/collision.ts";

function hall(edge=0) {
  const floor={spaces:[{id:"a",name:"홀",kind:"room",boundary:[[0,0],[12,0],[12,8],[0,8]],ceiling_m:3}],
    openings:[{id:"door",kind:"door",space_id:"a",edge_index:edge,offset_m:3,width_m:2,
      height_m:2.1,connects_to:"outside",passable:true}]} as Floor;
  return {floor,doc:{} as LayoutDoc};
}
const yard={door:"door",width:6,depth:4};

test("기둥 세 개가 일치하는 추정층만 좌표 이동과 무관하게 방향·배율을 보정한다",()=>{
  const reference=hall().floor,photo=hall().floor;
  const columns=(points:number[][])=>points.map(center=>({source:"drawing",footprint:{shape:"rect",center}})) as Floor["columns"];
  reference.columns=columns([[1,2],[5,2],[1,8]]);
  photo.columns=columns([[4,10],[4,8],[7,10]]);
  photo.spaces[0].source="estimated";
  const preview={floor:photo} as PlacePreview;
  assert.deepEqual(columnAlignment(reference,preview),{turn:90,scale:2});
  photo.spaces[0].source="drawing";
  assert.equal(columnAlignment(reference,preview),undefined);
  photo.spaces[0].source="estimated";
  photo.columns=columns([[4,10],[4,8],[7.2,10]]);
  assert.equal(columnAlignment(reference,preview),undefined);
  reference.columns=columns([[0,0],[2,0],[0,2],[2,2]]);
  photo.columns=reference.columns;
  assert.equal(columnAlignment(reference,preview),undefined);
});
const up:Upper={...hall(),sketch:{} as PlaceSketch,name:"2층",rise:3.16,bottom:[2,2],top:[6,2],axis:[1,0],run:4,width:1};

test("계단 끝에서 올려다보던 시선을 되돌리고 직접 조작한 시선은 유지한다",()=>{
  const {building}=assemble(hall(),{levels:[up]});
  const walker=startWalking(connectedWalk(building))!;
  assert.ok(walker.pitch>0);
  for(let i=0;i<60;i++)advance(walker,.05,1,0,0);
  assert.equal(walker.point.level,1);
  assert.ok(Math.abs(walker.pitch+.14)<.005);
  goToSpot(walker,walker.map.spots[1]);
  turn(walker,0,-.25);
  const pitch=walker.pitch;
  for(let i=0;i<60;i++)advance(walker,.05,1,0,0);
  assert.equal(walker.point.level,0);
  assert.equal(walker.pitch,pitch);
});

test("네 방향 외부 출입문에 연결한 야외 바닥은 원본 도면을 유지하고 문 양쪽에서 걸어갈 수 있다",()=>{
  for(const edge of [0,1,2,3]){
    const base=hall(edge);
    const {building,errors}=assemble(base,{levels:[],yard});
    assert.deepEqual(errors,[]);
    assert.equal(base.floor.spaces.length,1);
    const ring=building.levels[0].floor.spaces[1].boundary;
    const {move,spots}=connectedWalk(building);
    const start=spots.find(s=>s.label==="출입구")!;
    const x=2*Math.cos(start.heading),y=2*Math.sin(start.heading);
    const outside=move(start.point,{x,y});
    assert.ok(insideRing(ring,outside));
    assert.ok(insideRing(base.floor.spaces[0].boundary,move(outside,{x:-x,y:-y})));
  }
});

test("닫힌 문과 확인되지 않은 출입구 및 다른 방과 겹치는 야외 바닥을 거부한다",()=>{
  const base=hall();
  base.doc.door_states=[{opening_id:"door",passable:false}];
  assert.throws(()=>withYard(base,yard),/출입문/);
  base.doc.door_states=[];
  base.floor.openings![0].photo_candidate=true;
  assert.deepEqual(exits(base),[]);
  base.floor.openings![0].photo_candidate=false;
  assert.throws(()=>withYard(base,{...yard,depth:NaN}),/깊이/);
  base.floor.spaces.push({...base.floor.spaces[0],id:"b",boundary:[[6,-1],[9,-1],[9,0],[6,0]]});
  assert.throws(()=>withYard(base,yard),/겹칩니다/);
});

test("계단과 야외를 함께 조립하고 가구를 옮긴 뒤에는 저장 위치를 임의로 바꾸지 않는다",()=>{
  const base=hall();
  const links={levels:[up],yard};
  const {building,errors}=assemble(base,links);
  assert.deepEqual(errors,[]);
  assert.equal(building.levels[1].elevation,minimumRise(base.floor));
  const {move,spots}=connectedWalk(building);
  assert.ok(spots.find(s=>s.label==="야외"));
  assert.equal(move(spots.find(s=>s.label==="계단 앞")!.point,{x:5,y:0}).level,1);
  base.doc={objects:[{footprint:{shape:"rect",center:[3,2],size:[1,1],rotation_deg:0}}]} as LayoutDoc;
  assert.match(assemble(base,links).errors[0],/계단/);
  assert.deepEqual(up.bottom,[2,2]);
});

test("층 이름과 바닥 사이 높이가 맞지 않는 경우 연결을 보류한다",()=>{
  assert.match(assemble(hall(),{levels:[{...up,name:" 1층 "}]}).errors[0],/이름/);
  assert.match(assemble(hall(),{levels:[{...up,rise:3.15}]}).errors[0],/3.16/);
});
