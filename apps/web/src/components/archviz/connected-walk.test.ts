import test from "node:test";
import assert from "node:assert/strict";
import type { Floor, LayoutDoc, Point } from "@/lib/api";
import type { Level, Flight, Placement } from "./connected-types.ts";
import { connectedWalk, suggestStair } from "./connected-walk.ts";
import { flightGeometry, flightKeepout, minimumRun, placementFlight } from "./flight-geometry.ts";
import { advance, goToSpot, startWalking, turn } from "./walk-map.ts";
import { assemble } from "./connect-levels.ts";
import { guidedPath } from "./tour-path.ts";
import { draftLinks, type Upper } from "./connected-types.ts";
import { ringProblem, signedArea } from "../../lib/plan-geometry.ts";

function level(index:number): Level {
  const floor={spaces:[{id:"hall",kind:"room",ceiling_m:3,boundary:[[0,0],[10,0],[10,7],[0,7]]}]} as Floor;
  return {floor,doc:{} as LayoutDoc,offset:[0,0],elevation:index*3.3,name:index+1+"층"};
}
const manual: Placement = {bottom:[2,2],top:[6,2],axis:[1,0],run:4,width:1};
const close=(x:number,y:number)=>assert.ok(Math.abs(x-y)<1e-6,`${x} ≠ ${y}`);

test("상층 테라스와 1층 주차장에 각각 연결하고 층별 가구와 연결을 저장하며 원본을 보존한다",()=>{
  const withDoor=(i:number)=>{
    const plan=level(i);
    plan.floor.openings=[{id:"outside",kind:"door",space_id:"hall",edge_index:0,offset_m:4,width_m:1.2,
      height_m:2.2,connects_to:"outside",passable:true}] as Floor["openings"];
    return plan;
  };
  const {floor,doc}=withDoor(1);
  const yard={door:"outside",width:5,depth:3};
  const upper:Upper={name:"2층",floor,doc,rise:3.2,kind:"lift",...manual,top:[7,3],
    sketch:{} as Upper["sketch"],initialSketch:{} as Upper["sketch"],preview:{} as Upper["preview"],
    yard:{...yard,kind:"terrace",items:[{id:"chair",kind:"chair",angle:0,center:[1,2]}]}};
  const base=withDoor(0);
  const {building,errors}=assemble(base,{levels:[upper],yard:{...yard,kind:"parking"}});
  assert.deepEqual(errors,[]);
  assert.equal(floor.spaces.length,1);
  assert.equal(doc.objects,undefined);
  assert.equal(building.levels[1].doc.objects?.[0].id,"chair");
  assert.equal(building.levels[0].doc.objects,undefined);
  const saved=draftLinks({levels:[upper]}).levels[0];
  assert.equal(saved.kind,"lift");
  assert.deepEqual(saved.yard,upper.yard);
  for(const key of ["doc","floor","initialSketch","preview"])assert.ok(!(key in saved));
  const {move,spots}=connectedWalk(building);
  assert.ok(spots.some(s=>s.label==="주차장" && s.point.level===0));
  const outside=spots.find(s=>s.label==="2층 테라스")!;
  assert.equal(outside.point.level,1);
  const film=guidedPath({spots,move})!;
  assert.equal(film.frames.at(-1)!.point.level,1);
  close(film.frames.at(-1)!.point.x,outside.point.x);
  close(film.frames.at(-1)!.point.y,outside.point.y);
  const inside=move(outside.point,{x:0,y:2});
  close(inside.height,upper.rise);
  close(inside.y,outside.point.y+2);
  assert.equal(inside.level,1);
  upper.yard!.depth=1.25;
  const result=assemble(base,{levels:[upper]});
  assert.match(result.errors[0],/^2층 야외 가구/);
  assert.equal(result.building.levels[1].yard,undefined);
});

