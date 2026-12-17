import test from "node:test";
import assert from "node:assert/strict";
import type { DraftAction, LayoutObject, PlacePreview, PlaceSketch, Point } from "@/lib/api";
import { assemble } from "../archviz/connect-levels.ts";
import type { Links, Yard } from "../archviz/connected-types.ts";
import { draftOf, newChoice, saveBody, type Choice, type Draft } from "./conversation.ts";
import { changeFloor, floorLabel, ground, historyAt, onFloor, yardAt } from "./levelEdits.ts";
import { areaOf, propose, section } from "./refinement.ts";
import { styleAction, styleReply, styleRooms } from "./interiors.ts";
import { customAction, finishesOf, previewCustom, roomFurniture } from "./individualDesign.ts";
import { changedItems, designReport } from "./designReport.ts";
import { designCsv, designFilename, designJson, type Handoff } from "./designFiles.ts";
import { designHtml } from "./designSheet.ts";

const upstairs={index:1,outside:false};
const terrace={index:1,outside:true};
const garden={index:0,outside:true};
const add:DraftAction={op:"add",kind:"plant",count:1,dx_m:0,dy_m:0,rotation_deg:90,style:"open"};

function room(id:string,edge=0,center?:Point):PlacePreview {
  const objects:LayoutObject[]=center?[{id:"plant",type:"prop",label:"화분",height_m:1,mount_offset_m:0,
    footprint:{shape:"rect",center,size:[.5,.5],rotation_deg:0},blocks_walking:true,tags:[]}]:[];
  return {
    place:{name:"카페",category:"cafe",width_m:12,depth_m:8,address:"",floor_label:"",source_label:""},
    reconstruction_id:id,glb_url:"/private/"+id+".glb",
    floor:{id:"floor",name:"홀",elevation_m:0,
      spaces:[{id:"hall",name:"홀",kind:"room",boundary:[[0,0],[12,0],[12,8],[0,8]],
        ceiling_m:3,clear_height_m:3,source:"drawing"}],
      openings:[{id:"door",space_id:"hall",kind:"door",edge_index:edge,offset_m:3,width_m:2,height_m:2.1,
        connects_to:"outside",roles:[],passable:true,source:"drawing"}],
      columns:[],fixed_objects:[],floor_zones:[],overhead_obstructions:[],no_go_zones:[],safety_assets:[]},
    doc:{schema_version:"1",objects,zones:[],staff:[],door_states:[],min_aisle_m:1.2},
    report:{issues:[],route_widths:[],narrow_zones:[],walkable_area_m2:null,blocked:false},
  };
}

function venue(edge=0):Choice & {links:Links} {
  const base=room("base"),upper=room("upper",edge);
  const yard:Yard={width:6,depth:4,door:"door",kind:"yard"};
  const choice=newChoice("원안",base,draftOf(base,"a"));
  const links:Links={yard,levels:[{name:"라운지",floor:upper.floor,doc:upper.doc,
    sketch:draftOf(upper,"b").sketch,rise:3.16,bottom:[2,2],top:[7,3],axis:[1,0],run:4,width:1,
    yard:{...yard,kind:"terrace"}}]};
  assert.deepEqual(assemble(base,links).errors,[]);
  return {...choice,links};
}

const service={
  previewPlace:async (sketch:PlaceSketch)=>room(sketch.reconstruction_id!),
  applyPlaceAction:async (sketch:PlaceSketch)=>room(sketch.reconstruction_id+"-edited",0,[9,6]),
};
const offline={
  previewPlace:async()=>assert.fail("야외 가구를 편집하며 서버에 도면 조회를 요청했습니다."),
  applyPlaceAction:async()=>assert.fail("야외 가구를 실내 도면에 추가하려 했습니다."),
};

