/** Floor coordinates in metres. Positive rotations are counterclockwise. */
export type SeatBox = {
  id: string;
  x: number;
  y: number;
  width: number;
  depth: number;
  angle: number;
};

export type ArraySpec = {
  rows: number;
  columns: number;
  gapX: number;
  gapY: number;
  aisle: number;
  direction: 1 | -1;
};

function checkBox(box: SeatBox) {
  if (!box.id || ![box.x, box.y, box.width, box.depth, box.angle].every(Number.isFinite)
    || box.width <= 0 || box.depth <= 0) {
    throw new Error("가구의 위치와 크기, 회전 각도를 확인하세요.");
  }
}

function coordinate(value: number) {
  if (!Number.isFinite(value)) throw new Error("배치할 좌표가 너무 큽니다.");
  return Number(value.toFixed(9));
}

/** The original occupies row 0, column 0. Replace preview IDs when committing copies. */
export function repeatSeats(source: SeatBox, spec: ArraySpec): SeatBox[] {
  checkBox(source);
  const { rows, columns, gapX, gapY, aisle, direction } = spec;
  if (![rows, columns].every(n => Number.isSafeInteger(n) && n >= 1)) {
    throw new Error("행과 열에 1 이상의 정수를 입력하세요.");
  }
  if (rows * columns < 2 || rows * columns > 61) {
    throw new Error("기준 가구를 포함해 2~61개까지 배치할 수 있습니다.");
  }
  if (![gapX, gapY, aisle].every(n => Number.isFinite(n) && n >= 0)) {
    throw new Error("가구 간격과 통로 폭은 0 이상으로 입력하세요.");
  }
  if (direction !== 1 && direction !== -1) throw new Error("배치 방향을 선택하세요.");

  const radians = (source.angle % 360) * Math.PI / 180;
  const c = Math.cos(radians), s = Math.sin(radians);
  // The aisle replaces one ordinary gap. An odd extra seat stays on the anchor side.
  const split = Math.ceil(columns / 2);
  const extra = Math.max(0, aisle - gapX);
  const copies: SeatBox[] = [];
  for (let row = 0; row < rows; row++) {
    const v = row * (source.depth + gapY) * direction;
    for (let column = row === 0 ? 1 : 0; column < columns; column++) {
      const u = column * (source.width + gapX) + (column >= split ? extra : 0);
      copies.push({
        ...source, id: `${source.id}:seat:${row}:${column}`,
        x: coordinate(source.x + u * c - v * s),
        y: coordinate(source.y + u * s + v * c),
      });
    }
  }
  return copies;
}

/** Equalise projected edge gaps, keeping the two outer centres and input order fixed. */
export function distributeSeats(items: SeatBox[], axis: "x" | "y"): SeatBox[] {
  if (axis !== "x" && axis !== "y") throw new Error("분배할 방향을 선택하세요.");
  if (items.length < 3 || new Set(items.map(item => item.id)).size !== items.length) {
    throw new Error("서로 다른 가구를 3개 이상 선택하세요.");
  }
  const ordered = items.map((item, index) => {
    checkBox(item);
    const radians = (item.angle % 360) * Math.PI / 180;
    const c = Math.abs(Math.cos(radians)), s = Math.abs(Math.sin(radians));
    const span = axis === "x" ? item.width * c + item.depth * s : item.width * s + item.depth * c;
    return { index, center: item[axis], span };
  }).sort((a, b) => a.center - b.center);
  const first = ordered[0], last = ordered[ordered.length - 1];
  const available = last.center - first.center + (first.span + last.span) / 2;
  const free = available - ordered.reduce((sum, p) => sum + p.span, 0);
  if (!Number.isFinite(free) || free < -1e-9) {
    throw new Error("가구가 겹쳐요. 양 끝 가구를 더 멀리 옮긴 뒤 다시 시도하세요.");
  }

  const gap = Math.max(0, free) / (items.length - 1);
  let edge = first.center + first.span / 2;
  const result = items.slice();
  for (const { index, span } of ordered.slice(1, -1)) {
    result[index] = { ...items[index], [axis]: coordinate(edge + gap + span / 2) };
    edge += gap + span;
  }
  return result;
}
