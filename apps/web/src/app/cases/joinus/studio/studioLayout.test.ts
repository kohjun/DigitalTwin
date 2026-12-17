import tourStops from "./tourStops.json" with {type:"json"};
import { createWalkSpace, walkEyeHeight } from "./walkMotion.ts";
import { arrivalYaw, bearing, byId, neighbors } from "./tourNavigation.ts";
import { renderState, renderViews, type Job } from "./renderState.ts";
import { defaults, parseLook, readDesign, requestBody, serialize, type Look } from "./look.ts";
import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { detailFurniture } from "./walkFurniture.ts";
import { appendWalkFixtures } from "./walkFixtures.ts";
import { configureScans, roomScan, scanFiles, type ScanManifest } from "../../../../lib/walkScans.ts";
import { bindLocalProbes, localUniforms, zones } from "../../../../lib/walkReflections.ts";
import { createWorld } from "../../../../components/walkthrough/collision.ts";
import { catalog } from "./catalog.ts";
import { moveSelection, copySelection, findSpace, validateLayout, modelAt, changes, overlapDepth, readFurniture, restore, transform } from "./studioLayout.ts";

test("천장 조명 25개가 보행 높이 위에 있고 추가 형상은 삼각형 2만 개 이내다",()=>{
  const locations=new Set<string>();
  let triangles=0;
  appendWalkFixtures((_finish,_color,profile,x,y,z,sides=12)=>()=>{
    locations.add([x,y].join(","));
    triangles+=2*sides*(profile.length-1);
    for(const [height,radius] of profile){
      assert.ok(z+height>2.2 && z+height<=3.15);
      assert.ok(radius>=0 && radius<=.174);
    }
  });
  assert.equal(locations.size,25);
  assert.ok(triangles>0 && triangles<=20000);
});

test("실측 재질은 화면 크기와 무관하게 동일한 미터 축척과 데이터 색공간을 사용한다",()=>{
  const sample:ScanManifest["oak"]={metres:[1.83,1.83],gain:[2,3,4],
    roughMean:.5,color:"large",compact:"small",normal:"normal",rough:"rough"};
  const manifest:ScanManifest={oak:sample,stone:{...sample,metres:[.56,.31]},floor:sample,wall:sample};
  assert.deepEqual(scanFiles(manifest,true).slice(0,3),["small","normal","rough"]);
  const scans=configureScans(manifest,scanFiles(manifest,false).map(()=>new THREE.Texture()));
  assert.equal(scans.oak.map.repeat.x,1/1.83);
  assert.equal(scans.stone.normalMap.repeat.y,1/.31);
  assert.equal(scans.oak.map.colorSpace,THREE.SRGBColorSpace);
  assert.equal(scans.wall.roughnessMap.colorSpace,THREE.NoColorSpace);
  assert.equal(roomScan(scans,"bar_top"),scans.stone);
  assert.equal(roomScan(undefined,"bar_top"),undefined);
  assert.equal(roomScan(scans,"screen_emissive"),undefined);
});

test("보행용 상판은 크기와 원본을 유지하고 같은 형상을 재사용한다",()=>{
  const source=new THREE.BoxGeometry(2.1,.04,1).translate(0,.74,0);
  const mesh=new THREE.Mesh(source,new THREE.MeshStandardMaterial({name:"prop_oak"}));
  const cache=new Map<string,THREE.BufferGeometry>();
  const a=mesh.clone(), b=mesh.clone();
  detailFurniture(a,"prop_table_1",cache);
  detailFurniture(b,"prop_table_1",cache);
  assert.equal(a.geometry,b.geometry);
  assert.ok(a.geometry.index!.count>source.index!.count);
  assert.ok(a.geometry.attributes.uv.array.every(Number.isFinite));
  const before=new THREE.Box3().setFromObject(mesh),after=new THREE.Box3().setFromObject(a);
  assert.ok(before.min.distanceTo(after.min)<1e-6 && before.max.distanceTo(after.max)<1e-6);
  detailFurniture(mesh,"catalog_table",cache);
  assert.equal(mesh.geometry,source);
  assert.equal(source.index!.count,36);
});