test("곡선 구간의 접선을 따라 양방향 보행하고 드래그하면 시선 제어를 즉시 돌려준다",()=>{
  for(const kind of ["turn","switchback","spiral"] as const){
    const levels=[level(0),level(1)];
    const {flight,offset}=suggestStair(levels[0],levels[1],[],0,undefined,kind)!;
    levels[1].offset=offset;
    const map=connectedWalk({levels,flights:[flight]});
    const walker=startWalking(map)!;
    for(const dt of [.065,.016])for(const index of [0,1]){
      goToSpot(walker,map.spots[index]);
      const other=map.spots[1-index];
      const frames=Math.ceil((flight.run+1.2)/(1.65*dt));
      walker.touch.set(1,"forward");
      for(let i=0;i<frames;i++)advance(walker,dt,0,0,0);
      const {point}=walker;
      assert.equal(point.level,other.point.level);
      close(point.height,other.point.height);
      assert.ok(Math.hypot(point.x-other.point.x,point.y-other.point.y)<.3);
      assert.ok(Math.cos(walker.heading-other.heading)<-.99);
    }
    goToSpot(walker,map.spots[0]);
    for(let i=0;i<Math.floor((.6+flight.run/2)/.0825);i++)advance(walker,.05,1,0,0);
    assert.ok(walker.followBend);
    turn(walker,.1,0);
    const heading=walker.heading;
    advance(walker,.05,1,0,0);
    assert.equal(walker.heading,heading);
  }
});

for(const kind of ["straight","turn","switchback","spiral","lift","ramp"] as const){
  test(kind+" 연결부의 양방향 보행, 사용자 보정, 난간과 진입 구간",()=>{
    const lower=level(0), upper=level(1);
    lower.offset=[8,-9];
    const result=suggestStair(lower,upper,[],0,undefined,kind)!;
    assert.ok(result);
    const {flight,offset}=result;
    const {start,end,width,axis,run}=flight;
    const bottom:Point=[start[0]-8,start[1]+9];
    const top:Point=[end[0]-offset[0],end[1]-offset[1]];
    const config:Placement={bottom,top,axis,kind,run,width};
    const updated=suggestStair(lower,upper,[],0,config);
    assert.ok(updated);
    for(const i of [0,1]){
      close(updated.flight.start[i],start[i]);
      close(updated.flight.end[i],end[i]);
      close(updated.offset[i],offset[i]);
    }
    assert.equal(suggestStair(lower,upper,[],0,{...config,run:minimumRun(kind,width)-.01}),null);
    const upperPlan=placementFlight(config,"top");
    close(upperPlan.start[0]+offset[0],start[0]);
    close(upperPlan.start[1]+offset[1],start[1]);
    upper.offset=offset;
    const {sections,ring,exit}=flightGeometry(flight);
    assert.equal(ringProblem(ring),null);
    assert.ok(signedArea(ring)>0);
    for(const [index,level] of [lower,upper].entries()){
      const keepout=flightKeepout(flight,index,level.offset);
      assert.equal(keepout.length,2);
      for(const r of keepout)assert.ok(signedArea(r)>0);
    }
    const {spots,move}=connectedWalk({levels:[lower,upper],flights:[flight]});
    close(Math.cos(spots[0].heading),axis[0]);
    close(Math.sin(spots[1].heading),-exit[1]);
    let pos=spots[0].point;
    for(const s of sections) {
      pos=move(pos,{x:s.center[0]-pos.x,y:s.center[1]-pos.y});
      close(pos.height,s.t*upper.elevation);
      for(const edge of [s.left,s.right]){
        // Aim directly at each rail. Long pushes around a curved rail can
        // legitimately slide all the way to a landing.
        const side=move(pos,{x:edge[0]-s.center[0],y:edge[1]-s.center[1]});
        assert.ok(Math.hypot(side.x-pos.x,side.y-pos.y)<width/2-.18);
      }
    }
    pos=move(pos,{x:exit[0]*.6,y:exit[1]*.6});
    close(pos.x,spots[1].point.x);
    close(pos.y,spots[1].point.y);
    assert.equal(pos.level,1);
    for(const s of sections.slice().reverse()){
      pos=move(pos,{x:s.center[0]-pos.x,y:s.center[1]-pos.y});
      close(pos.height,s.t*upper.elevation);
    }
    pos=move(pos,{x:-axis[0]*.6,y:-axis[1]*.6});
    close(pos.x,spots[0].point.x);
    close(pos.y,spots[0].point.y);
    assert.equal(pos.level,0);
    // An object on an end landing must invalidate that connection as well.
    const target=spots[1].point;
    upper.doc={objects:[{footprint:{shape:"circle",radius_m:.01,
      center:[target.x-offset[0],target.y-offset[1]]}}]} as LayoutDoc;
    assert.equal(suggestStair(lower,upper,[],0,config),null);
  });
}