test("2층 인테리어는 계단을 비우고 자동 소품을 선택하지 않으며 1층과 독립적으로 되돌린다",async()=>{
  const choice=venue(), action=styleAction("hall","lounge");
  const styled=room("styled",0,[10,6]);
  styled.doc.objects[0]={...styled.doc.objects[0],id:"style_0_lounge_1",model_preset:"cove_light",
    blocks_walking:false,height_m:.12,mount_offset_m:2.62};
  const result=await changeFloor(choice,upstairs,action,[],{...offline,
    applyPlaceAction:async(sketch,request,keepout)=>{
      assert.deepEqual(request,action);
      assert.equal(sketch.reconstruction_id,"upper");
      assert.ok(keepout?.length);
      return styled;
    }});
  assert.equal(result.selected,null);
  assert.equal(result.choice.model,choice.model);
  assert.equal(styleRooms(styled)[0].style,"lounge");
  assert.match(styleReply(styled,action),/호텔 라운지[^]*간접조명 1개/);
  const restored=await changeFloor(result.choice,upstairs,"undo",result.history,{
    ...offline,previewPlace:async s=>room(s.reconstruction_id!)});
  assert.equal(restored.choice.links!.levels[0].sketch.reconstruction_id,"upper");
});

test("2층 조명만 수정해도 이력에 남고 이전 조명으로 돌아간다",async()=>{
  const choice=venue(), upper=choice.links.levels[0];
  const before=room("upper");
  before.doc.room_interiors={hall:{style:"modern",brightness_pct:90,temperature_k:3900}};
  upper.preview=before;upper.doc=before.doc;
  const settings={brightness_pct:0,temperature_k:2850};
  const action=styleAction("hall","modern",settings,true);
  assert.equal(action.op,"lighting");
  assert.equal("interior_style" in action,false);
  const after=room("lights");
  after.doc.room_interiors={hall:{...settings,style:"modern"}};
  const result=await changeFloor(choice,upstairs,action,[],{...offline,applyPlaceAction:async()=>after});
  assert.equal(result.selected,null);
  assert.equal(result.choice.model,choice.model);
  assert.deepEqual(result.choice.links?.levels[0].doc.objects,before.doc.objects);
  assert.equal(styleRooms(after)[0].design.brightness_pct,0);
  assert.match(styleReply(after,action),/밝기 0% · 색온도 2850 K/);
  const undo=await changeFloor(result.choice,upstairs,"undo",result.history,{...offline,previewPlace:async()=>before});
  assert.deepEqual(undo.choice.links?.levels[0].doc.room_interiors,before.doc.room_interiors);
});

test("개별 마감과 가구는 변경된 항목만 보내고 미리보기와 초기화가 원래 배치에 영향을 주지 않는다",()=>{
  const m=room("samples",0,[5,4]);
  const design={style:"modern" as const,brightness_pct:71,temperature_k:3900,wall_finish:"sand" as const};
  m.doc.room_interiors={hall:design};
  const chair={...m.doc.objects[0],model_preset:"chair_wood",id:"chair",furniture_design:{color:"#224455"}};
  m.doc.objects.push(chair,{...chair,id:"other"},{...chair,id:"upload",model_asset_id:"own"});
  const items=roomFurniture(m,"hall");
  assert.deepEqual(items.map(o=>o.id),["chair","other"]);
  assert.equal(customAction("hall",design,finishesOf(design),items,{chair:{color:"#224455"}}),undefined);
  const edits={chair:{style:"gallery" as const,color:"#661144",material:"leather" as const}};
  const values={...finishesOf(design),floor_finish:"walnut" as const};
  const preview=previewCustom(m.doc,"hall",design,values,edits);
  assert.deepEqual(preview.objects[1].furniture_design,edits.chair);
  assert.equal(preview.objects[2],m.doc.objects[2]);
  assert.equal(preview.room_interiors.hall.wall_finish,"sand");
  assert.equal(preview.room_interiors.hall.brightness_pct,71);
  assert.equal(m.doc.objects[1].furniture_design?.color,"#224455");
  const reset=customAction("hall",design,{},items,{chair:{},upload:{}});
  assert.deepEqual(reset?.finishes,{});
  assert.deepEqual(reset?.furniture,{chair:{}});
  assert.equal(previewCustom(m.doc,"hall",design,{},{chair:{}}).room_interiors.hall.wall_finish,undefined);
});

test("야외 구역을 제외해도 방 번호가 유지되고 방별 적용 수에 기존 가구를 세지 않는다",()=>{
  const m=room("multiple",0,[7,4]),hall=m.floor.spaces[0];
  m.floor.spaces=[{...hall,kind:"outdoor",id:"yard"},hall,{...hall,id:"study"}];
  m.doc.objects.push({...m.doc.objects[0],id:"style_2_modern_1",model_preset:"flush_light"});
  const rooms=styleRooms(m);
  assert.deepEqual(rooms.map(o=>o.style),[undefined,"modern"]);
  assert.equal(rooms[1].summary,"천장등 1개");
});

