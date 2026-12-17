import test from "node:test";
import assert from "node:assert/strict";
import {compareDraft,draftKey,finishImport,parseDraft,pathScope,persistDraft} from "./path-sync.ts";
import type {TourPath} from "./tour-path.ts";

function device(){
  const entries=new Map<string,string>();
  return {
    getItem:(key:string)=>entries.get(key)??null,
    setItem:(key:string,value:string)=>{entries.set(key,value);},
    removeItem:(key:string)=>{entries.delete(key);},
  };
}

const path:TourPath={frames:[
  {time:0,heading:1,pitch:0,point:{x:2,y:2,height:0,level:0}},
  {time:1,heading:2,pitch:-.1,point:{x:2,y:3,height:2,level:1,stairProgress:.7,pathHeading:2}},
],duration:1};
const draft={path,expected_revision:3};

test("사용자·프로젝트·발행본·저장 배치와 장면별로 임시 경로를 분리한다",()=>{
  const saved={venue:"one",choice:"plan",revision:2};
  const scope=pathScope(saved,"scene");
  for(const other of [
    draftKey(scope,"B"),
    draftKey(pathScope({...saved,venue:"two"},"scene"),"A"),
    draftKey(pathScope({...saved,choice:"other"},"scene"),"A"),
    draftKey(pathScope({...saved,revision:3},"scene"),"A"),
    draftKey(pathScope(saved,"changed"),"A"),
    draftKey(pathScope({venue:"one",edition:2},"scene"),"A"),
  ])assert.notEqual(other,draftKey(scope,"A"));
  assert.notEqual(pathScope({venue:"one",edition:2},"scene"),pathScope({venue:"one",edition:3},"scene"));
});

test("다른 층, 잘못된 타임라인과 버전의 임시 기록은 불러오지 않는다",()=>{
  const raw=JSON.stringify(draft);
  assert.deepEqual(parseDraft(raw,2),draft);
  assert.equal(parseDraft(raw,1),undefined);
  assert.equal(parseDraft("{",2),undefined);
  assert.equal(parseDraft(JSON.stringify({...draft,expected_revision:-1}),2),undefined);
  assert.equal(parseDraft(JSON.stringify({...draft,path:{...path,duration:3}}),2),undefined);
});

test("응답이 유실된 저장과 다른 기기의 수정·공유를 구별한다",()=>{
  const record={revision:4,shared:false,path:{duration:1,frames:path.frames.map(f=>({...f,mark:false,cut:false}))}};
  assert.equal(compareDraft(draft,record),"saved");
  assert.equal(compareDraft(draft,{...record,revision:3}),"pending");
  assert.equal(compareDraft(draft,{...record,shared:true}),"conflict");
  assert.equal(compareDraft(draft,null),"conflict");
  assert.equal(compareDraft({path,expected_revision:0},null),"pending");
  record.path.frames[1].mark=true;
  assert.equal(compareDraft(draft,record),"conflict");
  record.path.frames[1].mark=false;
  record.path.frames[1].point={...path.frames[1].point,stairProgress:.6};
  assert.equal(compareDraft(draft,record),"conflict");
});

test("창을 다시 열어 저장할 수 있고 늦은 응답은 다른 탭의 새 경로를 지우지 않는다",()=>{
  const storage=device();
  assert.ok(persistDraft(storage,"key",undefined,draft));
  const reopened=parseDraft(storage.getItem("key"),2);
  const newer={...draft,expected_revision:4};
  assert.ok(persistDraft(storage,"key",reopened,newer));
  assert.equal(persistDraft(storage,"key",reopened,undefined),false);
  assert.equal(persistDraft(storage,"key",undefined,draft),false);
  assert.deepEqual(parseDraft(storage.getItem("key"),2),newer);
  assert.ok(persistDraft(storage,"key",newer,undefined));
  assert.equal(storage.getItem("key"),null);
});

test("이전 기기 경로는 가져오기를 선택하고 같은 기록이 서버에 저장된 경우에만 지운다",()=>{
  const storage=device(),raw=JSON.stringify(path);
  storage.setItem("old",raw);
  finishImport(storage,"old",draft);
  assert.equal(storage.getItem("old"),raw);
  const accepted=parseDraft(JSON.stringify({...draft,imported:"old"}),2)!;
  const changed=JSON.stringify({...path,frames:path.frames.map(f=>({...f,heading:3}))});
  storage.setItem("old",changed);
  finishImport(storage,"old",accepted);
  assert.equal(storage.getItem("old"),changed);
  storage.setItem("old",raw);
  finishImport(storage,"old",accepted);
  assert.equal(storage.getItem("old"),null);
});
