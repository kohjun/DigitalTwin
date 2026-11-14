/** 숫자·시간 표기. 단위는 띄우지 않고 붙입니다("2.4m", "320명"). */

export function fmtNum(value: number, digits = 0): string {
  return value.toLocaleString("ko-KR", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** 큰 값은 정수, 작은 값은 소수 한 자리. 결과 표의 기본 표기입니다. */
export function fmtAuto(value: number): string {
  return Math.abs(value) >= 10 ? fmtNum(Math.round(value)) : fmtNum(value, Math.abs(value) < 1 && value !== 0 ? 2 : 1);
}

export function fmtDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total}초`;
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (m >= 60) return `${Math.floor(m / 60)}시간 ${m % 60}분`;
  return s === 0 ? `${m}분` : `${m}분 ${String(s).padStart(2, "0")}초`;
}

/** 범위 안에서 쓰는 짧은 표기 "4:12". */
export function fmtDurationShort(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const m = Math.floor(total / 60);
  return `${m}:${String(total % 60).padStart(2, "0")}`;
}

export function fmtRange(low: number, high: number, format: (v: number) => string = fmtAuto): string {
  return `${format(low)}–${format(high)}`;
}

export function fmtPercent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

export function fmtClock(minutesOfDay: number): string {
  const m = ((Math.round(minutesOfDay) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** "13:30" 기준으로 seconds가 지난 시각. */
export function clockAfter(origin: string, seconds: number): string {
  const [h, m] = origin.split(":").map(Number);
  return fmtClock(h * 60 + m + seconds / 60);
}

export function fmtDateTime(value: string): string {
  return new Date(value).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function fmtTime(value: Date): string {
  return value.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });
}

/** 실행 회차 표시. 결과가 안정돼 조기 종료한 묶음은 실제 회차와 계획을 함께 보여 줍니다. */
export function runsText(batch: { run_count: number; completed_runs?: number; stopped_early?: boolean }): string {
  return batch.stopped_early ? `${batch.completed_runs ?? batch.run_count}회(결과가 안정돼 조기 종료, 계획 ${batch.run_count}회)` : `${batch.run_count}회`;
}

/** 조기 종료로 건너뛴 회차까지 끝난 것으로 셉니다(진행률이 100%에 닿도록). */
export const FINISHED_RUN_STATUSES = new Set(["succeeded", "degraded", "failed", "skipped"]);
