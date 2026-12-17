/** A submission can commit even if the phone never receives the response. */
export type BookingForm = {
  name: string; version: string; type: string; date: string; start: string; end: string;
  participants: string; staff: string;
};

export type BookingCopyAttempt = { id: string; payload: string; form: BookingForm };
const memory = new Map<string, BookingCopyAttempt>();

export function bookingCopyKey(workspace: string, review: string) {
  return `groundplan:pending-booking:v1:${workspace}:${review}`;
}

export function readBookingCopy(key: string): BookingCopyAttempt | null {
  try {
    const saved = sessionStorage.getItem(key);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (typeof parsed?.id === "string" && typeof parsed.payload === "string" && parsed.form &&
          ["name", "version", "type", "date", "start", "end", "participants", "staff"].every(k => typeof parsed.form[k] === "string")) {
        return parsed;
      }
    }
  } catch { /* An embedded browser may disable session storage. */ }
  return memory.get(key) ?? null;
}

export function storeBookingCopy(key: string, attempt: BookingCopyAttempt | null) {
  if (attempt) memory.set(key, attempt);
  else memory.delete(key);
  try {
    if (attempt) sessionStorage.setItem(key, JSON.stringify(attempt));
    else sessionStorage.removeItem(key);
  } catch { /* The current tab can still retry from memory. */ }
}