test("서로 다른 층의 로컬 계단 끝점을 전역 좌표로 맞추고 1층과 2층을 왕복한다",()=>{
  const lower=level(0), upper=level(1);
  lower.offset=[12,-8];
  const result=suggestStair(lower,upper,[],0,{...manual,top:[7,3]})!;
  assert.deepEqual(result.offset,[11,-9]);
  assert.deepEqual(result.flight.start,[14,-6]);
  assert.deepEqual(result.flight.end,[18,-6]);
  upper.offset=result.offset;
  const {spots,move}=connectedWalk({levels:[lower,upper],flights:[result.flight]});
  const start=spots.find(s=>s.label==="계단 앞")!;
  assert.equal(start.heading,0);
  const mid=move(start.point,{x:2.6,y:0});
  close(mid.height,1.65);
  const rail=move(mid,{x:0,y:4});
  assert.ok(rail.y< -5.7 && rail.y> -6);
  close(rail.height,mid.height);
  const top=move(start.point,{x:5.2,y:0});
  assert.equal(top.level,1);
  close(top.height,3.3);
  close(top.x,18.6);
  const back=move(top,{x:-5.2,y:0});
  assert.equal(back.level,0);
  close(back.x,start.point.x);
  close(back.height,0);
  // Approach the hole from the long and short edges of the upper floor.
  const side=move({...top,x:16,y:-4},{x:0,y:-3});
  assert.ok(side.y> -5.3 && side.level===1);
  const end=move({...top,x:13},{x:3,y:0});
  assert.ok(end.x<14 && end.level===1);
  const underside=move({...start.point,x:19},{x:-3,y:0});
  assert.ok(underside.x>18 && underside.level===0);
});

test("벽과 오목한 외곽을 가로지르거나 단차, 작은 기둥, 금지 구역, 가구에 겹친 계단을 거부한다",()=>{
  const lower=level(0), upper=level(1);
  const valid=()=>suggestStair(lower,upper,[],0,manual);
  assert.ok(valid());
  upper.floor.spaces[0].boundary=[[0,0],[10,0],[10,7],[4,7],[4,2.42],[3.96,2.42],[3.96,7],[0,7]];
  assert.equal(valid(),null);
  upper.floor=level(1).floor;
  lower.floor.columns=[{footprint:{shape:"circle",radius_m:.015,center:[4.2,1.67]}}] as Floor["columns"];
  assert.equal(valid(),null);
  lower.floor=level(0).floor;
  const boundary:Point[]=[[3,1],[5,1],[5,3],[3,3]];
  upper.floor.floor_zones=[{boundary,level_m:.2,walkable:true}] as Floor["floor_zones"];
  assert.equal(valid(),null);
  upper.floor=level(1).floor;
  upper.floor.no_go_zones=[{boundary}] as Floor["no_go_zones"];
  assert.equal(valid(),null);
  upper.floor=level(1).floor;
  lower.doc={objects:[{footprint:{shape:"rect",center:[1.4,2.5],size:[.45,.7],rotation_deg:47}}]} as LayoutDoc;
  assert.equal(valid(),null);
  lower.doc={} as LayoutDoc;
  for (const change of [{width:.5},{width:4},{run:NaN},{axis:[.7,.4] as Point},{run:1.1}]) {
    assert.equal(suggestStair(lower,upper,[],0,{...manual,...change}),null);
  }
  assert.equal(suggestStair(lower,upper,[],0,{...manual,bottom:[.65,2]}),null);
  lower.floor.no_go_zones=[{boundary:lower.floor.spaces[0].boundary}] as Floor["no_go_zones"];
  assert.equal(suggestStair(lower,upper,[],0),null);
});