test("실측은 모든 지상층 배치에 반영하고 추가 사진은 현재 안에만 사용한다",async()=>{
  const a=venue(),b=newChoice("두 번째",room("other"));
  const media=[{plan:false,file:new File(["data"],"secret.jpg")}];
  const region=section(areaOf(a.model),4);
  assert.deepEqual(region,[[0,0],[12,4]]);
  assert.deepEqual(section([[-3,2],[5,8]],2),[[1,2],[5,8]]);
  const result=await propose([a,b],a,0,{measures:{wall:.3},observation:b.draft.sketch,turn:0,region,media},async body=>{
    const first=body.sketch.reconstruction_id==="base";
    assert.equal(body.wall_thickness_m,.3);
    assert.equal(!!body.observation,first);
    assert.equal(!!body.keepout?.length,first);
    const preview=room(first?"new":"other-new");
    preview.floor.wall_thickness_m=.3;
    return {preview,added:+first,skipped:0};
  });
  assert.equal(result.added,1);
  assert.equal(result.choices[0].initial.sketch.reconstruction_id,"new");
  assert.equal(result.choices[1].draft.sketch.reconstruction_id,"other-new");
  assert.equal(a.draft.sketch.reconstruction_id,"base");
  const saved=saveBody(undefined,result.choices,"a",[],{name:"프로젝트",titles:{},keep:true,copy:false});
  assert.equal(JSON.stringify(saved).includes("media"),false);
});

test("위층 보정은 아래층을 보존하고 계단과 충돌하는 층고는 적용 전에 차단한다",async()=>{
  const a=venue();
  const result=await propose([a],a,1,{measures:{},observation:a.draft.sketch,turn:0,media:[]},async body=>{
    assert.ok(body.keepout?.length);assert.equal(body.sketch.reconstruction_id,"upper");
    return {preview:room("added",0,[9,6]),added:1,skipped:0};
  });
  assert.equal(result.choices[0].model,a.model);
  assert.equal(result.choices[0].links?.levels[0].sketch.reconstruction_id,"added");
  assert.equal(result.choices[0].linksChanged,true);
  await assert.rejects(propose([a],a,0,{measures:{ceiling:4},turn:0,media:[]},async()=>{
    const preview=room("taller");preview.floor.spaces[0].ceiling_m=4;
    return {preview,added:0,skipped:0};
  }),/층고/);
  assert.equal(a.model.floor.spaces[0].ceiling_m,3);
});

test("층 번호와 직접 붙인 층 이름을 해석하고, 지정이 없으면 현재 구역을 유지한다",()=>{
  const {links}=venue();
  assert.equal(floorLabel(links,1),"라운지");
  assert.deepEqual(onFloor(links,"지상 2 층에 화분 추가",garden),{...upstairs,text:"화분 추가",explicit:true});
  assert.deepEqual(onFloor(links,"라운지 테라스에 테이블 2개 추가",ground),{...terrace,text:"테이블 2개 추가",explicit:true});
  assert.deepEqual(onFloor(links,"1층 마당에서 의자 삭제",upstairs),{...garden,text:"의자 삭제",explicit:true});
  assert.deepEqual(onFloor(links,"실내 평면",terrace),{...upstairs,text:"평면",explicit:true});
  assert.deepEqual(onFloor(links,"  화분 추가  ",terrace),{...terrace,text:"화분 추가",explicit:false});
  assert.deepEqual(onFloor(links,"2층 평면",ground),{...upstairs,text:"평면",explicit:true});
  assert.deepEqual(onFloor(links,"야외로",upstairs),{...terrace,text:"",explicit:true});
  assert.throws(()=>onFloor(links,"2층 옥상에 테이블 추가",ground),/테라스/);
  assert.throws(()=>onFloor(links,"3층에 의자 추가",ground),/연결되지 않은 층/);
  assert.throws(()=>onFloor({...links,yard:null},"1층 야외",terrace),/1층.*야외/);
});