test("구역 반사광은 렌더러별로 분리되고 전체 지도가 있어야 활성화된다",()=>{
  const gl={} as THREE.WebGLRenderer;
  const uniforms=localUniforms(gl);
  const maps=zones.map(()=>new THREE.CubeTexture());
  bindLocalProbes(gl,maps.slice(1));
  assert.equal(uniforms.uLocalReflections.value,false);
  bindLocalProbes(gl,maps);
  assert.equal(uniforms.uLocalReflections.value,true);
  assert.equal(uniforms.uPokerProbe.value,maps[zones.indexOf("poker")]);
  assert.equal(localUniforms({} as THREE.WebGLRenderer).uLocalReflections.value,false);
  bindLocalProbes(gl,[]);
  assert.equal(uniforms.uLocalReflections.value,false);
  assert.equal(uniforms.uPokerProbe.value,null);
});

const items=readFurniture({
  nodes:[
    {name:"prop_chair_19",mesh:0,translation:[4.25,0,-5]},
    {name:"prop_table_1",mesh:0,translation:[5,0,-5]},
    {name:"prop_chair_23",mesh:0,translation:[8,0,-5]},
    {name:"prop_chandelier",mesh:0,translation:[5,0,-5]},
  ],
  meshes:[{primitives:[{attributes:{POSITION:0}}]}],
  accessors:[{min:[-.5,0,-.45],max:[.5,1,.45]}],
});

test("그룹 회전은 테이블을 중심으로 의자와 각도를 함께 옮기며 원본은 유지한다",()=>{
  assert.equal(items.length,3);
  const next=transform(items,"prop_table_1",{x:6,angle:90},true);
  assert.deepEqual(changes(next,items),[
    {id:"prop_table_1",x:6,y:5,angle:90},{id:"prop_chair_19",x:6,y:4.25,angle:90},
  ]);
  assert.equal(items[0].x,5);
  assert.deepEqual(restore(items,changes(next,items)),next);
  assert.equal(changes(transform(items,"prop_table_1",{x:6},false),items).length,1);
});

test("상판 안에 있던 의자를 함께 옮겨도 겹친 깊이는 변하지 않으며 더 밀면 증가한다",()=>{
  const next=transform(items,"prop_table_1",{x:6,angle:15},true);
  const initial=overlapDepth(items[0],items[1]);
  assert.ok(initial>0 && Math.abs(overlapDepth(next[0],next[1])-initial)<.001);
  assert.ok(overlapDepth(items[0],{...items[1],x:4.5})>initial);
  assert.equal(overlapDepth(items[0],items[2]),0);
});

test("저장한 배치에서 중복 ID, 범위 밖, 비정상 좌표와 고정 조명은 거절한다",()=>{
  const pose={id:"prop_table_1",x:12,y:9,angle:-15};
  assert.equal(restore(items,[pose])[0].angle,345);
  for(const raw of [[pose,pose],[{...pose,x:99}],[{...pose,y:NaN}],[{...pose,id:"prop_chandelier"}],{}])
    assert.throws(()=>restore(items,raw));
});

