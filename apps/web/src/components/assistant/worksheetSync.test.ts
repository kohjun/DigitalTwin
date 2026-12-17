import assert from "node:assert/strict";
import test from "node:test";
import {applyCells,chooseCell,editCells,emptyDraft,hasEdits,legacySheetKey,parseRecovery,
  reconcile,recoveries,sheetPrefix} from "./worksheetSync.ts";

const distance="1-W01-길이",memo="1-W01-note",stock="P1-stock",check="floor-0통로 폭";
const original={[distance]:"2500",[memo]:"1차 실측",[check]:"1"};

test("서로 다른 항목은 최신 팀 기록에 병합하고 삭제 및 재고 0도 유지한다",()=>{
  const draft=editCells(original,emptyDraft(),{[distance]:"2600",[stock]:"0",[check]:""});
  const team={...original,[memo]:"2차 확인","1-F01-status":"설치 완료"};
  const result=reconcile(team,draft);
  assert.deepEqual(result.conflicts,[]);
  const next=applyCells(team,result.draft);
  assert.deepEqual(next,{[distance]:"2600",[stock]:"0",[memo]:"2차 확인","1-F01-status":"설치 완료"});
  assert.equal(team[check],"1");
  assert.equal(hasEdits(reconcile(next,draft).draft),false); // lost acknowledgement
});

test("같은 항목의 충돌은 재접속해도 유지하며 항목별로 내 값과 팀 값을 선택한다",()=>{
  const draft=editCells(original,emptyDraft(),{[distance]:"2550",[memo]:"",[stock]:"3"});
  const team={...original,[distance]:"2700",[memo]:"팀 메모"};
  const first=reconcile(team,draft);
  assert.deepEqual(first.conflicts,[distance,memo]);
  const retry=reconcile(team,parseRecovery(JSON.stringify(first.draft),false));
  assert.deepEqual(retry,first);
  const one=chooseCell(team,retry.draft,memo,false);
  assert.deepEqual(one.conflicts,[distance]);
  const done=chooseCell(team,one.draft,distance,true);
  assert.deepEqual(done.conflicts,[]);
  assert.deepEqual(applyCells(team,done.draft),{...team,[distance]:"2550",[stock]:"3"});
  assert.deepEqual(reconcile({...team,[distance]:"2800"},done.draft).conflicts,[distance]);
});

test("저장 응답을 기다리는 사이에 새로 입력하거나 지운 값도 다음 저장에 포함한다",()=>{
  const first=editCells(original,emptyDraft(),{[distance]:"2600",[stock]:"5"});
  const submitted=applyCells(original,first);
  const typing=editCells(original,first,{[distance]:"2500",[stock]:"",[memo]:"변경"});
  const ack=reconcile(submitted,typing,submitted);
  assert.deepEqual(ack.conflicts,[]);
  assert.deepEqual(ack.draft.before,{[distance]:"2600",[stock]:"5",[memo]:"1차 실측"});
  assert.deepEqual(applyCells(submitted,ack.draft),{...original,[memo]:"변경"});
});

test("저장 전에 실행을 취소한 항목은 팀의 새 값과 충돌하지 않는다",()=>{
  const typed=editCells(original,emptyDraft(),{[memo]:"잠시 입력"});
  const reverted=editCells(original,typed,{[memo]:original[memo]});
  const result=reconcile({...original,[memo]:"새 팀 기록"},reverted);
  assert.deepEqual(result.conflicts,[]);
  assert.equal(hasEdits(result.draft),false);
});

function memory(items:Record<string,string>){
  return {length:Object.keys(items).length,key:(index:number)=>Object.keys(items)[index]??null,
    getItem:(key:string)=>items[key]??null};
}

test("미저장 기록은 해당 프로젝트, 발행본, 사용자별로 조회하고 다른 탭의 저장을 지우지 않는다",()=>{
  const prefix=sheetPrefix("a/v1","kim");
  const raw=JSON.stringify(editCells(original,emptyDraft(),{[memo]:"미저장"}));
  const data={[prefix+"tab1"]:raw,[prefix+"tab2"]:raw,[sheetPrefix("a/v1","lee")+"tab"]:raw,
    [sheetPrefix("a/v10","kim")+"tab"]:raw,[sheetPrefix("b/v1","kim")+"tab"]:raw};
  const {copies,warning}=recoveries(memory(data),"a/v1","kim",original);
  assert.equal(warning,"");
  assert.deepEqual(copies.map(c=>c.key),[prefix+"tab1",prefix+"tab2"]);
  assert.equal(recoveries(memory(data),"a/v1","kim",{...original,[memo]:"미저장"}).copies.length,0);
  assert.equal(Object.keys(data).length,5);
});

test("이전 브라우저 기록은 명시적 가져오기 후보로만 표시하고 빈 값으로 팀 값을 지우지 않는다",()=>{
  const key=legacySheetKey("a/v1");
  const raw=JSON.stringify({[distance]:"2510",[memo]:"",[stock]:"0"});
  const data={[key]:raw,[legacySheetKey("b/v1")]:raw};
  const {copies}=recoveries(memory(data),"a/v1","kim",original);
  assert.equal(copies.length,1);
  assert.equal(copies[0].legacy,true);
  const result=reconcile(original,copies[0].draft);
  assert.deepEqual(result.conflicts,[distance]);
  assert.deepEqual(result.draft.edits,{[distance]:"2510",[stock]:"0"});
  const imported={...data,[key+":imported:kim"]:raw};
  assert.equal(recoveries(memory(imported),"a/v1","kim",original).copies.length,0);
  assert.equal(recoveries(memory({...imported,[key]:JSON.stringify({[stock]:"1"})}),"a/v1","kim",original).copies.length,1);
  const mismatched=recoveries(memory(data),"a/v1","kim",original,new Set([distance,memo]));
  assert.equal(mismatched.copies.length,0);
  assert.ok(mismatched.warning);
});

test("손상된 기록을 건너뛰고 같은 발행본의 정상 기록을 계속 보여 준다",()=>{
  const prefix=sheetPrefix("a/v1","kim");
  const good=JSON.stringify(editCells(original,emptyDraft(),{[distance]:"2300"}));
  const {copies,warning}=recoveries(memory({[prefix+"a"]:"{",[prefix+"b"]:good}),"a/v1","kim",original);
  assert.ok(warning);
  assert.equal(copies.length,1);
  assert.throws(()=>parseRecovery('{"__proto__":"1"}',true));
  assert.throws(()=>parseRecovery('{"before":{},"edits":{"P1-stock":"1"}}',false));
  assert.throws(()=>parseRecovery(JSON.stringify({[memo]:"가".repeat(501)}),true));
});
