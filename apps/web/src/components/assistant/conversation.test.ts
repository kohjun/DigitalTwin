import assert from "node:assert/strict";
import test from "node:test";
import type { ConversationMessage, ConversationOut, ConversationReceipt, PlacePreview } from "@/lib/api";
import { changeSummary, markDesign, messageLimit, openChoices, restoreConnections, saveBody, savedChoices, savedMessages } from "./conversation.ts";
import { keptChoices, mergeBrief, summary } from "./eventPlanning.ts";

const preview: PlacePreview = {
  place: { name: "카페", category: "cafe", width_m: 8, depth_m: 6, address: "", floor_label: "", source_label: "" },
  reconstruction_id: "reconstruction", glb_url: "/private/preview.glb",
  floor: { id: "floor", name: "1층", elevation_m: 0, spaces: [], openings: [], columns: [], fixed_objects: [],
    floor_zones: [], overhead_obstructions: [], no_go_zones: [], safety_assets: [] },
  doc: { schema_version: "1", objects: [], zones: [], staff: [], door_states: [], min_aisle_m: 1.2 },
  report: { issues: [], route_widths: [], narrow_zones: [], walkable_area_m2: null, blocked: false },
};
const project: ConversationOut = {
  name: "카페", venue_id: "venue", version: 3, keep_messages: true, selected: "b",
  choices: [
    { key: "a", title: "원안", layout_id: "layout-a", revision: 0, preview },
    { key: "b", title: "통로형", layout_id: "layout-b", revision: 2, preview },
  ],
  messages: [
    { role: "user", text: "통로를 넓혀줘", choice_key: "a", revision: 0 },
    { role: "agent", text: "통로를 넓혔어요.", choice_key: "b", revision: 2 },
  ],
};
const options = { name: " 카페 ", titles: {}, copy: false, keep: true };

test("위층의 임시 자료가 만료되면 연결 가능한 층과 야외를 열고 나머지 참조는 재시도용으로 보존한다",async()=>{
  const levels=[2,3,4].map(i=>({name:i+"층",sketch:{place:preview.place,reconstruction_id:String(i)},rise:3.3,
    bottom:[1,2] as [number,number],top:[5,2] as [number,number],axis:[1,0] as [number,number],run:4,width:1}));
  const draft={levels,yard:{door:"entry",width:5,depth:4}};
  const partial=await restoreConnections(draft,async sketch=>{
    if(sketch.reconstruction_id==="3")throw Error("expired");
    return preview;
  });
  assert.deepEqual(partial.links?.levels.map(level=>level.name),["2층"]);
  assert.deepEqual(partial.links?.yard,draft.yard);
  assert.deepEqual(partial.pendingLinks,draft);
  const recovered=await restoreConnections(partial.pendingLinks!,async()=>preview);
  assert.equal(recovered.links?.levels.length,3);
  assert.equal(recovered.pendingLinks,undefined);
});

test("층과 야외 연결은 다시 열고 복사할 수 있으며 저장 시 원본 도면 대신 스케치와 좌표만 보낸다",()=>{
  const draft={name:"2층",sketch:{place:preview.place,reconstruction_id:"second"},rise:3.3,
    bottom:[1,2] as [number,number],top:[5,2] as [number,number],axis:[1,0] as [number,number],run:4,width:1};
  const yard={door:"entry",width:5,depth:6};
  const connections={levels:[{...draft,floor:preview.floor,doc:preview.doc}],yard};
  const [a]=openChoices({...project,choices:[{...project.choices[0],connections}]});
  assert.deepEqual(a.links,connections);
  const send=(copy=false)=>saveBody(project,[a],"a",[],{...options,copy}).choices[0];
  assert.ok(!("connections" in send()));
  assert.deepEqual(send(true).connections,{levels:[draft],yard});
  const [issued]=openChoices({choices:[{...project.choices[0],connections:{
    ...connections,levels:[{...connections.levels[0],preview}],
  }}]});
  assert.equal(issued.links?.levels[0].preview?.glb_url,preview.glb_url);
  assert.deepEqual(saveBody(project,[issued],"a",[],{...options,copy:true}).choices[0].connections,{levels:[draft],yard});
  a.linksChanged=true;
  assert.deepEqual(send().connections,{levels:[draft],yard});
  a.links=undefined;
  assert.equal(send().connections,null);
});

