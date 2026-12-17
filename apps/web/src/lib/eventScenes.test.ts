import test from "node:test";
import assert from "node:assert/strict";
import { eventScenes, indexEventActivities } from "./eventScenes.ts";

const schedule = {start_s: 60, break_s: 81, resume_s: 99, end_s: 120};

test("실제 기록에서만 착석과 대화 장면을 찾고 대화가 끝나는 지점에 복귀를 표시한다", () => {
  const intervals = [
    {state:"seated", agent:0, start_s:20, end_s:81},
    {state:"circulating", agent:0, start_s:81, end_s:84},
    {state:"talking", agent:1, partner:0, start_s:84, end_s:93},
    {state:"talking", agent:0, partner:1, start_s:84, end_s:93},
  ];
  const steps = eventScenes({...schedule, intervals});
  assert.deepEqual(steps.map(s=>s.label), ["입장","착석","이동","대화","복귀","퇴장"]);
  assert.equal(steps[3].focus?.partner, 1);
  assert.ok(steps[3].second > 84 && steps[3].second < 93);
  assert.equal(steps[4].second, 93);
  assert.equal(steps[5].second, 120);
  const activities = indexEventActivities({...schedule, intervals});
  assert.deepEqual(activities.chatAt(1, 87)?.members, [0, 1]);
  assert.equal(activities.chatAt(0, 93), undefined);
});

test("입석 한 명인 행사에는 착석이나 대화 장면이 없다", () => {
  const steps = eventScenes({...schedule, intervals:[{state:"standing",agent:0,start_s:42,end_s:120}]});
  assert.deepEqual(steps.map(s=>s.label), ["입장","본행사","퇴장"]);
});

test("착석과 대화는 독립적이고 다른 모임과 혼자 걷기를 시간 이동 후에도 정확히 찾는다", () => {
  const intervals = [
    {state:"seated", agent:0, start_s:40, end_s:120},
    {state:"seated", agent:1, start_s:50, end_s:120},
    {state:"circulating", agent:2, start_s:81, end_s:83},
    {state:"circulating", agent:5, start_s:86, end_s:92, solo:true},
    {state:"to_seat", agent:2, start_s:94, end_s:98},
    {state:"walking", agent:5, start_s:96, end_s:100},
  ];
  const chats = [
    {members:[0,1], start_s:81, end_s:89, seated:true},
    {members:[2,3,4], start_s:88, end_s:94, seated:false},
    {members:[0,6,7], start_s:92, end_s:98, seated:true},
  ];
  const activities = indexEventActivities({...schedule, intervals, chats});
  assert.equal(activities.chatAt(0,92), chats[2]);
  assert.equal(activities.chatAt(0,89), undefined);
  assert.equal(activities.chatAt(0,81), chats[0]);
  assert.equal(activities.chatAt(3,88), chats[1]);
  assert.equal(activities.soloAt(5,88), true);
  assert.equal(activities.soloAt(5,92), false);
  assert.ok(!activities.soloAt(2,82));
  const steps = eventScenes({...schedule, intervals, chats});
  assert.deepEqual(steps.map(s=>s.label), ["입장","착석","착석 대화","혼자 걷기","그룹 대화","복귀","퇴장"]);
  assert.deepEqual(steps[2].members, [0,1]);
  assert.equal(steps[3].focus?.agent, 5);
  assert.deepEqual(steps[4].members, [2,3,4]);
  assert.equal(steps[5].second, 96);
});

test("착석 대화만 있으면 단독 보행이나 서서 모이는 장면을 만들지 않는다", () => {
  const steps = eventScenes({...schedule,
    intervals:[{state:"seated", agent:0, start_s:20, end_s:120}],
    chats:[{members:[0,1,2], start_s:82, end_s:96, seated:true}]});
  assert.deepEqual(steps.map(s=>s.label), ["입장","착석","착석 대화","퇴장"]);
});