const world=createWorld({polygons:[{outer:[[1,1],[15,1],[15,15],[1,15]],holes:[[[9,9],[9.2,9],[9.2,9.2],[9,9.2]]]}]});
const uid="new_12345678-1234-4123-a123-123456789abc";
test("카탈로그 11종은 빈자리에 추가되고 ID와 크기가 복원된다",()=>{
  assert.equal(catalog.length,11);
  for (const entry of catalog) {
    const added=findSpace(entry,uid,items,world,items[0])!;
    assert.ok(added);
    const next=[...items,added];
    assert.equal(validateLayout(next,items,world).warning,"");
    assert.deepEqual(restore(items,changes(next,items)),next);
    assert.equal(added.width,entry.targetSizeM[0]);
  }
});
test("전체 삭제와 신규 가구 삭제를 구분하고 교체 시 중심과 각도를 유지한다",()=>{
  assert.deepEqual(restore(items,changes([],items)),[]);
  const sofa=catalog.find(c=>c.id==="lounge_sofa_linen")!;
  const pivot={...items[0],angle:90};
  const next=[modelAt(sofa,pivot,items[0]),items[2]];
  assert.equal(next[0].set,undefined);
  assert.equal(next[0].angle,90);
  assert.deepEqual(restore(items,changes(next,items)),next);
  assert.deepEqual(changes(items,items),[]);
  assert.equal(validateLayout([modelAt(sofa,{id:uid,x:9,y:9.3,angle:0})],items,world).invalid.size,1);
});
test("임의 경로, 허위 치수, 삭제와 이동 혼용, 추가 한도를 넘는 요청은 거부한다",()=>{
  const p={id:uid,x:5,y:6,angle:0,catalogId:catalog[0].id};
  for(const raw of [[{...p,catalogId:"../test"}],[{...p,width:0}],[{...p,id:items[0].id,deleted:true}],
    [{id:uid,deleted:true}],Array.from({length:61},(_,i)=>({...p,id:uid.slice(0,-3)+String(i).padStart(3,"0")}))])
    assert.throws(()=>restore(items,raw));
});

test("기존 배치 호환과 재질만 바꾼 렌더 요청, 개별 가구 저장 및 복원",()=>{
  const layout=changes(transform(items,"prop_table_1",{x:5.5},false),items);
  assert.equal(serialize(readDesign(items,layout),items),JSON.stringify(layout));
  const look:Look={...defaults,floor:"walnut",wall:"sage",furniture:{prop_chair_19:"oak"}};
  const saved=serialize({items,look},items);
  assert.deepEqual(JSON.parse(requestBody(saved)),{version:1,items:[],look});
  assert.deepEqual(readDesign(items,JSON.parse(saved)),{items,look});
  assert.throws(()=>readDesign(items,{items:[{id:"prop_chair_19",deleted:true}],look}));
  assert.equal(serialize({items,look:defaults},items),"[]");
});

test("재질과 조명은 허용된 가구와 범위만 반영한다",()=>{
  for(const change of [{floor:"paint"},{wall:"oak"},{furniture:{prop_table_1:"stone"}},
    {furniture:{prop_chandelier:"sage"}},{brightness:151},{warmth:2699},{warmth:6501},{accent:-1},
    {brightness:50.5},{accent:"0"},{brightness:null},{extra:1}])
    assert.throws(()=>parseLook({...defaults,...change},items));
  for(const limits of [{brightness:50,warmth:2700,accent:0},{brightness:150,warmth:6500,accent:150}]) {
    const look={...defaults,...limits};
    assert.deepEqual(parseLook(look,items),look);
    assert.notEqual(serialize({items,look},items),"[]");
  }
});

test("진행 중인 작업은 완성된 사진만 열고 다른 배치·오류·이전 작업 결과를 구분한다",()=>{
  const target={job:"current",data:"edited"};
  const job:Job={job:"current",status:"running",views:["hall","lounge","hall-360"]};
  const read=(result:Job,view="hall",tour=true,data="edited",base=false)=>
    renderState(data,target,result,view,tour,base);
  assert.equal(read(job).job,"current");
  assert.equal(read(job,"lounge").job,"base");
  assert.equal(read(job,"lounge",false).job,"current");
  assert.equal(read(job,"lounge").upgrade,false);
  assert.equal(read({...job,status:"ready"},"lounge").upgrade,true);
  assert.equal(read({...job,status:"error"}).job,"base");
  assert.equal(read({...job,job:"old"}).job,"base");
  assert.equal(read(job,"hall",true,"other").job,"base");
  assert.equal(read(job,"hall",true,"edited",true).job,"base");
});

const destinations=["entrance","hall","bar","lounge","poker","billiards"];
const intermediates=["foyer","cross","aisle","tables"];