test("같은 배치의 층별 실내외 이력과 다른 배치의 이력을 구분한다",()=>{
  const choice=venue();
  const base=choice.draft;
  const upper={...base,level:1};
  const outside={...upper,outdoor:yardAt(choice.links,1)!};
  const history=[base,upper,outside,{...upper,id:"copy"}];
  assert.equal(historyAt(history,choice,ground),base);
  assert.equal(historyAt(history,choice,upstairs),upper);
  assert.equal(historyAt(history,choice,terrace),outside);
  assert.equal(historyAt(history,choice,garden),undefined);
});

test("위층 배치 요청은 해당 층의 스케치와 층 내부 좌표로 변환한 계단 및 진입 구간을 전달한다",async()=>{
  const choice=venue(),before=structuredClone(choice);
  const result=await changeFloor(choice,upstairs,add,[],{
    ...service,
    applyPlaceAction:async (sketch,action,keepout)=>{
      assert.equal(sketch.reconstruction_id,"upper");
      assert.deepEqual(action,add);
      assert.equal(keepout?.length,2);
      const xs=keepout![0].map(([x])=>x);
      assert.equal(Math.min(...xs),3);
      assert.equal(Math.max(...xs),7);
      assert.ok(keepout![1].some(([x])=>x>7));
      return service.applyPlaceAction(sketch);
    },
  });
  assert.equal(result.selected,"plant");
  assert.equal(result.choice.model,choice.model);
  assert.equal(result.choice.linksChanged,true);
  assert.equal(result.choice.links!.levels[0].preview?.reconstruction_id,"upper-edited");
  assert.equal(result.choice.links!.levels[0].initialSketch?.reconstruction_id,"upper");
  assert.deepEqual(choice,before);
});

test("같은 이름의 가구를 두 층에 배치한 후 위층만 되돌려도 1층 편집과 저장 이력은 유지된다",async()=>{
  const item=venue();
  const a=await changeFloor(item,upstairs,add,[],service);
  const b=await changeFloor(a.choice,ground,add,a.history,service);
  assert.equal(a.selected,b.selected);
  const c=await changeFloor(b.choice,upstairs,"undo",b.history,service);
  assert.equal(c.choice.model.reconstruction_id,"base-edited");
  assert.equal(c.choice.links!.levels[0].sketch.reconstruction_id,"upper");
  assert.equal(c.choice.modified,true);
  assert.deepEqual(c.history.map(h=>h.level),[0]);
  await assert.rejects(changeFloor(c.choice,upstairs,"undo",c.history,service),/되돌릴/);
  const d=await changeFloor(c.choice,ground,"undo",c.history,service);
  assert.equal(d.choice.model.reconstruction_id,"base");
  assert.equal(d.history.length,0);
});

test("중간층은 오르내리는 두 경로를 모두 비워 두고 초기화해도 다른 층을 바꾸지 않는다",async()=>{
  const choice=venue(),third=room("third");
  choice.links.levels.push({...choice.links.levels[0],name:"라운지 별관",bottom:[2,5.5],top:[6,5.5],
    floor:third.floor,doc:third.doc,sketch:draftOf(third,"c").sketch});
  assert.equal(onFloor(choice.links,"라운지 별관에 화분 추가",ground).index,2);
  assert.deepEqual(assemble(choice.model,choice.links).errors,[]);
  const a=await changeFloor(choice,upstairs,add,[],{
    ...service,
    applyPlaceAction:async (sketch,_,keepout)=>{
      assert.equal(keepout?.length,4);
      assert.ok(keepout![0].every(([,y])=>y>=2.5 && y<=3.5));
      assert.ok(keepout![2].every(([,y])=>y>=5 && y<=6));
      return service.applyPlaceAction(sketch);
    },
  });
  const b=await changeFloor(a.choice,upstairs,"reset",a.history,service);
  assert.equal(b.choice.links!.levels[0].sketch.reconstruction_id,"upper");
  assert.equal(b.choice.links!.levels[1],choice.links.levels[1]);
  assert.equal(b.choice.model,choice.model);
});