test("통로만 바꾸면 기존 최소 좌석, 인원과 가구 고정은 유지하고 면적에서 추정한 좌석은 상속하지 않는다",()=>{
  const previous={attendees:20,seats:16,fixed_ids:["chair"],prefer_window:true,budget_krw:0};
  const next=mergeBrief(previous,{attendees:null,aisle_m:1.5,seats:null,prefer_window:false,fixed_ids:[]});
  assert.equal(next.seats,16);
  assert.equal(next.attendees,20);
  assert.deepEqual(next.fixed_ids,["chair"]);
  assert.equal(next.prefer_window,true);
  assert.match(summary(next),/20명 · 최소 16석 · 통로 1.5m · 예산 0원/);
  assert.equal(mergeBrief({...next,seats:null},{seats:0,prefer_window:false}).seats,0);
  assert.equal(mergeBrief({attendees:10,prefer_window:false},{attendees:20,prefer_window:false}).seats,undefined);
});

test("조건 재생성은 확인하지 않은 임시 후보만 교체하고 저장본, 선택과 직접 편집을 유지한다",()=>{
  const [a,b]=openChoices(project);
  const scenario={base_key:"a",brief:{attendees:20,prefer_window:false}};
  const tmp={...b,layout_id:undefined,temporary:true,scenario,draft:{...b.draft,id:"c"}};
  const choices=[a,{...b,scenario,temporary:true},tmp];
  assert.deepEqual(keptChoices(choices,"a","a"),choices.slice(0,2));
  assert.equal(keptChoices(choices,"a","c").length,3);
  assert.equal(keptChoices([a,{...tmp,modified:true}],"a","a").length,2);
});

test("후보만 따로 저장하면 포함된 안을 비용 기준으로 삼고 측정값은 클라이언트에서 보내지 않는다",()=>{
  const [a,b]=openChoices(project);
  const brief={purpose:"lecture" as const,seats:16,prefer_window:false};
  b.scenario={base_key:"a",brief};
  const saved=saveBody(undefined,[a,b],"b",[],options);
  assert.equal(saved.choices.length,1);
  assert.deepEqual(saved.choices[0].scenario,{base_key:"b",brief});
  assert.ok(!("assessment" in saved.choices[0]));
});

test("첫 저장은 선택한 안과 체크한 안만 포함하고, 미리보기와 원본 첨부 정보는 제외한다", () => {
  const choices = ["a", "b", "c"].map(id => {
    const draft = { id, sketch: { place: preview.place } };
    return { title: id, model: preview, initial: draft, draft };
  });
  const message = { ...project.messages[0], file: "private.jpg" };
  const body = saveBody(undefined, choices, "b", [message, project.messages[1]],
    { ...options, titles: { c: " 창가형 " } }, "team");
  assert.deepEqual(body, {
    name: "카페", expected_workspace_id: "team", expected_version: 0, venue_id: null, selected: "b", keep_messages: true,
    choices: [
      { key: "b", title: "b", sketch: choices[1].draft.sketch },
      { key: "c", title: "창가형", sketch: choices[2].draft.sketch },
    ],
    messages: [
      { role: "user", text: "통로를 넓혀줘" },
      { role: "agent", text: "통로를 넓혔어요.", choice_key: "b", revision: null },
    ],
  });
});

test("다른 기기에서 열고 수정하면 기존 안의 버전을 보존하고 변경된 안의 스케치만 전송한다", () => {
  const choices = openChoices(project);
  choices[1].modified = true;
  choices[1].draft = { id: "b", sketch: { ...choices[1].draft.sketch, measured_depth_m: 7 } };
  const body = saveBody(project, choices, "b", project.messages, { ...options, titles: { b: "수정안" } }, "team");
  assert.equal(body.venue_id, project.venue_id);
  assert.equal(body.expected_version, project.version);
  assert.deepEqual(body.choices, [
    { key: "a", title: "원안", layout_id: "layout-a", revision: 0 },
    { key: "b", title: "수정안", layout_id: "layout-b", revision: 2,
      sketch: { place: preview.place, reconstruction_id: "reconstruction", omitted_decor: undefined, measured_depth_m: 7 } },
  ]);
  assert.deepEqual(body.messages, project.messages);
  assert.equal(choices[1].initial.sketch.measured_depth_m, undefined);
});