test("사진 2장과 목적지 6곳·중간 지점 4곳의 파노라마만 제공한다",()=>{
  const stops=[...destinations,...intermediates];
  assert.deepEqual(tourStops.filter(stop=>"intermediate" in stop && stop.intermediate).map(stop=>stop.id).sort(),
    [...intermediates].sort());
  assert.deepEqual([...renderViews].sort(),["hall","lounge",...stops.map(id=>id+"-360")].sort());
  for(const invalid of ["entrance",...intermediates,"../hall","hall-360.pending","bar-360.jpg","layout.json"])
    assert.equal(renderViews.includes(invalid),false);
});

test("기존 8장 배치는 여섯 목적지를 유지하고 새 작업에서 완성된 중간 지점만 연다",()=>{
  const target={job:"legacy",data:"edited"};
  const views=["hall","lounge",...destinations.map(id=>id+"-360")];
  const old:Job={job:target.job,status:"ready",views,total:8};
  const read=(result:Job,id:string)=>renderState(target.data,target,result,id,true,false);
  for(const id of destinations) {
    const state=read(old,id);
    assert.equal(state.job,target.job);
    assert.equal(state.upgrade,false);
  }
  for(const id of intermediates) {
    assert.equal(read(old,id).current,false);
    const running:Job={...old,status:"running",total:12};
    assert.equal(read(running,id).upgrade,false);
    assert.equal(read(running,id).current,false);
    assert.equal(read({...running,views:[...views,id+"-360"]},id).current,true);
  }
});

test("옛 사진 전용·두 지점 작업은 없는 파노라마만 재생성을 안내한다",()=>{
  const target={job:"saved",data:"edited"};
  const photos=["hall","lounge"];
  const old=[...photos,"hall-360","lounge-360"];
  const read=(views:string[],id:string,status:Job["status"]="ready",tour=true)=>
    renderState("edited",target,{job:target.job,status,views},id,tour,false);
  assert.equal(read(photos,"hall", "ready",false).current,true);
  assert.equal(read(photos,"hall").upgrade,true);
  assert.equal(read(old,"lounge").current,true);
  assert.equal(read(old,"lounge").upgrade,false);
  assert.equal(read(old,"poker").upgrade,true);
  assert.equal(read(old,"poker","running").upgrade,false);
  assert.equal(read(old,"poker","error").upgrade,false);
  assert.equal(read(old,"missing").upgrade,false);
  assert.equal(read([...old,"poker-360"],"poker","running").current,true);
  for(const asset of renderViews.filter(name=>name.endsWith("-360"))) {
    const state=read(renderViews,asset.slice(0,-4));
    assert.deepEqual(state,{asset,job:"saved",current:true,upgrade:false,showBase:false});
  }
});

test("목적지 6곳과 중간 지점의 모든 준비 상태에서 입구부터 양방향 이동이 가능하다",()=>{
  for(let mask=0;mask<2**intermediates.length;mask++){
    const enabled=[...destinations,...intermediates.filter((_,i)=>mask & (1<<i))];
    const reached=new Set(["entrance"]);
    for(const id of reached){
      const links=neighbors(id,enabled);
      assert.equal(new Set(links).size,links.length);
      for(const next of links){
        assert.notEqual(next,id);
        assert.ok(enabled.includes(next));
        assert.ok(neighbors(next,enabled).includes(id),id+" ↔ "+next);
        reached.add(next);
      }
    }
    assert.deepEqual(reached,new Set(enabled));
  }
  assert.deepEqual(neighbors("entrance",destinations).sort(),["bar","lounge"]);
  assert.deepEqual(neighbors("hall",destinations).sort(),["bar","billiards"]);
  assert.deepEqual(neighbors("aisle",destinations),[]);
});

test("전체 투어는 각 카메라의 정면이 정의되고 한 번에 4m 이내로 이동한다",()=>{
  const enabled=tourStops.map(p=>p.id);
  for(const p of tourStops){
    assert.ok(p.z>0 && Math.hypot(p.targetX-p.x,p.targetY-p.y)>0);
    const links=neighbors(p.id,enabled);
    assert.deepEqual(links.sort(),[...p.links].sort());
    for(const id of links){
      const q=byId(id);
      assert.ok(Math.hypot(p.x-q.x,p.y-q.y,p.z-q.z)<=4,p.id+" → "+id);
    }
  }
});

