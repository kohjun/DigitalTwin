import type { EventChat, EventInterval, EventPlayback } from "./playback";

export interface EventScene {
  label: string;
  second: number;
  focus?: EventInterval;
  members?: number[];
}

/** Old recordings stored a mirrored interval per person. Read each pair only once. */
function recordedChats(event: EventPlayback) {
  return event.chats ?? event.intervals.flatMap(r =>
    r.state === "talking" && r.partner != null && r.agent < r.partner
      ? [{ members: [r.agent, r.partner], start_s: r.start_s, end_s: r.end_s, seated: false }]
      : []);
}

/** Look up the activity at the playback clock, including after a backwards seek. */
export function indexEventActivities(event?: EventPlayback) {
  const byMember = new Map<number, EventChat[]>();
  const walks = new Map<number, EventInterval[]>();
  if (event) {
    for (const chat of recordedChats(event)) {
      for (const id of chat.members) {
        const entries = byMember.get(id) ?? [];
        entries.push(chat);
        byMember.set(id, entries);
      }
    }
    for (const walk of event.intervals) {
      if (walk.state !== "circulating" || !walk.solo) continue;
      const entries = walks.get(walk.agent) ?? [];
      entries.push(walk);
      walks.set(walk.agent, entries);
    }
  }
  return {
    chatAt: (id: number, t: number) => byMember.get(id)?.find(c => c.start_s <= t && t < c.end_s),
    soloAt: (id: number, t: number) => walks.get(id)?.some(w => w.start_s <= t && t < w.end_s),
  };
}

/** Only offer a close-up for an action present in the recorded run. */
export function eventScenes(event: EventPlayback): EventScene[] {
  const scenes: EventScene[] = [{ label: "입장", second: 0 }];
  if (event.start_s == null || event.end_s == null) return scenes;
  const first = (name: string, after: number) => event.intervals
    .filter(row => row.state === name && row.end_s > after && row.start_s < row.end_s)
    .sort((a, b) => a.start_s - b.start_s || a.agent - b.agent)[0];
  const seated = event.intervals.find(row => row.state === "seated"
    && row.start_s <= event.start_s && row.end_s > event.start_s);
  scenes.push({ label: seated ? "착석" : "본행사", second: event.start_s, focus: seated });
  const walk = first("circulating", event.start_s);
  if (!event.chats) {
    if (walk) scenes.push({ label: "이동", second: Math.min(walk.start_s + 1, (walk.start_s + walk.end_s) / 2) });
    const chat = first("talking", event.break_s);
    if (chat) scenes.push({ label: "대화", second: chat.start_s + Math.min(.75, (chat.end_s - chat.start_s) / 2), focus: chat });
    if (walk) scenes.push({ label: "복귀", second: chat?.end_s ?? event.resume_s });
  } else {
    const chats = event.chats.filter(c => c.end_s > c.start_s && c.members.length > 1);
    const solo = event.intervals
      .filter(row => row.solo && row.state === "circulating" && row.end_s > row.start_s)
      .sort((a, b) => (b.end_s - b.start_s) - (a.end_s - a.start_s))[0];
    if (solo) {
      scenes.push({ label: "혼자 걷기", second: solo.start_s + Math.min(1.2, (solo.end_s - solo.start_s) / 2), focus: solo });
    } else if (walk) {
      scenes.push({ label: "이동", second: Math.min(walk.start_s + 1, (walk.start_s + walk.end_s) / 2) });
    }
    const table = chats.find(c => c.seated);
    const group = chats.find(c => !c.seated && c.members.length >= 3) ?? chats.find(c => !c.seated);
    for (const chat of [table, group]) {
      if (!chat) continue;
      const label = chat.seated ? "착석 대화" : chat.members.length > 2 ? "그룹 대화" : "대화";
      scenes.push({ label, second: chat.start_s + Math.min(2, (chat.end_s - chat.start_s) / 2), members: chat.members });
    }
    // People return independently, including standing guests walking back to their places.
    const departures = new Map(event.intervals.filter(r => r.state === "circulating").map(r => [r.agent, r.start_s]));
    const returning = event.intervals.filter(r => (r.state === "to_seat" || r.state === "walking")
      && r.start_s > (departures.get(r.agent) ?? Infinity) && r.start_s < event.end_s && r.end_s > r.start_s)
      .sort((a, b) => b.start_s - a.start_s)[0];
    if (returning) scenes.push({ label: "복귀", second: returning.start_s });
  }
  scenes.push({ label: "퇴장", second: event.end_s });
  return scenes.sort((a, b) => a.second - b.second);
}