test("최종 시안과 작업 중인 시안은 별도이며 해제도 저장한다",()=>{
  const original=openChoices(project);
  const marked=markDesign(original,"b");
  const request=saveBody(project,marked,"a",[],options);
  assert.equal(request.selected,"a");
  assert.equal(request.choices[1].design_final,true);
  assert.equal(original[1].designFinal,undefined);
  const restored=openChoices({...project,choices:project.choices.map(c=>({...c,design_final:c.key==="b"}))});
  assert.equal(restored[1].designFinal,true);
  const changed=markDesign(restored,"a");
  assert.deepEqual(changed.map(c=>c.designFinal),[true,false]);
  assert.equal(saveBody(project,markDesign(changed),"a",[],options).choices[0].design_final,false);
  assert.throws(()=>markDesign(original,"unknown"));
});

test("복사본에 원본 프로젝트와 배치안의 식별자나 기존 메시지 버전을 넘기지 않는다", () => {
  const choices = openChoices(project);
  const body = saveBody(project, choices, "b", project.messages, { ...options, copy: true });
  assert.equal(body.venue_id, null);
  assert.equal(body.expected_version, 0);
  assert.deepEqual(body.choices, [{ key: "b", title: "통로형", sketch: choices[1].draft.sketch }]);
  assert.deepEqual(body.messages, [
    { role: "user", text: "통로를 넓혀줘" },
    { ...project.messages[1], revision: null },
  ]);
});

test("대화는 최근 300개만 순서대로 저장하고 저장을 끄면 기존 기록도 전송하지 않는다", () => {
  const messages: ConversationMessage[] = Array.from({ length: messageLimit + 1 }, (_, i) => ({ role: "user", text: String(i) }));
  const save = (keep: boolean) => saveBody(project, openChoices(project), "a", messages, { ...options, keep });
  assert.deepEqual(save(true).messages, messages.slice(-300));
  const off = save(false);
  assert.equal(off.keep_messages, false);
  assert.deepEqual(off.messages, []);
  assert.equal(off.choices.length, 2);
});

test("저장 응답을 키로 맞추고 새 메시지에만 확정된 배치 버전을 연결한다", () => {
  const choices = openChoices(project);
  choices[1].modified = true;
  const receipt: ConversationReceipt = {
    venue_id: "venue", version: 4, selected: "b",
    choices: [
      { key: "b", title: "수정안", layout_id: "layout-b", revision: 3 },
      { key: "a", title: "원안", layout_id: "layout-a", revision: 1 },
    ],
  };
  const saved = savedChoices(choices, receipt);
  assert.deepEqual(saved.map(c => [c.draft.id, c.title, c.layout_id, c.revision, c.modified]), [
    ["b", "수정안", "layout-b", 3, false], ["a", "원안", "layout-a", 1, false],
  ]);
  assert.equal(choices[1].modified, true);
  const pending: ConversationMessage = { role: "agent", text: "완료", choice_key: "b", revision: null };
  const unbound: ConversationMessage = { role: "user", text: "둘러보기" };
  assert.deepEqual(savedMessages([...project.messages, pending, unbound], receipt),
    [...project.messages, { ...pending, revision: 3 }, unbound]);
});

test("충돌 안내는 배치 버전과 이름, 추가된 안, 선택 변경을 구분한다", () => {
  const choices = openChoices(project);
  const latest: ConversationOut = {
    ...project, selected: "c", version: 4,
    choices: [
      { ...project.choices[1], revision: 3 },
      { ...project.choices[0], title: "기본형" },
      { key: "c", title: "창가형", preview, layout_id: "layout-c", revision: 0 },
    ],
  };
  assert.equal(changeSummary(latest, choices, "b"), "통로형 버전 2 → 3, 원안 → 기본형, 창가형 추가, 선택한 안 · 창가형");
  assert.equal(changeSummary({ ...project, keep_messages: false }, choices, "b"), "대화 또는 저장 설정이 바뀌었습니다.");
});
