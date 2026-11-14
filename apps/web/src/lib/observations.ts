import type { Observation } from "@/lib/api";

/** 측정값을 사람이 적기 쉬운 줄 단위 글로 바꾸고 되돌립니다. 한 줄에 한 건입니다. */
export type FacilityForm = { queue: string; service: string; wait: string; visitors: string; exposed: string; stopped: string };
/** sessions: 세션 시설별 "시각, 인원", stays: 유형별(키 "all"은 유형 미지정) 체류 분 표본, groups: 일행 크기 표본 */
export type ActualsForm = {
  checkins: string;
  facilities: Record<string, FacilityForm>;
  zones: Record<string, string>;
  sessions: Record<string, string>;
  stays: Record<string, string>;
  groups: string;
};

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
type Method = Observation["method"];

export function emptyFacility(): FacilityForm {
  return { queue: "", service: "", wait: "", visitors: "", exposed: "", stopped: "" };
}

export function toForm(observations: Observation[], facilityIds: string[], zoneIds: string[] = [], sessionIds: string[] = [], profileIds: string[] = []): ActualsForm {
  const facilities: Record<string, FacilityForm> = {};
  for (const id of facilityIds) facilities[id] = emptyFacility();
  const zoneLines: Record<string, string[]> = Object.fromEntries(zoneIds.map((id) => [id, []]));
  const checkins: string[] = [];
  const lists: Record<string, { queue: string[]; service: number[]; wait: number[]; visitors: number; exposed: number; stopped: number }> = {};
  const of = (id: string) => (lists[id] ??= { queue: [], service: [], wait: [], visitors: 0, exposed: 0, stopped: 0 });
  const sessionLines: Record<string, string[]> = Object.fromEntries(sessionIds.map((id) => [id, []]));
  const stayLists: Record<string, number[]> = Object.fromEntries([...profileIds, "all"].map((id) => [id, []]));
  const groups: number[] = [];
  for (const o of observations) {
    if (o.kind === "checkin_count") checkins.push(`${o.t_start}-${o.t_end}, ${o.value}`);
    else if (o.kind === "session_count" && o.target_ref) (sessionLines[o.target_ref] ??= []).push(`${o.t_start}, ${o.value}`);
    else if (o.kind === "stay_time") (stayLists[o.target_ref ?? "all"] ??= []).push(o.value);
    else if (o.kind === "group_size") groups.push(o.value);
    else if (o.kind === "zone_count" && o.target_ref) (zoneLines[o.target_ref] ??= []).push(`${o.t_start}, ${o.value}`);
    else if (o.target_ref) {
      const row = of(o.target_ref);
      if (o.kind === "queue_count") row.queue.push(`${o.t_start}, ${o.value}`);
      if (o.kind === "service_time") row.service.push(o.value);
      if (o.kind === "wait_time") row.wait.push(o.value);
      if (o.kind === "visitor_count") row.visitors += o.value;
      if (o.kind === "booth_exposed") row.exposed += o.value;
      if (o.kind === "booth_stopped") row.stopped += o.value;
    }
  }
  for (const [id, row] of Object.entries(lists)) {
    facilities[id] = {
      queue: row.queue.join("\n"),
      service: row.service.join(", "),
      wait: row.wait.join(", "),
      visitors: observations.some((o) => o.kind === "visitor_count" && o.target_ref === id) ? String(row.visitors) : "",
      exposed: observations.some((o) => o.kind === "booth_exposed" && o.target_ref === id) ? String(row.exposed) : "",
      stopped: observations.some((o) => o.kind === "booth_stopped" && o.target_ref === id) ? String(row.stopped) : "",
    };
  }
  return {
    checkins: checkins.join("\n"),
    facilities,
    zones: Object.fromEntries(Object.entries(zoneLines).map(([id, rows]) => [id, rows.join("\n")])),
    sessions: Object.fromEntries(Object.entries(sessionLines).map(([id, rows]) => [id, rows.join("\n")])),
    stays: Object.fromEntries(Object.entries(stayLists).map(([id, values]) => [id, values.join(", ")])),
    groups: groups.join(", "),
  };
}

export type LineIssue = { line: number; message: string };
/** 칸별 오류. 키는 "checkins", "queue:<id>", "service:<id>", "wait:<id>", "visitors:<id>", "zone:<id>"입니다. */
export type FormIssues = Record<string, LineIssue[]>;

/** 빈 줄도 줄 번호에 세어 화면의 줄 번호와 맞춥니다. */
function numbered(text: string): { line: number; text: string }[] {
  return text
    .split(/\r?\n/)
    .map((raw, i) => ({ line: i + 1, text: raw.trim() }))
    .filter((row) => row.text);
}

function count(raw: string): number | null {
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 ? value : null;
}

/**
 * 폼을 측정값으로 바꿉니다. 첫 오류에서 멈추지 않고 칸별로 모든 오류 줄을 모읍니다.
 * 기존 측정의 방법을 유지하므로, 합성 데이터를 손대지 않고 다시 저장하면 합성 표시가 남습니다.
 */