test("직선 통로를 왕복할 때 사용자가 바라보던 방향을 유지한다",()=>{
  for(const [from,to] of [["aisle","tables"],["tables","aisle"]]){
    const p=byId(from),q=byId(to);
    for(const yaw of [-Math.PI,-0.4,0,0.7,Math.PI]){
      const delta=arrivalYaw(p,q,yaw)+bearing(q)-(yaw+bearing(p));
      assert.ok(Math.abs(Math.atan2(Math.sin(delta),Math.cos(delta)))<1e-8);
    }
  }
});

const walkFloor={polygons:[{outer:[[0,0],[22,0],[22,20],[0,20]] as [number,number][]}]};
const standing={x:4,y:5,yaw:-.7,pitch:.12};

test("모든 파노라마에서 보행 눈높이가 촬영 높이와 같고 한 걸음씩 부드럽게 이어진다",()=>{
  for(const stop of tourStops){
    assert.ok(Math.abs(walkEyeHeight(stop.x,stop.y)-stop.z)<1e-6,stop.id);
    for(const id of stop.links){
      const next=byId(id);
      const steps=Math.ceil(Math.hypot(next.x-stop.x,next.y-stop.y)/.02);
      let last=stop.z;
      for(let i=1;i<=steps;i++){
        const eye=walkEyeHeight(stop.x+(next.x-stop.x)*i/steps,stop.y+(next.y-stop.y)*i/steps);
        assert.ok(Math.abs(eye-last)<.004);
        last=eye;
      }
    }
  }
});

test("보행 원은 긴 프레임에도 회전한 얇은 가구를 관통하지 않고 옆으로 미끄러진다",()=>{
  const screen={...items[0],x:6,y:5,width:6,depth:.05,angle:90};
  const room=createWalkSpace(walkFloor,[screen]);
  const hit=room.move(standing,10,1);
  assert.ok(Math.abs(hit.x-5.625)<.001);
  assert.ok(Math.abs(hit.y-6)<.001);
  assert.equal(hit.yaw,standing.yaw);
  assert.equal(hit.pitch,standing.pitch);
  const empty=createWalkSpace(walkFloor,[]);
  assert.ok(Math.abs(empty.move(standing,10,1).x-14)<.001);
  assert.ok(Math.abs(empty.move(standing,-100,0).x-.35)<.001);
});

test("가구가 겹친 위치·벽 밖·잘못 저장된 좌표를 안전한 위치로 복구한다",()=>{
  const table={...items[0],...standing,width:2,depth:2,angle:0};
  const room=createWalkSpace(walkFloor,[table,{...table,id:"seat"}]);
  const recovered=room.safe(standing);
  assert.ok(Math.abs(Math.hypot(recovered.x-standing.x,recovered.y-standing.y)-1.35)<1e-6);
  assert.deepEqual(room.safe(recovered),recovered);
  assert.equal(recovered.yaw,standing.yaw);
  assert.ok(room.safe({...standing,x:-20}).x>=.35);
  assert.equal(room.safe({...standing,x:NaN}).x,byId("entrance").x);
  assert.deepEqual(room.move(standing,Infinity,0),standing);
});

test("가까운 파노라마가 벽 너머에 있거나 편집 가구에 묻히면 선택하지 않는다",()=>{
  const pose={...standing,x:13.52,y:8};
  const ids=["bar","aisle"];
  assert.equal(createWalkSpace(walkFloor,[]).nearest(pose,ids),"bar");
  const partition:[[number,number],[number,number],[number,number],[number,number]]=
    [[12,7.5],[15,7.5],[15,7.51],[12,7.51]];
  const room=createWalkSpace({polygons:[{...walkFloor.polygons[0],holes:[partition]}]},[]);
  assert.equal(room.nearest(pose,ids),"aisle");
  assert.equal(room.nearest(pose,["bar"]),undefined);
  assert.equal(room.nearest(pose,[]),undefined);
  const blocked=createWalkSpace(walkFloor,[{...items[0],x:13.52,y:7.05}]);
  assert.equal(blocked.nearest(pose,ids),"aisle");
});
import { initial, pack, unpack, valid, routes, rehearsal, propose } from "./session.ts";

