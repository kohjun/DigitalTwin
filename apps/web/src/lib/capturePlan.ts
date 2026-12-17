export type ClipRange = { start: number; end: number };
type Source = Pick<File, "name" | "size" | "lastModified">;
export type PlannedClip = ClipRange & { source: Source };

export function clipIssue(plan: PlannedClip[], clip: PlannedClip, duration: number) {
  const { source, start, end } = clip;
  if (plan.length >= 8) return "한 번에 8개까지 담을 수 있어요. 기존 구간을 먼저 빼 주세요.";
  if (!source.name.trim() || /[\\/:\0]/.test(source.name) || [".", ".."].includes(source.name)) {
    return "영상 파일 이름을 바꾸고 다시 선택해 주세요.";
  }
  if (![start, end, duration].every(Number.isFinite) || start < 0 || end > duration || start >= end) {
    return "영상 길이 안에서 시작보다 늦은 종료 시각을 입력하세요.";
  }
  if (end - start < 0.8 - 1e-8 || end - start > 30 + 1e-8) return "한 구간은 0.8초부터 30초까지 담을 수 있어요.";
  for (const saved of plan) {
    if (saved.source.name.toLowerCase() !== source.name.toLowerCase()) continue;
    if (saved.source.name !== source.name || saved.source.size !== source.size || saved.source.lastModified !== source.lastModified) {
      return "같은 이름의 다른 영상이 있어요. 파일 이름을 바꿔 다시 선택하세요.";
    }
    if (start < saved.end && end > saved.start) return "이미 담은 시간과 겹쳐요. 앞 구간이 끝나는 시각부터 이어서 담아 보세요.";
  }
  return "";
}

export function capturePlan(plan: PlannedClip[]) {
  return { version: 1, clips: plan.map(({ source, start, end }) => ({ file: source.name, start, end })) };
}