test("여러 층의 자동 배치는 중간층에 겹치는 계단을 두지 않고 각 층에서 양방향으로 통한다",()=>{
  const levels=Array.from({length:4},(_,i)=>level(i));
  const flights:Flight[]=[];
  for(let i=0;i<levels.length-1;i++){
    const next=suggestStair(levels[i],levels[i+1],flights,i)!;
    assert.ok(next);
    const {start,end,width}=next.flight;
    const axis:Point=[end[0]-start[0],end[1]-start[1]];
    const run=Math.hypot(...axis);
    const config:Placement={bottom:start,top:end,axis:[axis[0]/run,axis[1]/run],run,width};
    assert.ok(suggestStair(levels[i],levels[i+1],flights,i,config));
    flights.push(next.flight);
    assert.ok(next.offset.every(n=>Math.abs(n)<1e-8));
    assert.equal(suggestStair(levels[i+1],level(i+2),flights,i+1,config),null);
  }
  const {spots,move}=connectedWalk({levels,flights});
  for(const spot of spots) {
    const flight=flights[spot.label.endsWith("↑") ? spot.point.level : spot.point.level-1];
    const distance=Math.hypot(flight.start[0]-flight.end[0],flight.start[1]-flight.end[1])+1.2;
    const end=move(spot.point,{x:distance*Math.cos(spot.heading),y:distance*Math.sin(spot.heading)});
    assert.equal(end.level,spot.label.endsWith("↑") ? flight.to:flight.from);
    close(end.height,levels[end.level].elevation);
  }
});

test("야외 출입구 바로가기와 보행은 통과 가능한 실제 문 및 연결된 외부 바닥이 있을 때만 동작한다",()=>{
  const base=level(0);
  base.offset=[4,5];
  base.floor.spaces.push({...base.floor.spaces[0],id:"yard",kind:"outdoor",ceiling_m:0,
    boundary:[[0,-4],[8,-4],[8,0],[0,0]]});
  base.floor.openings=[{id:"door",space_id:"hall",kind:"door",edge_index:0,offset_m:2,width_m:1.2,
    height_m:2.2,connects_to:"outside",passable:true}] as Floor["openings"];
  const {spots,move}=connectedWalk({levels:[base],flights:[]});
  const inside=spots.find(s=>s.label==="출입구")!,out=spots.find(s=>s.label==="야외")!;
  assert.ok(inside.point.y>5 && out.point.y<5);
  const destination=move(inside.point,{x:0,y:-3});
  close(destination.y,inside.point.y-3);
  close(move(destination,{x:0,y:3}).y,inside.point.y);
  assert.ok(move(destination,{x:0,y:-9}).y>=1);
  assert.ok(move({...inside.point,x:9},{x:0,y:-2}).y>5);
  base.floor.openings[0].passable=false;
  const closed=connectedWalk({levels:[base],flights:[]});
  assert.ok(closed.move(inside.point,{x:0,y:-3}).y>5);
  assert.ok(!closed.spots.some(s=>s.label==="야외"));
  base.floor.openings[0].passable=true;
  base.floor.spaces.pop();
  assert.ok(!connectedWalk({levels:[base],flights:[]}).spots.some(s=>s.label==="야외"));
});
