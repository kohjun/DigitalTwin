export type Conversation = { start_s: number; end_s: number; members: number[] };

// 재생 위치를 임의로 이동해도 해당 구간의 일행만 조사한다.
export class GroupTalkIndex {
  private readonly buckets = new Map<number, Conversation[]>();

  constructor(events: Conversation[] = []) {
    for (const event of events) {
      for (let i = Math.floor(event.start_s / 10); i * 10 < event.end_s; i++) {
        const bucket = this.buckets.get(i) ?? [];
        bucket.push(event);
        this.buckets.set(i, bucket);
      }
    }
  }

  at(t: number, xy: Float32Array, states: Uint8Array, lingering: number) {
    const result = new Map<number, { heading: number; progress: number }>();
    for (const event of this.buckets.get(Math.floor(t / 10)) ?? []) {
      if (t < event.start_s || t >= event.end_s) continue;
      const present = event.members.filter(i => states[i] === lingering &&
        Number.isFinite(xy[i * 2]) && Number.isFinite(xy[i * 2 + 1]));
      if (present.length < 2) continue;
      const progress = (t - event.start_s) / (event.end_s - event.start_s);
      let x = 0, y = 0;
      for (const i of present) {
        x += xy[i * 2];
        y += xy[i * 2 + 1];
      }
      for (const i of present) {
        const heading = Math.atan2(x / present.length - xy[i * 2], xy[i * 2 + 1] - y / present.length);
        result.set(i, { heading, progress });
      }
    }
    return result;
  }
}