test("계단과 겹치는 변경이 서버에서 반환되어도 기존 도면과 이력을 유지한다",async()=>{
  const choice=venue(),before=structuredClone(choice);
  const history:Draft[]=[choice.draft];
  await assert.rejects(changeFloor(choice,upstairs,add,history,{
    ...service,applyPlaceAction:async()=>room("blocked",0,[4,3]),
  }),/계단/);
  assert.deepEqual(choice,before);
  assert.deepEqual(history,[choice.draft]);
});

test("테라스 가구를 추가·회전·삭제한 후 삭제만 되돌리고 원본 미디어를 제외한 연결을 저장한다",async()=>{
  const choice=venue();
  const a=await changeFloor(choice,terrace,{...add,kind:"chair"},[],offline);
  assert.ok(a.selected);
  const target={...add,kind:"chair" as const,object_id:a.selected};
  const b=await changeFloor(a.choice,terrace,{...target,op:"rotate"},a.history,offline);
  const c=await changeFloor(b.choice,terrace,{...target,op:"remove"},b.history,offline);
  assert.equal(c.selected,null);
  assert.deepEqual(yardAt(c.choice.links!,1)?.items,[]);
  const d=await changeFloor(c.choice,terrace,"undo",c.history,offline);
  const items=yardAt(d.choice.links!,1)?.items;
  assert.equal(items?.[0].angle,90);
  assert.equal(items?.[0].id,a.selected);
  assert.equal(yardAt(d.choice.links!,0)?.items,undefined);
  assert.equal(yardAt(choice.links,1)?.items,undefined);
  const saved=saveBody(undefined,[d.choice],"a",[],{name:"공간",copy:false,keep:false,titles:{}});
  assert.deepEqual(saved.choices[0].connections?.levels[0].yard?.items,items);
  assert.ok(!JSON.stringify(saved).includes("/private/"));
});

test("회전된 외벽의 야외 가구도 사용자가 지정한 도면 방향으로 이동한다",async()=>{
  const a=await changeFloor(venue(1),terrace,add,[],offline);
  const b=await changeFloor(a.choice,terrace,{...add,object_id:a.selected,op:"move",dx_m:-1,dy_m:-1},a.history,offline);
  function point(choice:Choice){
    const floor=assemble(choice.model,choice.links!).building.levels[1];
    const footprint=floor.doc.objects!.find(o=>o.id===a.selected)!.footprint;
    assert.equal(footprint.shape,"rect");
    return footprint.center;
  }
  const [x,y]=point(a.choice),[u,v]=point(b.choice);
  assert.ok(Math.abs(u-x+1)<1e-6 && Math.abs(v-y+1)<1e-6);
});

test("야외 가구의 경계 초과, 가구 겹침과 출입구 막힘을 거부한다",async()=>{
  const a=await changeFloor(venue(),garden,{...add,count:2},[],offline);
  const items=yardAt(a.choice.links!,0)!.items!;
  const {center:[x,y],id}=items[0];
  const before=structuredClone(items);
  for(const [u,v] of [[-1,2],items[1].center,[3,.6]]){
    // The door is on the south wall, so both local axes point opposite plan axes.
    await assert.rejects(changeFloor(a.choice,garden,{...add,op:"move",object_id:id,dx_m:x-u,dy_m:y-v},a.history,offline),/겹칩니다/);
  }
  assert.deepEqual(items,before);
  const cleared=await changeFloor(a.choice,garden,"reset",a.history,offline);
  assert.deepEqual(yardAt(cleared.choice.links!,0)?.items,[]);
  const undo=await changeFloor(cleared.choice,garden,"undo",cleared.history,offline);
  assert.deepEqual(yardAt(undo.choice.links!,0)?.items,before);
});

test("야외 크기 축소로 가구가 잘리면 연결을 보류하고 원래 값을 복원하면 가구를 그대로 유지한다",async()=>{
  const {choice}=await changeFloor(venue(),terrace,add,[],offline);
  const original=choice.links!,upper=original.levels[0];
  const small={...original,levels:[{...upper,yard:{...upper.yard!,depth:1.4}}]};
  assert.match(assemble(choice.model,small).errors[0],/야외 가구/);
  const restored=assemble(choice.model,original);
  assert.deepEqual(restored.errors,[]);
  assert.equal(restored.building.levels[1].doc.objects?.[0].id,upper.yard!.items![0].id);
});

