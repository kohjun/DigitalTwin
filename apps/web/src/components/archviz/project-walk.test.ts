import assert from "node:assert/strict";
import test from "node:test";
import type { Floor, LayoutDoc, Point } from "@/lib/api";
import { createWorld, insideRing, nearestWallDistance } from "../walkthrough/collision.ts";
import { outline, projectPath } from "./project-path.ts";
import { projectWalk } from "./project-walk.ts";

const room = (id:string, boundary: Point[]) => ({id,boundary,ceiling_m:3});
const hall = room("a",[[0,0],[6,0],[6,6],[0,6]]);
const vacant = {} as LayoutDoc;
const position = (x:number,y:number) => ({x,y,level:0,height:0});
const map = (floor: Floor,doc=vacant) => projectWalk(floor,doc,projectPath(floor,doc));

test("연결된 방의 열린 문만 통과하고 닫힌 문과 외벽에서는 멈춘다",()=>{
  const annex = {...room("b",[[6,0],[11,0],[11,6],[6,6]]),name:"주방"};
  const floor = {spaces:[hall,annex],openings:[
    {id:"door",kind:"door",space_id:"a",edge_index:1,offset_m:1,width_m:1.6,
      height_m:2.2,connects_to:"b",passable:true},
    {id:"window",kind:"window",space_id:"a",edge_index:1,offset_m:3,width_m:1.5,
      height_m:2.2,connects_to:"b",passable:false},
  ]} as unknown as Floor;
  const open = map(floor);
  assert.ok(open.spots.some(({point}) => point.x<6));
  assert.ok(open.spots.some(({point}) => point.x>6));
  const start = position(2,1.7), right = {x:7,y:0};
  assert.ok(open.move(start,right).x>8.9);
  assert.ok(open.move(position(2,4),right).x<5.8);
  assert.ok(open.move(start,{x:20,y:0}).x<10.8);
  const closed = map(floor,{door_states:[{opening_id:"door",passable:false}]} as LayoutDoc);
  assert.ok(closed.move(start,right).x<5.8);
  const slide = closed.move(position(5.55,1.3),{x:3,y:1});
  assert.ok(slide.x<5.8 && slide.y>2.2);
});

test("얇은 칸막이, 기둥과 회전 가구를 통과하지 않고 겹친 금지 구역에서 시작하지 않는다",()=>{
  const floor = {
    spaces:[hall],
    columns:[{footprint:{shape:"circle",center:[4,2],radius_m:.36}}],
    fixed_objects:[{footprint:{shape:"rect",center:[4,3.1],size:[.03,1],rotation_deg:0}}],
    no_go_zones:[{boundary:[[0,0],[3,0],[3,6],[0,6]]},{boundary:[[0,0],[2,0],[2,6],[0,6]]}],
  } as unknown as Floor;
  const doc = {objects:[{height_m:1,footprint:{shape:"rect",center:[4.6,4.8],size:[1.6,.8],rotation_deg:32}}]} as LayoutDoc;
  const world = map(floor,doc);
  assert.ok(world.spots.length && world.spots.every(({point})=>point.x>3.2));
  const solids = [...floor.columns,...floor.fixed_objects,...doc.objects].map(obj=>outline(obj.footprint));
  const edges = createWorld({polygons:solids.map(outer=>({outer}))});
  // Curved and angled edges let the camera slide around them. Check the
  // clearance along the entire path instead of assuming it stays on one axis.
  for (const y of [2,3.1,4.8]) {
    let point=position(3.3,y);
    for(let i=0;i<80;i++){
      point=world.move(point,{x:.1,y:0});
      assert.ok(!solids.some(ring=>insideRing(ring,point)));
      assert.ok(nearestWallDistance(edges,point)>=.2399);
    }
    assert.ok(point.x>3.4);
  }
  assert.ok(world.move(position(3.3,3.1),{x:8,y:0}).x<3.8);
  assert.ok(world.move(position(4,1),{x:-4,y:0}).x>3.2);
});

test("촬영 경로가 없어도 한 사람이 서는 공간은 허용하고 빈틈이 없으면 진입을 막는다",()=>{
  const small = room("a",[[3,1],[3.9,1],[3.9,1.9],[3,1.9]]);
  const floor = {spaces:[small]} as unknown as Floor;
  const site = projectPath(floor,vacant);
  assert.equal(site.walkable,false);
  const walk = projectWalk(floor,vacant,site);
  assert.equal(walk.spots.length,1);
  assert.ok(walk.spots[0].point.x>3.3 && walk.spots[0].point.x<3.6);
  const blocked = {...floor,no_go_zones:[{id:"z",reason:"공사",boundary:small.boundary}]};
  assert.equal(map(blocked).spots.length,0);
  assert.equal(map({...floor,spaces:[{...floor.spaces[0],ceiling_m:1.4}]}).spots.length,0);
});

test("야외 경사면의 지면 높이를 따르고 경계 밖으로 이탈하지 않는다",()=>{
  const floor = {spaces:[{...hall,kind:"outdoor",ceiling_m:0}],floor_zones:[
    {boundary:hall.boundary,walkable:true,level_m:.25,slope:{heading_deg:0,end_level_m:1.25}},
  ]} as unknown as Floor;
  const world = map(floor);
  const start = world.spots[0].point;
  assert.ok(Math.abs(start.height-(.25+start.x/6))<1e-6);
  const uphill = world.move(position(1,3),{x:3,y:0});
  assert.ok(Math.abs(uphill.height-(.25+4/6))<1e-6);
  const end = world.move(uphill,{x:12,y:0});
  assert.ok(end.x>5.8 && end.x<=6);
});

test("입구 시점은 안쪽을 향하고 높은 조명 아래와 러그 위를 지날 수 있다",()=>{
  const floor = {spaces:[hall],openings:[
    {id:"entry",kind:"door",space_id:"a",edge_index:0,offset_m:2.4,width_m:1.2,
      height_m:2.1,connects_to:"outside",passable:true},
  ],overhead_obstructions:[{bottom_m:2.2,footprint:{shape:"circle",center:[3,1.8],radius_m:.5}}],
  floor_zones:[{boundary:[[0,4],[6,4],[6,5],[0,5]],level_m:1,walkable:false}],
  } as unknown as Floor;
  const doc={objects:[{height_m:.04,blocks_walking:false,
    footprint:{shape:"rect",center:[3,2],size:[3,2],rotation_deg:0}}]} as LayoutDoc;
  const world = map(floor,doc);
  const entrance = world.spots.find(spot=>spot.label==="입구");
  assert.ok(entrance && Math.abs(entrance.heading-Math.PI/2)<1e-6);
  const stop = world.move(entrance.point,{x:0,y:5});
  assert.ok(stop.y>3.7 && stop.y<3.8);
});