export function parseForm(form: ActualsForm, methods: Partial<Record<Observation["kind"], Method>>): { observations: Observation[]; issues: FormIssues; errorCount: number } {
  const out: Observation[] = [];
  const issues: FormIssues = {};
  const fail = (key: string, line: number, message: string) => (issues[key] ??= []).push({ line, message });

  for (const row of numbered(form.checkins)) {
    const match = row.text.match(/^(\d{2}:\d{2})\s*[-~]\s*(\d{2}:\d{2})\s*[, ]\s*(\S+)$/);
    if (!match || !CLOCK.test(match[1]) || !CLOCK.test(match[2])) {
      fail("checkins", row.line, '"13:30-13:40, 25"처럼 시작-끝 시각과 인원을 적으세요');
      continue;
    }
    const value = count(match[3]);
    if (value === null) fail("checkins", row.line, "인원은 0 이상의 정수만 적으세요");
    else out.push({ kind: "checkin_count", t_start: match[1], t_end: match[2], value, method: methods.checkin_count ?? "checkin_log" });
  }

  const timed = (key: string, text: string, push: (clock: string, value: number) => void) => {
    for (const row of numbered(text)) {
      const match = row.text.match(/^(\d{2}:\d{2})\s*[, ]\s*(\S+)$/);
      if (!match || !CLOCK.test(match[1])) {
        fail(key, row.line, '"14:05, 3"처럼 시각과 인원을 적으세요');
        continue;
      }
      const value = count(match[2]);
      if (value === null) fail(key, row.line, "인원은 0 이상의 정수만 적으세요");
      else push(match[1], value);
    }
  };
  const samples = (key: string, text: string, push: (value: number) => void) => {
    numbered(text).forEach((row) => {
      for (const raw of row.text.split(/[\s,]+/).filter(Boolean)) {
        const value = Number(raw);
        if (!Number.isFinite(value) || value < 0) fail(key, row.line, `"${raw}"는 0 이상의 숫자(초)가 아닙니다`);
        else push(value);
      }
    });
  };

  for (const [id, row] of Object.entries(form.facilities)) {
    timed(`queue:${id}`, row.queue, (clock, value) => out.push({ kind: "queue_count", target_ref: id, t_start: clock, value, method: methods.queue_count ?? "manual_count" }));
    samples(`service:${id}`, row.service, (value) => out.push({ kind: "service_time", target_ref: id, value, method: methods.service_time ?? "stopwatch" }));
    samples(`wait:${id}`, row.wait, (value) => out.push({ kind: "wait_time", target_ref: id, value, method: methods.wait_time ?? "stopwatch" }));
    if (row.visitors.trim()) {
      const value = count(row.visitors.trim());
      if (value === null) fail(`visitors:${id}`, 1, "이용 인원은 0 이상의 정수만 적으세요");
      else out.push({ kind: "visitor_count", target_ref: id, value, method: methods.visitor_count ?? "manual_count" });
    }
    for (const [field, kind] of [
      ["exposed", "booth_exposed"],
      ["stopped", "booth_stopped"],
    ] as const) {
      const text = (row[field] ?? "").trim();
      if (!text) continue;
      const value = count(text);
      if (value === null) fail(`${field}:${id}`, 1, "인원은 0 이상의 정수만 적으세요");
      else out.push({ kind, target_ref: id, value, method: methods[kind] ?? "manual_count" });
    }
  }
  for (const [id, text] of Object.entries(form.sessions ?? {})) {
    timed(`session:${id}`, text, (clock, value) => out.push({ kind: "session_count", target_ref: id, t_start: clock, value, method: methods.session_count ?? "manual_count" }));
  }
  for (const [id, text] of Object.entries(form.stays ?? {})) {
    samples(`stay:${id}`, text, (value) => out.push({ kind: "stay_time", target_ref: id === "all" ? null : id, value, method: methods.stay_time ?? "manual_count" }));
  }
  samples("groups", form.groups ?? "", (value) => {
    if (Number.isInteger(value) && value >= 1) out.push({ kind: "group_size", value, method: methods.group_size ?? "manual_count" });
    else fail("groups", 1, `일행 크기 "${value}"는 1 이상의 정수여야 합니다`);
  });
  for (const [id, text] of Object.entries(form.zones)) {
    timed(`zone:${id}`, text, (clock, value) => out.push({ kind: "zone_count", target_ref: id, t_start: clock, value, method: methods.zone_count ?? "manual_count" }));
  }
  const errorCount = Object.values(issues).reduce((sum, list) => sum + list.length, 0);
  return { observations: out, issues, errorCount };
}

export function methodsOf(observations: Observation[]): Partial<Record<Observation["kind"], Method>> {
  const methods: Partial<Record<Observation["kind"], Method>> = {};
  for (const o of observations) methods[o.kind] ??= o.method;
  return methods;
}