test("시안과 사양서에서 직접 선택한 마감과 가구 본체를 조명 색과 구분해 표시한다",()=>{
  const choice=venue();
  const doc=choice.model.doc;
  doc.room_interiors={hall:{style:"natural",brightness_pct:0,temperature_k:2200,
    floor_finish:"walnut",wall_finish:"sand",ceiling_finish:"concrete"}};
  const chair:LayoutObject={...room("f",0,[8,4]).doc.objects[0],id:"seat",label:"의자 · 자료 기반",
    model_preset:"chair_wood",height_m:.85,color:"#112233",
    footprint:{shape:"rect",center:[8,4],size:[.42,.47],rotation_deg:90}};
  doc.objects=[chair,{...chair,id:"individual",furniture_design:{style:"modern",material:"leather",color:"#AAffCC"},
    footprint:{shape:"rect",center:[10,4],size:[.42,.47],rotation_deg:90}},
    {...chair,id:"style_0_natural_1",label:"펜던트 조명",model_preset:"pendant_lamp",blocks_walking:false},
    {...chair,id:"screen",label:"https://private.invalid",model_preset:"screen",model_asset_id:"private_upload",
      video_url:"https://example.invalid/video",footprint:{shape:"circle",center:[6,6],radius_m:.4}}];
  const report=designReport(choice),main=report[0].rooms[0];
  assert.deepEqual(report.map(f=>f.name),["1층","라운지"]);
  assert.deepEqual([main.floor,main.wall,main.ceiling,main.brightness,main.temperature],
    ["월넛","모래색 회벽","콘크리트",0,2200]);
  assert.deepEqual(main.items[0],{id:"seat",name:"의자",style:"내추럴 우드",material:"리넨",color:"#a7ad88",
    size:"420 × 470 × 850 mm",x:8,y:4,rotation:90,quantity:1});
  const item=main.items[1];
  assert.deepEqual([item.style,item.material,item.color],["모던 미니멀","가죽","#aaffcc"]);
  assert.equal(main.items[2].name,"펜던트 조명");
  assert.equal(main.items[3].size,"800 × 800 × 850 mm");
  assert.equal(main.items[3].material,"기본");
  assert.doesNotMatch(JSON.stringify(report),/자료 기반|private|\.invalid|https:/);
  const upstairs=report[1].rooms[0];
  assert.equal(upstairs.style,"기본");
  assert.equal(upstairs.brightness,null);
  assert.match(upstairs.floor,/오크/);
});

test("동일한 가구는 목록 순서와 무관하게 한 번만 비교하며 추가·제거와 형태·재질·색·위치 변경을 센다",()=>{
  const model=room("one",0,[2,2]);
  const a=designReport(newChoice("비교안",model))[0].rooms[0];
  const item=a.items[0],second={...item,id:"second"};
  const first={...a,items:[item,second]};
  assert.equal(changedItems(first,{...a,items:[second,item]}),0);
  for(const edit of [{style:"모던 미니멀"},{material:"금속"},{color:"#121212"},{size:"1 × 2 × 3 mm"},
      {x:1},{y:9},{rotation:180},{x:1,y:1,rotation:45,color:"#232323"}]){
    assert.equal(changedItems(a,{...a,items:[{...item,...edit}]}),1);
  }
  assert.equal(changedItems(a,{...a,items:[second]}),2);
});

test("유효한 테라스 집기를 층별 도면 좌표에 포함하고 영역 밖 소품도 누락하지 않는다",async()=>{
  const {choice}=await changeFloor(venue(1),terrace,add,[],offline);
  choice.model.doc.objects.push({...room("sample",0,[1,1]).doc.objects[0],label:"보관 소품",
    footprint:{shape:"polygon",points:[[40,0],[41,0],[41,2],[40,2]]}});
  const [first,upper]=designReport(choice);
  assert.equal(first.rooms.at(-1)?.items[0].size,"1000 × 2000 × 1000 mm");
  const outside=upper.rooms.find(r=>r.name==="테라스")!;
  const placed=assemble(choice.model,choice.links!).building.levels[1].doc.objects[0];
  assert.equal(placed.footprint.shape,"rect");
  assert.deepEqual([outside.items[0].x,outside.items[0].y],placed.footprint.center);
  assert.equal(outside.wall,"해당 없음");
  assert.equal(outside.ceiling,"해당 없음");
});

