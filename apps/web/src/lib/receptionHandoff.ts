type Schedule = {
  arrivals: { start: string; count: number }[];
  reception: { station: string }[];
  staff_shifts: { station: string; start: string; end: string }[];
};

function minutes(clock: string) {
  const [hour, minute] = clock.split(":").map(Number);
  return hour * 60 + minute;
}

export function receptionStartNotice(sheet: Schedule): string | null {
  const first = sheet.arrivals.filter(bin => bin.count > 0).map(bin => bin.start).sort()[0];
  if (!first) return null;
  const desks = new Set(sheet.reception.map(desk => desk.station));
  const shifts = sheet.staff_shifts.filter(shift => desks.has(shift.station));
  const arrival = minutes(first);
  // Compare clock times only for an unambiguous same-day schedule.
  if (shifts.some(s => minutes(s.end) <= minutes(s.start))) return null;
  const next = shifts.filter(s => minutes(s.end) > arrival).map(s => s.start).sort()[0];
  if (!next || minutes(next) <= arrival) return null;
  return `첫 도착 예정(${first})보다 접수 근무(${next})가 ${minutes(next) - arrival}분 늦게 시작합니다.`;
}