test("프로젝트 교환 시 가구·마감과 행사 조건을 보존하고 잘못된 파일을 거부한다",()=>{
  const design={items:[],look:{...defaults,brightness:80}};
  assert.deepEqual(unpack(pack(design,[],initial),[]),{design,event:initial});
  const staffing={...initial,desks:1,bar:3};
  assert.deepEqual(unpack(pack(design,[],staffing),[]).event,staffing);
  for(const n of [0,1.5,4]){
    assert.equal(valid({...initial,desks:n}),false);
    assert.throws(()=>pack(design,[],{...initial,bar:n}));
  }
  assert.throws(()=>unpack("{}",[]));
  assert.throws(()=>pack(design,[],{...initial,guests:201}));
  assert.equal(valid({...initial,seats:65}),false);
  assert.equal(valid({guests:1,seats:0,interval:1}),true);
});
test("가구로 입구를 막으면 과거 경로를 재사용하지 않는다",()=>{
  const floor={polygons:[{outer:[[0,0],[25,0],[25,22],[0,22]] as [number,number][]}]};
  const paths=routes(floor,[]);
  const run=rehearsal(paths,initial);
  assert.equal(run.trips.length,initial.guests);
  assert.equal(run.at(1).length,1);
  assert.equal(run.at(run.duration).length,0);
  const blocked=routes(floor,[{id:"block",name:"벽",x:18.5,y:2,width:3,depth:3,angle:0}]);
  assert.equal(rehearsal(blocked,initial).duration,0);
  const options=propose(floor,[],{...initial,seats:3});
  assert.equal(options.length,2);
  for(const option of options){
    assert.equal(option.added,3);
    assert.ok(option.paths.every(path=>path.path.length>0));
    assert.equal(validateLayout(option.items,[],createWorld(floor)).warning,"");
  }
});

test("다중 선택의 회전은 중심과 간격을 보존하고 미선택 가구를 그대로 둔다",()=>{
  const ids=new Set([items[0].id,items[2].id]);
  const next=moveSelection(items,ids,0,0,-90);
  assert.equal(next[1],items[1]);
  assert.deepEqual(next.map(p=>[p.x,p.y,p.angle]),[[6.5,6.5,270],[4.25,5,0],[6.5,3.5,270]]);
  assert.deepEqual(moveSelection(next,ids,0,0,90),items);
});

test("붙어 있는 원본 테이블과 의자는 한 번에 복제되고 원본 삭제 후에도 복구된다",()=>{
  const ids=new Set(items.slice(0,2).map(p=>p.id));
  const copies=copySelection(items,ids,world,items)!;
  assert.equal(copies.length,2);
  assert.equal(copies[0].x-copies[1].x,.75);
  assert.equal(validateLayout([...items,...copies],items,world).warning,"");
  assert.deepEqual(restore(items,changes(copies,items)),copies);
  const again=copySelection(copies,new Set(copies.map(p=>p.id)),world,items)!;
  assert.equal(again[0].sourceId,items[0].id);
  assert.throws(()=>restore(items,[{id:uid,sourceId:"../../test",x:3,y:3,angle:0}]));
  assert.throws(()=>restore(items,[{id:items[0].id,sourceId:items[1].id,x:3,y:3,angle:0}]));
  assert.throws(()=>restore(items,[{id:uid,sourceId:items[0].id,catalogId:catalog[0].id,x:3,y:3,angle:0}]));
});
test("카탈로그 복제 시 모델과 회전을 보존하고 60개 추가 상한을 넘지 않는다",()=>{
  const seat=modelAt(catalog.find(c=>c.id.includes("chair"))!,{id:uid,x:3,y:3,angle:75});
  const [copy]=copySelection([seat],new Set([uid]),world,items)!;
  assert.equal(copy.catalogId,seat.catalogId);
  assert.equal(copy.angle,75);
  assert.equal(overlapDepth(copy,seat),0);
  assert.equal(copySelection(Array(60).fill(seat),new Set([uid]),world,items),undefined);
});
