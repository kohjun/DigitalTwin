import assert from "node:assert/strict";
import test from "node:test";
import type {LayoutObject,PlacePreview} from "@/lib/api";
import {newChoice} from "./conversation.ts";
import {editionChanges} from "./editionDiff.ts";
import {detailCommand,isDetailRequest} from "./designCommand.ts";
import {designReport} from "./designReport.ts";
import {designSurvey} from "./designSurvey.ts";
import {designCsv,designFilename,designJson,type Handoff} from "./designFiles.ts";
import {designHtml} from "./designSheet.ts";
import {decodeWorksheet,fieldCsv,fillStock,measurement,products,quote} from "./delivery.ts";

function sample(variant=false){
  const objects:LayoutObject[]=Array.from({length:12},(_,i)=>({
    id:"private-item-"+i,label:"작업 의자 "+(i+1),height_m:.8,mount_offset_m:0,type:"chair",
    footprint:{shape:"rect",center:[i+.5,3],size:[.5,.42],rotation_deg:90},blocks_walking:true,tags:[],
    model_preset:"chair_wood",color:variant && !i?"#456789":"#123456",
  }));
  const preview:PlacePreview={
    place:{name:"회의실",category:"cafe",width_m:12,depth_m:8,address:"",floor_label:"",source_label:""},
    glb_url:"/private-asset",floor:{id:"private-floor",name:"전시",elevation_m:0,
      spaces:[{id:"private-hall",name:"홀",kind:"room",source:"drawing",ceiling_m:2.7,clear_height_m:2.7,
        boundary:[[0,0],[12,0],[12,8],[0,8]]}],
      openings:[{id:"private-door",kind:"door",space_id:"private-hall",edge_index:0,offset_m:4,width_m:1.2,
        height_m:2.2,source:"estimated",passable:true,roles:[]}],
      columns:[],fixed_objects:[],floor_zones:[],overhead_obstructions:[],no_go_zones:[],safety_assets:[]},
    doc:{schema_version:"1",objects,zones:[],staff:[],door_states:[],min_aisle_m:1.2},
    report:{issues:[],route_widths:[],narrow_zones:[],walkable_area_m2:null,blocked:false},
  };
  const choice=newChoice("홀",preview);
  const floors=designReport(choice),survey=designSurvey(choice,floors);
  const data:Handoff={title:"테스트",version:7,date:"2026년 12월 16일",estimated:true,floors,images:[""],note:"",survey};
  return {survey,data,list:products(choice,data,survey),preview};
}
test("발행 버전의 마감과 품목을 대조하고 자리 이동과 교체, 식별자 변경을 구분한다",()=>{
  const old=sample().data.floors;
  const now=structuredClone(old);
  const room=now[0].rooms[0];
  room.floor="월넛";room.items[0].x=5.630000000000001;
  room.items[1].material="금속";room.items[3].id="new";
  const changes=editionChanges(old,now);
  assert.deepEqual(changes.map(c=>c.field),["바닥","이동·회전","재질","삭제","추가"]);
  assert.match(changes[1].now,/5\.63,/);
  assert.equal(editionChanges(old,structuredClone(old)).length,0);
});

