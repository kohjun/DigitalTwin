import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import type { Floor, LayoutDoc, Opening } from "../../lib/api.ts";
import { projectedSurface, surfaceMaps } from "./interiorSurface.ts";
import { bouncedColor, defaultDesigns, type RoomDesign } from "./roomDesign.ts";
import { groupRoomFinishes } from "./roomFinishGroups.ts";
import { keyDirection, levelLighting } from "./roomLightPlan.ts";
import { defaultFinish, roomFinish } from "./roomSurface.ts";

const floor:Floor={id:"L1",name:"홀",elevation_m:0,
  spaces:[{id:"hall",name:"공간",kind:"hall",boundary:[[0,0],[12,0],[12,8],[0,8]],
    ceiling_m:3,clear_height_m:3,source:"drawing"}],
  openings:[],columns:[],fixed_objects:[],floor_zones:[],overhead_obstructions:[],no_go_zones:[],safety_assets:[]};
const pane:Opening={id:"one",kind:"window",space_id:"hall",edge_index:1,offset_m:.6,width_m:1,height_m:1.6,
  sill_m:.6,passable:false,roles:[],source:"drawing"};

test("실내 광원은 가장 큰 외부 창을 향하고 잘못된 창, 내창과 출입문은 제외한다",()=>{
  const invalid:Opening[]=[{...pane,kind:"door"},{...pane,connects_to:"hall"},
    {...pane,space_id:"missing"},{...pane,offset_m:8}];
  assert.deepEqual(keyDirection({...floor,openings:invalid}),keyDirection(floor));
  assert.equal(keyDirection({...floor,openings:[pane]})[0],1);
  const rear={...pane,id:"two",edge_index:2,width_m:3};
  const [,z]=keyDirection({...floor,openings:[...invalid,pane,rear]});
  assert.equal(z,-1);
});

test("시점이 달라도 사용자 마감·색상을 유지하고 실외와 천장에는 다른 기본값을 적용한다",()=>{
  const choice:NonNullable<LayoutDoc["appearance"]>={wall_color:"#eee1d1",floor_color:"#aa8866",floor_finish:"stone",
    light:"evening",saturation:1,contrast:1,exposure:1};
  for(const name of ["floor","steps","terrace","floor_survey"]){
    assert.equal(roomFinish(name,choice)?.surface,"stone");
    assert.equal(roomFinish(name,choice)?.color,choice.floor_color);
  }
  assert.equal(roomFinish("walls",choice)?.color,choice.wall_color);
  assert.notEqual(roomFinish("ceiling",choice)?.color,choice.wall_color);
  assert.equal(roomFinish("terrace")?.surface,"grass");
  assert.equal(roomFinish("floor")?.surface,"planks");
  assert.equal(roomFinish("user_asset",choice),undefined);
});

test("실내에만 팔레트의 무늬와 광택을 적용하며 밝기와 색온도는 마감색만 바꾼다",()=>{
  const {natural,modern,lounge,gallery}=defaultDesigns;
  const palette=[natural,modern,lounge,gallery];
  assert.deepEqual(palette.map(d=>roomFinish("floor",undefined,d)?.surface),["planks","concrete","planks","stone"]);
  assert.deepEqual(palette.map(d=>roomFinish("walls",undefined,d)?.surface),["plaster","concrete","plaster","plaster"]);
  assert.deepEqual(palette.map(d=>roomFinish("ceiling",undefined,d)?.surface),["planks","plaster","planks","plaster"]);
  assert.notEqual(roomFinish("floor",undefined,natural)?.roughness,roomFinish("floor",undefined,lounge)?.roughness);
  assert.deepEqual(roomFinish("terrace",undefined,lounge),roomFinish("terrace"));
  assert.equal(roomFinish("user_asset",undefined,lounge),undefined);
  for(const part of ["floor","steps","walls","columns","ceiling","floor_survey"]){
    const paint=roomFinish(part,undefined,modern)!;
    const dim=roomFinish(part,undefined,{...modern,brightness_pct:0})!;
    const cool=roomFinish(part,undefined,{...modern,temperature_k:6500})!;
    assert.notEqual(paint.color,dim.color);
    assert.notEqual(paint.color,cool.color);
    assert.equal(surfaceMaps(paint.surface),surfaceMaps(dim.surface));
    assert.deepEqual({...paint,color:cool.color},cool);
  }
});

test("스타일 기본 마감과 사용자가 고른 6종의 무늬·색·광택이 표면별로 독립적이다",()=>{
  const surfaces=["floor","walls","ceiling"] as const;
  const fields=["floor_finish","wall_finish","ceiling_finish"] as const;
  const ids=["oak","walnut","stone","concrete","plaster","sand"] as const;
  const textures=["planks","planks","stone","concrete","plaster","plaster"];
  const {natural,modern,lounge,gallery}=defaultDesigns;
  assert.deepEqual([natural,modern,lounge,gallery].map(d=>surfaces.map(s=>defaultFinish(d.style,s))),[
    ["oak","plaster","oak"],["concrete","concrete","plaster"],
    ["walnut","sand","walnut"],["stone","plaster","plaster"],
  ]);
  for(const [i,part] of surfaces.entries()){
    const samples=ids.map(id=>{
      const design:RoomDesign={...modern,[fields[i]]:id};
      for(const other of surfaces.filter(s=>s!==part)){
        assert.deepEqual(roomFinish(other,undefined,design),roomFinish(other,undefined,modern));
      }
      return roomFinish(part,undefined,design)!;
    });
    assert.deepEqual(samples.map(sample=>sample.surface),textures);
    assert.equal(new Set(samples.map(sample=>sample.color)).size,ids.length);
    assert.ok(samples.every(sample=>sample.roughness>0 && sample.roughness<=1));
    assert.notEqual(samples[0].roughness,samples[1].roughness);
  }
});

