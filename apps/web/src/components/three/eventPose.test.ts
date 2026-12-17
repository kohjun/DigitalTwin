import assert from "node:assert/strict";
import test from "node:test";
import { armBend, chatPose, conversationPose, eventIntervals, seatedPose, seatHeight } from "./eventPose.ts";
import { humanProfiles } from "./humanProfiles.ts";

const scales = Object.values(humanProfiles).map(p => p.height / 1.655);

test("재생 시각으로 인물별 동작을 찾고 경계에서 이전 동작을 종료한다", () => {
  const at = eventIntervals([
    {agent: 1, start_s: 20, end_s: 22, state: "to_seat"},
    {agent: 1, start_s: 17, end_s: 20, state: "talking", partner: 0},
    {agent: 0, start_s: 17, end_s: 20, state: "talking", partner: 1},
  ], 2);
  assert.equal(at(1, 20)?.state, "to_seat");
  assert.equal(at(1, 17)?.state, "talking");
  assert.equal(at(0, 18.3)?.partner, 1);
  assert.equal(at(1, 18.3)?.partner, 0);
  assert.equal(at(1, 16.9), undefined);
  assert.equal(at(1, 22), undefined);
  assert.equal(at(0, 20), undefined);
});

test("앉고 일어서며 의자 높이에 맞게 골반과 무릎이 움직인다", () => {
  const wood = seatHeight({model_preset: "chair_wood", height_m: .82});
  const bar = seatHeight({model_preset: "bar_stool", height_m: .95});
  for (const scale of scales) {
    const stand = seatedPose(0, 10, scale, wood, 0);
    const halfway = seatedPose(.33, 9.67, scale, wood, 0);
    const sit = seatedPose(4, 6, scale, wood, 0);
    assert.ok(stand.pelvis > halfway.pelvis && halfway.pelvis > sit.pelvis);
    assert.equal(seatedPose(10, 0, scale, wood, 0).pelvis, stand.pelvis);
    assert.ok(Math.abs(sit.pelvis - wood - .073 * scale) < .001);
    assert.ok(sit.thigh > 1.25 && sit.thigh < 1.6);
    assert.ok(sit.pelvis - Math.cos(sit.thigh) * .36 * scale > wood);
    const high = seatedPose(4, 6, scale, bar, 0);
    assert.ok(high.pelvis > sit.pelvis);
    assert.ok(high.pelvis - Math.cos(high.thigh) * .36 * scale > bar);
  }
});

test("인물 8종이 대화 상대의 눈높이를 따라가고 손동작은 각자 몸 옆에서 한다", () => {
  for (const a of scales) for (const b of scales) {
    for (const time of [.5, 1, 1.4, 2.2, 3.6]) {
      const pose = conversationPose(time, 5 - time, true, 1.2, a, b, 0);
      const neutral = conversationPose(time, 5 - time, true, 1.2, a, a, 0);
      assert.equal(Math.sign(pose.headPitch - neutral.headPitch), Math.sign(a - b));
      assert.ok(pose.left[0] > 0 && pose.right[0] < 0);
      for (const joint of [armBend(-1, pose.right), armBend(1, pose.left)]) {
        assert.ok(Object.values(joint).every(Number.isFinite));
        assert.ok(joint.upperScale > .4 && joint.lowerScale > .3);
      }
    }
  }
});

test("대화할 때 상대와 손동작을 번갈아 하고 같은 시각에는 같은 자세를 재현한다", () => {
  const pose = (t: number, first: boolean) => conversationPose(t, 10 - t, first, 1.1, 1, 1, 0);
  const initial = pose(1, true);
  assert.ok(initial.right[2] > pose(1, false).right[2]);
  assert.ok(pose(3, true).right[2] < pose(3, false).right[2]);
  assert.deepEqual(initial, pose(1, true));
});

test("여럿이 원형으로 서서 대화하면 한 번에 한 명이 말하고 나머지는 각자 시선을 돌린다", () => {
  for (const count of [3, 4, 5]) {
    const members = Array.from({ length: count }, (_, i) => i);
    const people = members.map(i => ({
      x: Math.cos(i * 2 * Math.PI / count), y: Math.sin(i * 2 * Math.PI / count), visible: true,
    }));
    const chat = {members, start_s: 17, end_s: 45, seated: false};
    const pose = (i: number, t: number) => chatPose(chat, t, i, people, j => 1.44 * scales[j], .7)!;
    const initial = pose(0, 19.1);
    const speakers: number[] = [];
    let differentNods = false;
    for (let t = 18; t < 44; t += .13) {
      const all = members.map(i => pose(i, t));
      const speaker = all[0].speaker;
      if (speakers.at(-1) !== speaker) speakers.push(speaker);
      assert.ok(all.every(p => p.speaker === speaker));
      const listeners = all.filter((_, i) => i !== speaker);
      if (Math.abs(listeners[0].gesture.headPitch - listeners[1].gesture.headPitch) > .01) differentNods = true;
      for (const [i, p] of all.entries()) {
        assert.ok(Math.abs(Math.sin(p.yaw) + people[i].x) < 1e-6);
        assert.ok(Math.abs(Math.cos(p.yaw) - people[i].y) < 1e-6);
        assert.ok(Math.abs(p.twist) <= .47 && Math.abs(p.gesture.headYaw) <= .8);
        if (i !== speaker) assert.equal(p.gesture.right[2], .06);
      }
    }
    assert.ok(differentNods);
    assert.equal(new Set(speakers.slice(0, count)).size, count);
    assert.notEqual(speakers[1], speakers[count + 1]);
    assert.deepEqual(pose(0, 19.1), initial);
    assert.equal(pose(0, 16.9), undefined);
    assert.equal(pose(0, 45), undefined);
  }
});

test("의자 방향과 앉은 자세를 유지하면서 몸통과 고개만 돌려 옆 사람에게 말한다", () => {
  const people = [{ x: 0, y: 0, visible: true }, { x: 1, y: 0, visible: true }];
  const chat = { members: [0, 1], start_s: 10, end_s: 23, seated: true };
  const at = (time: number, elapsed: number) => {
    const seated = seatedPose(elapsed, 50 - elapsed, 1, .45, 0);
    const before = structuredClone(seated);
    const result = chatPose(chat, time, 0, people, () => 1.15, 0, seated)!;
    assert.equal(result.yaw, 0);
    assert.deepEqual(seated, before);
    return result;
  };
  assert.equal(at(10, 2).twist, 0);
  assert.equal(at(11, 0).twist, 0);
  assert.equal(at(11, 50).twist, 0);
  const turned = at(11, 3);
  assert.ok(turned.twist > .4 && turned.twist <= .55);
  assert.ok(turned.gesture.headYaw > .75 && turned.gesture.headYaw < 1.05);
  assert.ok(turned.gesture.left[1] > -.36 || turned.gesture.right[1] > -.36);
  for (const joint of [armBend(-1, turned.gesture.right), armBend(1, turned.gesture.left)]) {
    assert.ok(Object.values(joint).every(Number.isFinite));
  }
  assert.deepEqual(at(11, 3), turned);
  assert.equal(chatPose(chat, 12, 2, people, () => 0, 0), undefined);
});
