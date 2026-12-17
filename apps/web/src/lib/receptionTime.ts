/** A venue has a fixed UTC offset. datetime-local controls show that clock on every device. */
export function venueDateTime(instant: string, offsetMinutes: number) {
  return new Date(Date.parse(instant) + offsetMinutes * 60_000).toISOString().slice(0, 19);
}

export function instantFromVenue(value: string, offsetMinutes: number): string | null {
  if (!value) return null;
  return new Date(Date.parse(value + "Z") - offsetMinutes * 60_000).toISOString();
}

export function editedInstant(value: string, original: string | null, offsetMinutes: number) {
  const instant = instantFromVenue(value, offsetMinutes);
  // Native controls may omit ":00" and never expose the original fractional seconds.
  if (instant && original && Math.floor(Date.parse(instant) / 1000) === Math.floor(Date.parse(original) / 1000)) return original;
  return instant;
}

export function canStampNow(arrived: string, started: string | null, now: string, offset: number) {
  return venueDateTime(arrived, offset).slice(0, 10) === venueDateTime(now, offset).slice(0, 10)
    && Date.parse(started ?? arrived) <= Date.parse(now);
}

export function secondsText(seconds: number, decimalPlaces: 0 | 1 = 0): string {
  const scale = 10 ** decimalPlaces;
  const ticks = Math.round(Math.abs(seconds) * scale);
  const mins = Math.floor(ticks / (60 * scale));
  const rest = (ticks % (60 * scale)) / scale;
  return mins ? mins + "분" + (rest ? " " + rest + "초" : "") : rest + "초";
}

export function elapsed(start: string | null | undefined, end: string | null | undefined) {
  return start && end ? secondsText((Date.parse(end) - Date.parse(start)) / 1000) : "—";
}

export function clockFromSeconds(seconds: number) {
  const total = (Math.round(seconds) % 86400 + 86400) % 86400;
  return [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60]
    .map((part) => String(part).padStart(2, "0")).join(":");
}

export function absoluteErrorChange(original: number | null, adjusted: number | null) {
  if (original == null || adjusted == null) return null;
  const delta = Math.round((Math.abs(adjusted) - Math.abs(original)) * 10) / 10;
  if (Math.abs(delta) < 1) return "유사";
  return secondsText(delta, 1) + (delta > 0 ? " 증가" : " 감소");
}