function sampleHandoff():Handoff {
  const [floor]=designReport(newChoice("테스트",room("internal-sketch",0,[4,3])));
  const main=floor.rooms[0];
  main.id="internal-room";
  main.brightness=0;
  main.temperature=3550;
  main.items[0]={...main.items[0],id:"internal-item",name:'오크, "의자"',x:-1.5,rotation:-30};
  floor.rooms.push({...main,id:"internal-secondary",name:"빈 방",brightness:null,temperature:null,items:[]});
  return {title:"선택한 시안",date:"2026년 12월 16일",floors:[floor],images:["data:image/png;base64,private"],
    note:"설치 후\n위치 확인",estimated:true};
}

test("인쇄본은 프로젝트 내부 ID와 원본을 제외하고 제목과 메모를 텍스트로만 출력한다",()=>{
  const data=sampleHandoff();
  const html=designHtml({...data,title:"<가구> & 조명",note:'<img src="bad">',images:["javascript:bad"]});
  assert.doesNotMatch(html,/internal-|private|javascript:|<script|<img /i);
  assert.match(html,/&lt;가구&gt; &amp; 조명/);
  assert.match(html,/&lt;img src=&quot;bad&quot;&gt;/);
  assert.match(html,/빈 방/);
  assert.match(html,/0%/);
  assert.match(html,/3550 K/);
  const pages=designHtml({...data,floors:[...data.floors,...data.floors],images:["data:image/jpeg;base64,abcd",""]});
  assert.equal(pages.match(/<article>/g)?.length,2);
  assert.equal(pages.match(/<img /g)?.length,1);
});

test("사양서 CSV는 빈 방과 0%를 유지하고 한글, 구분자, 개행, 수식 형태의 메모를 보호한다",()=>{
  const data=sampleHandoff();
  const csv=designCsv(data);
  assert.equal(csv[0],"\uFEFF");
  assert.ok(csv.includes('",0,3550,"오크, ""의자""",1,'));
  assert.ok(csv.includes('"500 × 500 × 1000 mm",-1.5,3,-30,"설치 후\r\n위치 확인"\r\n'));
  assert.ok(csv.includes('"빈 방"'));
  assert.doesNotMatch(csv,/internal-|data:image|private/);
  for(const note of ["=1+1"," -1","\t@예시","\n+5","\u200b＝2"]){
    const output=designCsv({...data,note});
    assert.ok(output.endsWith(",\"'" + note.replace("\n","\r\n")+'"\r\n'));
  }
});

test("사양서 JSON은 단위와 실제 수치, 메모와 빈 방을 기록하고 내부 자료는 제외한다",()=>{
  const data=sampleHandoff();
  const text=designJson(data);
  assert.doesNotMatch(text,/internal-|data:image|private|"id"|"images"/);
  const result=JSON.parse(text);
  assert.equal(result.estimated,true);
  assert.equal(result.note,data.note);
  assert.equal(result.title,data.title);
  const [main,empty]=result.floors[0].rooms;
  assert.deepEqual(main.lighting,{brightness_pct:0,temperature_k:3550});
  assert.deepEqual(main.items[0].center_m,{x:-1.5,y:3});
  assert.equal(main.items[0].rotation_deg,-30);
  assert.deepEqual(main.items[0].dimensions_mm,{width:500,depth:500,height:1000});
  assert.deepEqual(empty.items,[]);
  assert.equal(empty.lighting.brightness_pct,null);
});

test("사양서 파일명에서 경로와 금지 문자, 장치명과 끝의 마침표를 정리한다",()=>{
  assert.equal(designFilename("  내 시안... ","html"),"내 시안.html");
  assert.equal(designFilename(" .. ","json"),"디자인 사양서.json");
  for(const title of ["CON","aux.txt","NUL.","Com1","LPT²"]){
    assert.ok(designFilename(title,"csv").startsWith("_"));
  }
  const safe=designFilename('../위험\\폴더:*?"<>|\n'+"🚪".repeat(150),"json");
  assert.doesNotMatch(safe,/[<>:"/\\|?*\r\n]/);
  assert.ok(safe.endsWith(".json"));
  assert.ok(new TextEncoder().encode(safe).length<256);
});
