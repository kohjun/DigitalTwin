import assert from "node:assert/strict";
import test from "node:test";
import type { Floor, LayoutDoc, Point } from "@/lib/api";
import { insideRing } from "../walkthrough/collision.ts";
import { outline, projectPath, spansOf } from "./project-path.ts";

const room = (id: string, boundary:Point[]) => ({id,boundary,ceiling_m:3});
const hall = room("hall",[[0,0],[6,0],[6,6],[0,6]]);
const blank = {} as LayoutDoc;

test("한쪽 방에서만 지정한 문은 공유 벽을 한 번만 뚫고 닫힌 문은 경로에서 제외한다",()=>{
  const annex = room("annex",[[6,0],[12,0],[12,4],[6,4],[6,2]]);
  const floor = { spaces:[hall,annex], openings:[
    {id:"o",kind:"door",space_id:"hall",edge_index:1,offset_m:1.1,width_m:1.8,
      height_m:2.3,connects_to:"annex",passable:true},
  ] } as unknown as Floor;
  const shared = (doc:LayoutDoc) => spansOf(floor,doc).filter(s=>s.a[0]===6 && s.b[0]===6);
  assert.equal(shared(blank).reduce((n,s)=>n+s.b[1]-s.a[1],0),6);
  const doors = shared(blank).filter(s=>s.passage);
  assert.equal(doors.length,1);
  assert.equal(doors[0].a[1],1.1);
  assert.ok(Math.abs(doors[0].b[1]-2.9) < 1e-9);
  const openPath = projectPath(floor,blank);
  assert.ok(openPath.walk.some(p=>p.eye[0]<6) && openPath.walk.some(p=>p.eye[0]>6));
  const closed = {door_states:[{opening_id:"o",passable:false}]} as LayoutDoc;
  assert.ok(!shared(closed).some(s=>s.passage));
  const route = projectPath(floor,closed);
  assert.equal(new Set(route.walk.map(p=>p.eye[0]<6)).size,1);
});

test("ㄱ자 벽, 기둥과 회전 가구를 피하며 평면 좌표의 원점과 축척을 유지한다",()=>{
  const r = room("main",[[11,4],[20,4],[20,7],[14,7],[14,12],[11,12]]);
  const floor = { spaces:[r], columns:[{footprint:{shape:"circle",center:[12,8],radius_m:.42}}] } as unknown as Floor;
  const doc = {objects:[{height_m:1,footprint:{shape:"rect",center:[16,5.7],size:[1.5,.85],rotation_deg:37}}]} as LayoutDoc;
  const {walk,walkable,center,size} = projectPath(floor,doc);
  assert.deepEqual(center,[15.5,-8]);
  assert.deepEqual(size,[9,8]);
  assert.ok(walkable);
  const table = outline(doc.objects[0].footprint);
  for (const pose of walk) {
    const [x,h,z] = pose.eye;
    assert.equal(h,1.55);
    assert.ok(insideRing(r.boundary,{x,y:-z}));
    assert.ok(!insideRing(table,{x,y:-z},true));
    assert.ok(Math.hypot(x-12,-z-8)>.65);
  }
  assert.deepEqual(projectPath(floor,doc).walk,walk);
});

test("시야가 막힌 작은 공간에서는 내부를 관통하지 않고 위에서 도면을 보여 준다",()=>{
  const floor = { spaces:[hall], no_go_zones:[{boundary:hall.boundary}] } as unknown as Floor;
  const route = projectPath(floor,blank);
  assert.equal(route.walkable,false);
  assert.ok(route.walk.every(p=>p.eye[1] > hall.ceiling_m));
});

test("벽 옆 통로에서는 이동하면서 가구 방향으로 시선을 돌린다",()=>{
  const floor={spaces:[room("long",[[0,0],[12,0],[12,4],[0,4]])]} as unknown as Floor;
  const doc={objects:[{height_m:1,footprint:{shape:"rect",center:[6,2.8],size:[11.9,2.3],rotation_deg:0}}]} as LayoutDoc;
  const {walk}=projectPath(floor,doc);
  const {eye,target}=walk[Math.floor(walk.length/2)];
  assert.ok(-eye[2]<1.65);
  assert.ok(-target[2]>-eye[2]+.8);
  assert.ok(target[0]>eye[0]);
});

test("머리 위 조명은 촬영 동선과 시선을 바꾸지 않고 낮거나 통행을 막는 물체는 피한다",()=>{
  const floor={spaces:[room("aisle",[[0,0],[10,0],[10,2],[0,2]])]} as unknown as Floor;
  const lamp=(mount_offset_m:number,blocks_walking=false)=>({objects:[{
    height_m:.48,mount_offset_m,blocks_walking,model_preset:"pendant_lamp",
    footprint:{shape:"rect",center:[5,.82],size:[.45,1],rotation_deg:0},
  }]}) as LayoutDoc;
  const baseline=projectPath(floor,blank);
  assert.ok(baseline.walk.some(({eye})=>eye[0]<4) && baseline.walk.some(({eye})=>eye[0]>6));
  assert.deepEqual(projectPath(floor,lamp(2.52)),baseline);
  for(const doc of [lamp(1.5),lamp(2.52,true)]){
    const shot=projectPath(floor,doc);
    assert.ok(shot.walkable);
    assert.ok(shot.walk.every(({eye})=>eye[0]<4.75) || shot.walk.every(({eye})=>eye[0]>5.25));
  }
});

test("야외 경계에 벽을 추가하지 않고 경사면의 보행 높이를 따른다",()=>{
  const floor = {
    spaces:[{...hall,kind:"outdoor",ceiling_m:0}],
    floor_zones:[{boundary:hall.boundary,walkable:true,level_m:.25,slope:{heading_deg:0,end_level_m:1.25}}],
  } as unknown as Floor;
  assert.equal(spansOf(floor,blank).length,0);
  const {walk,walkable} = projectPath(floor,blank);
  assert.ok(walkable);
  for (const {eye:[x,h]} of walk) assert.ok(Math.abs(h-(1.8+x/6)) < 1e-6);
});
