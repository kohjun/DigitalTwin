// 수치와 행사 키워드만 추출한다. 해석되지 않은 항목은 사용자가 지정한 값을 유지한다.
export function designBrief(text: string) {
  const source = text.replace(/(\d),(?=\d{3})/g, "$1");
  const participants = source.match(/(\d+)\s*명/);
  const seats = source.match(/(\d+)\s*석/);
  const budget = source.match(/(\d+(?:\.\d+)?)\s*(만)?\s*원/);
  const kind = /결혼|웨딩|예식/.test(source) ? "wedding" : /전시|박람/.test(source) ? "exhibition"
    : /체육|운동회/.test(source) ? "sports" : /축제|페스티벌/.test(source) ? "festival"
      : /파티|네트워킹|교류/.test(source) ? "party" : undefined;
  return {
    kind, participants: participants ? Number(participants[1]) : undefined,
    seat_target: seats ? Number(seats[1]) : undefined,
    budget: budget ? Math.round(Number(budget[1]) * (budget[2] ? 10000 : 1)) : undefined,
  } as const;
}
