export const receptionFields = {
  guests: ["입장 인원 (명)", 1, 2000, 60],
  minutes: ["입장 구간 (분)", 1, 720, 10],
  desks: ["창구 수 (개)", 1, 32, 1],
  service: ["1인 평균 접수 (초)", 1, 1800, 30],
  target: ["목표 평균 대기 (초)", 0, 7200, 120],
  patience: ["포기까지 (초)", 0, 7200, 0],
} as const;

export type ReceptionPlan = Record<keyof typeof receptionFields, number>;
export type ReceptionChange = "minutes" | "desks";
export const trials = 20;

function validate(key: keyof ReceptionPlan, value: number) {
  const [label, min, max] = receptionFields[key];
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${label}에 ${min}~${max} 사이의 정수를 입력하세요.`);
  }
}

// Service times are sampled once per guest, even for guests who later leave.
function sample(seed: number, count: number) {
  let state = seed;
  function draw() {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return (state + 0.5) / 4294967296;
  }
  return Array.from({ length: count }, () => ({ arrival: draw(), duration: -Math.log(draw()) }))
    .sort((a,b) => a.arrival - b.arrival);
}

// One common FIFO queue. The earliest desk availability never decreases.
// With a shared patience threshold, queue exit times are also non-decreasing.
function run(plan: ReceptionPlan, guests: ReturnType<typeof sample>) {
  const available = Array<number>(plan.desks).fill(0);
  const exits: number[] = [];
  let head = 0, sum = 0, abandoned = 0, peak = 0;
  for (const guest of guests) {
    const arrival = guest.arrival * plan.minutes * 60;
    const earliest = Math.min(...available);
    const start = Math.max(earliest, arrival);
    const leave = plan.patience > 0 && start - arrival > plan.patience;
    if (leave) {
      abandoned++;
    } else {
      sum += start - arrival;
      available[available.indexOf(earliest)] = start + plan.service * guest.duration;
    }
    if (start > arrival) {
      while (head < exits.length && exits[head] <= arrival) head++;
      exits.push(leave ? arrival + plan.patience : start);
      peak = Math.max(peak, exits.length - head);
    }
  }
  return { mean: sum / (guests.length - abandoned), peak, abandoned };
}

function percentile(values: number[], fraction: number) {
  const sorted = [...values].sort((a,b) => a-b);
  const index = (sorted.length - 1) * fraction;
  const lo = Math.floor(index);
  return sorted[lo] + (sorted[Math.ceil(index)] - sorted[lo]) * (index - lo);
}

function summary(results: ReturnType<typeof run>[], target: number) {
  const means = results.map(r => r.mean);
  return {
    wait: percentile(means, .5),
    low: percentile(means, .1),
    high: percentile(means, .9),
    peak: Math.max(...results.map(r => r.peak)),
    abandoned: results.reduce((sum,r) => sum + r.abandoned, 0) / trials,
    met: means.filter(m => m <= target).length,
  };
}

export function compareReception(plan: ReceptionPlan, key: ReceptionChange, next: number) {
  for (const field of Object.keys(receptionFields) as (keyof ReceptionPlan)[]) validate(field, plan[field]);
  if (key !== "minutes" && key !== "desks") throw new RangeError("변경할 조건을 선택하세요.");
  validate(key, next);
  if (plan[key] === next) throw new RangeError("변경안에 현재와 다른 값을 입력하세요.");
  const other = { ...plan, [key]: next };
  const pairs = Array.from({ length: trials }, (_, i) => {
    const guests = sample(Math.imul(i + 1, 2654435761), plan.guests);
    return [run(plan, guests), run(other, guests)];
  });
  return {
    current: summary(pairs.map(p => p[0]), plan.target),
    changed: summary(pairs.map(p => p[1]), plan.target),
    staffDelta: other.desks - plan.desks,
    conditions: `${plan.guests}명 · ${key === "desks" ? `창구 ${plan.desks}개 → ${next}개` : `입장 ${plan.minutes}분 → ${next}분`}`,
  };
}