test("여러 마감 선택과 조명 조절 후 한 표면만 기본값으로 되돌린다",()=>{
  const design:RoomDesign={...defaultDesigns.lounge,floor_finish:"stone",wall_finish:"oak",ceiling_finish:"concrete"};
  const paint=(part:string,options:RoomDesign=design)=>roomFinish(part,undefined,options);
  assert.deepEqual(paint("floor"),{surface:"stone",color:bouncedColor("#e2dfd8",design),roughness:.52});
  assert.deepEqual(paint("steps"),paint("floor"));
  assert.deepEqual(paint("floor_survey"),paint("floor"));
  assert.deepEqual(paint("columns"),paint("walls"));
  assert.equal(paint("walls")?.surface,"planks");
  assert.equal(paint("ceiling")?.surface,"concrete");
  assert.deepEqual(paint("terrace"),roomFinish("terrace"));
  assert.equal(paint("user_asset"),undefined);
  const restored={...design,wall_finish:null};
  assert.deepEqual(paint("walls",restored),paint("walls",defaultDesigns.lounge));
  assert.deepEqual(paint("floor",restored),paint("floor"));
  assert.deepEqual(paint("ceiling",restored),paint("ceiling"));
  for(const part of ["floor","walls","ceiling"]){
    const bright=paint(part,{...design,temperature_k:6500,brightness_pct:150})!;
    assert.notEqual(bright.color,paint(part)?.color);
    assert.deepEqual(bright,{...paint(part),color:bright.color});
  }
});

test("같은 벽의 앞뒤를 별개 방에 배정하고 원본·UV·높이와 지정하지 않은 구역을 보존한다",()=>{
  const adjacent={...floor.spaces[0],id:"studio",boundary:[[12,0],[16,0],[16,8],[12,8]] as [number,number][]};
  const yard={...adjacent,id:"yard",kind:"outdoor",boundary:[[16,0],[22,0],[22,8],[16,8]] as [number,number][]};
  const level={...floor,spaces:[...floor.spaces,adjacent,yard]};
  const source=new THREE.BufferGeometry();
  source.setAttribute("position",new THREE.Float32BufferAttribute([
    12,0,0, 12,3,0, 12,0,-6, // -x
    12,0,0, 12,0,-6, 12,3,0, // +x
    18,0,0, 18,3,0, 18,0,-6, // outside
    2,0,-1, 4,.4,-1, 2,0,-3, // measured slope
  ],3));
  source.computeVertexNormals();
  const geometry=projectedSurface(source,"plaster");
  const uv=geometry.attributes.uv.array.slice();
  assert.deepEqual(groupRoomFinishes(geometry,level,new Set(["hall","studio","yard"]),true),["hall","studio",undefined]);
  assert.deepEqual(geometry.groups.map(g=>[g.start,g.count,g.materialIndex]),[[0,6,0],[6,3,1],[9,3,2]]);
  assert.deepEqual(Array.from(geometry.index!.array),[0,1,2,9,10,11,3,4,5,6,7,8]);
  assert.deepEqual(geometry.attributes.position.array,source.attributes.position.array);
  assert.deepEqual(geometry.attributes.uv.array,uv);
  assert.equal(source.index,null);
  assert.equal(source.hasAttribute("uv"),false);
  assert.deepEqual(groupRoomFinishes(geometry,level,new Set(["studio"]),true),[undefined,"studio"]);
  assert.deepEqual(geometry.groups.map(g=>g.count),[9,3]);
  source.dispose();
  geometry.dispose();
});

test("도메인 외벽 두께 안에서만 실내 마감재를 연장한다",()=>{
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute("position",new THREE.Float32BufferAttribute([
    -.2,0,0, -.2,3,0, -.2,0,-6,
    -.4,0,0, -.4,3,0, -.4,0,-6,
  ],3));
  geometry.computeVertexNormals();
  const hall=new Set(["hall"]);
  assert.deepEqual(groupRoomFinishes(geometry,floor,hall,true),["hall",undefined]);
  assert.deepEqual(groupRoomFinishes(geometry,{...floor,wall_thickness_m:.12},hall,true),[undefined]);
  assert.deepEqual(groupRoomFinishes(geometry,floor,hall),[undefined]);
  geometry.dispose();
});

test("야외가 붙은 위층에서 실내 조명의 중심과 층 높이·노출을 보존한다",()=>{
  const outside={...floor.spaces[0],id:"yard",kind:"outdoor",boundary:[[0,8],[12,8],[12,30],[0,30]] as [number,number][]};
  const doc={appearance:{light:"evening",exposure:.84}} as LayoutDoc;
  const rig=levelLighting({floor:{...floor,spaces:[...floor.spaces,outside]},doc,offset:[-3,1],elevation:3.6});
  assert.deepEqual([rig.x,rig.z,rig.elevation,rig.h,rig.evening,rig.exposure],[3,-5,3.6,3,true,.84]);
});

test("단독 공간의 보조등은 조명 설정을 따르고 다른 방이 있으면 전체 층에 색을 입히지 않는다",()=>{
  const doc:LayoutDoc={schema_version:"1",objects:[],zones:[],staff:[],door_states:[],min_aisle_m:1.2,
    room_interiors:{hall:{...defaultDesigns.lounge,brightness_pct:0}}};
  const rig=levelLighting({floor,doc});
  assert.equal(rig.fillGain,0);
  assert.equal(rig.fillColor,"#ffbe7c");
  const other={...floor.spaces[0],id:"other"};
  const shared=levelLighting({floor:{...floor,spaces:[...floor.spaces,other]},doc});
  assert.equal(shared.fillGain,1);
  assert.equal(shared.fillColor,undefined);
});