test("채팅에서 선택한 가구나 명시한 순서에만 재질을 적용하고 기존 마감은 보존한다",()=>{
  const model=sample().preview;
  assert.equal(isDetailRequest("2층 바닥을 월넛으로 바꿔 줘"),true);
  assert.equal(isDetailRequest("오크 테이블 추가"),false);
  assert.throws(()=>detailCommand(model,"바닥을 월넛으로 변경"),/스타일/);
  model.doc.room_interiors={"private-hall":{style:"modern",wall_finish:"plaster",brightness_pct:100,temperature_k:4100}};
  assert.deepEqual(detailCommand(model,"바닥을 월넛으로 바꿔줘").finishes,
    {floor_finish:"walnut",wall_finish:"plaster",ceiling_finish:undefined});
  assert.throws(()=>detailCommand(model,"의자를 가죽으로 바꿔 줘"),/번호/);
  assert.deepEqual(detailCommand(model,"의자 2번을 가죽으로 바꿔 줘").furniture,{"private-item-1":{material:"leather"}});
  assert.deepEqual(detailCommand(model,"선택한 의자를 #654321 색상으로 변경","private-item-0").furniture,
    {"private-item-0":{color:"#654321"}});
  assert.throws(()=>detailCommand(model,"의자와 테이블을 금속으로 변경"),/한 종류/);
});
test("발행본의 번호·설치 번호와 치수 근거를 유지하고 개인 식별자를 내보내지 않는다",()=>{
  const {data}=sample();
  for(const f of [designHtml(data),designCsv(data),designJson(data)]){
    assert.match(f,/1-F01/);
    assert.match(f,/도면/);
    assert.doesNotMatch(f,/private-|https?:/);
  }
  assert.match(designHtml(data),/v7.*3D 이미지 없이/s);
  assert.match(designCsv(data),/"v7"/);
  assert.equal(JSON.parse(designJson(data)).version,7);
  assert.equal(designFilename("테스트","html",7),"테스트-v7.html");
});
test("추정 문 폭 보정은 별도 실측 기록으로만 남긴다",()=>{
  const {survey,data,list}=sample();
  const door=survey[0].entries.find(e=>e.kind==="opening")!;
  assert.equal(door.source,"추정");
  assert.equal(measurement(door,"폭",{}).delta,null);
  assert.equal(measurement(door,"폭",{"1-D01-폭":"0"}).delta,null);
  const original=designJson(data);
  const values={"1-D01-폭":"1150","1-D01-note":"=unsafe"};
  assert.equal(measurement(door,"폭",values).delta,-50);
  assert.equal(door.values["폭"],1200);
  assert.match(fieldCsv("실측",data,survey,list,values),/1200,1150,-50,"'=unsafe"/);
  assert.equal(designJson(data),original);
});
test("필요 12개, 사용 가능 8개이면 부족분 4개만 합산하고 출처 없는 가격은 보류한다",()=>{
  const {list,survey,data}=sample(),p=list[0];
  assert.equal(list.length,1);
  assert.equal(p.required,12);
  assert.equal(quote(p,{}).shortage,null);
  const base={"P1-stock":"8","P1-price":"12000","P1-mode":"대여"};
  assert.equal(quote(p,base).shortage,4);
  assert.equal(quote(p,base).amount,null);
  const values={...base,"P1-source":"업체 견적","P1-date":"2026-12-16"};
  assert.equal(quote(p,values).amount,48000);
  assert.equal(quote(p,{"P1-stock":"12"}).amount,0);
  assert.match(fieldCsv("견적",data,survey,list,values),/,12,8,4,"대여",12000,"업체 견적","2026-12-16",48000/);
});
test("동일 모델 다른 사양에 중복 할당하지 않으며 직접 입력한 보유량을 보존한다",()=>{
  const stock=[{model_key:"preset:chair_wood",quantity:8,label:"의자",revision:3,required:12}];
  const {list}=sample();
  assert.deepEqual(fillStock(list,{},stock),{"P1-stock":"8"});
  assert.deepEqual(fillStock(list,{"P1-stock":"0"},stock),{});
  assert.deepEqual(fillStock(sample(true).list,{},stock),{});
});
test("설치 확인표는 발행 버전과 품목 번호를 유지하고 메모를 텍스트로 내보낸다",()=>{
  const {list,data,survey}=sample();
  const v=decodeWorksheet('{"1-F01-status":"대체","1-F01-install":"+제품","floor-0문 열림":"1"}');
  assert.throws(()=>decodeWorksheet('{"bad":true}'));
  assert.match(fieldCsv("설치",data,survey,list,v),/"v7".*"1-F01".*"대체","'\+제품","미확인","확인","미확인"/);
});
