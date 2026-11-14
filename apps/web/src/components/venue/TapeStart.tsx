"use client";

import { Ruler, Square } from "lucide-react";
import { useState } from "react";
import { Button, LinkButton } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Form";
import { NumberField, SelectField } from "@/components/venue/Fields";
import type { Measurement, Opening, Point, Space } from "@/lib/api";
import { newId, rectPoints } from "@/lib/plan-geometry";

type Wall = "s" | "e" | "n" | "w";
const WALLS: readonly (readonly [Wall, string])[] = [
  ["s", "아래쪽 벽(남)"],
  ["e", "오른쪽 벽(동)"],
  ["n", "위쪽 벽(북)"],
  ["w", "왼쪽 벽(서)"],
];
// rectPoints 순서: 0 남(서→동), 1 동(남→북), 2 북(동→서), 3 서(북→남)
const EDGE: Record<Wall, number> = { s: 0, e: 1, n: 2, w: 3 };

type DoorInput = { wall: Wall; from: number | null; width: number | null };

export type TapeResult = { space: Space; openings: Opening[]; measurements: Measurement[] };

/** 위치는 "왼쪽(서) 또는 아래(남) 모서리에서 문 가장자리까지"로 받아 변 방향의 오프셋으로 바꿉니다. */
function doorOnWall(space: Space, door: DoorInput, roles: Opening["roles"], width: number, depth: number): Opening | null {
  if (door.width == null || door.from == null) return null;
  const edge = EDGE[door.wall];
  const length = edge % 2 === 0 ? width : depth;
  if (door.width > length) return null;
  const reversed = edge >= 2;
  const offset = Math.max(0, Math.min(length - door.width, reversed ? length - door.from - door.width : door.from));
  return {
    id: newId("op"),
    kind: "door",
    space_id: space.id,
    edge_index: edge,
    offset_m: Math.round(offset * 1000) / 1000,
    width_m: door.width,
    height_m: 2.1,
    connects_to: "outside",
    roles,
    passable: true,
    swing: null,
    source: "measured",
  };
}

/**
 * 도면 없는 호스트의 기본 등록 경로(H1): 줄자로 잰 가로·세로, 출입구 위치·폭만으로 공간을 만들고
 * 그 값을 실측(tape)으로 함께 저장해 바로 Basic 등급이 되게 합니다.
 */
export function TapeStart({ onCreate, onShapeOnly }: { onCreate: (result: TapeResult) => void; onShapeOnly: (width: number, depth: number) => void }) {
  const [width, setWidth] = useState<number | null>(null);
  const [depth, setDepth] = useState<number | null>(null);
  const [ceiling, setCeiling] = useState<number | null>(null);
  const [main, setMain] = useState<DoorInput>({ wall: "s", from: null, width: null });
  const [withExit, setWithExit] = useState(false);
  const [exit, setExit] = useState<DoorInput>({ wall: "n", from: null, width: null });

  const sideLength = (wall: Wall) => (EDGE[wall] % 2 === 0 ? width : depth);
  const doorProblem = (door: DoorInput, label: string): string | null => {
    const length = sideLength(door.wall);
    if (door.width == null || door.from == null) return `${label}의 위치와 폭을 입력하세요.`;
    if (length != null && door.from + door.width > length + 1e-9) return `${label}이(가) 벽 길이(${length}m)를 넘습니다.`;
    return null;
  };
  const problem =
    width == null || depth == null ? "가로와 세로를 입력하세요." : doorProblem(main, "주 출입구") ?? (withExit ? doorProblem(exit, "비상구") : null);

  function create() {
    if (problem || width == null || depth == null) return;
    const space: Space = {
      id: newId("sp"),
      name: "메인 공간",
      kind: "hall",
      boundary: rectPoints([0, 0], [width, depth]) as Point[],
      ceiling_m: ceiling ?? 3.0,
      clear_height_m: ceiling ? Math.max(ceiling - 0.2, 2.0) : 2.8,
      source: "measured",
    };
    // 주 출입구는 나가는 문도 겸합니다(문이 하나뿐인 공간도 출구가 있어야 시뮬레이션이 성립).
    const openings = [doorOnWall(space, main, ["main_entrance", "entrance", "exit"], width, depth), withExit ? doorOnWall(space, exit, ["exit", "emergency_exit"], width, depth) : null].filter(
      (o): o is Opening => o !== null,
    );
    const measurements: Measurement[] = [
      { target_ref: `space/${space.id}/edge/0`, measured_m: width, method: "tape" },
      { target_ref: `space/${space.id}/edge/1`, measured_m: depth, method: "tape" },
      ...(ceiling ? [{ target_ref: `space/${space.id}/ceiling`, measured_m: ceiling, method: "tape" as const }] : []),
      ...openings.map((o) => ({ target_ref: `opening/${o.id}/width`, measured_m: o.width_m, method: "tape" as const })),
    ];
    onCreate({ space, openings, measurements });
  }

  const doorFields = (door: DoorInput, set: (next: DoorInput) => void, label: string) => (
    <div className="tr-tape__door">
      <SelectField label={`${label} 벽`} value={door.wall} options={WALLS} onChange={(wall) => set({ ...door, wall })} />
      <NumberField label="모서리에서 거리" unit="m" size="md" min={0} value={door.from} onCommit={(from) => set({ ...door, from })} />
      <NumberField label="폭" unit="m" size="md" value={door.width} onCommit={(w) => set({ ...door, width: w })} />
    </div>
  );

  return (
    <div className="et-stack tr-tape">
      <h2 className="t-title" style={{ margin: 0 }}>
        줄자로 잰 치수로 등록하기
      </h2>
      <p className="et-muted" style={{ margin: 0 }}>
        도면이 없어도 됩니다. 가로·세로와 주 출입구 위치·폭만 재면 Basic 등급으로 바로 승인할 수 있습니다. 도면이 있으면 위의 도면 올리기를 쓰세요.
      </p>
      <div className="et-insp__pair">
        <NumberField label="가로 (왼쪽 벽~오른쪽 벽)" unit="m" size="md" value={width} onCommit={setWidth} />
        <NumberField label="세로 (아래 벽~위 벽)" unit="m" size="md" value={depth} onCommit={setDepth} />
      </div>
      <NumberField label="천장 높이 (선택, Standard에 필요)" unit="m" size="md" value={ceiling} onCommit={setCeiling} />
      <div className="et-label">주 출입구</div>
      {doorFields(main, setMain, "주 출입구")}
      <p className="et-caption et-muted" style={{ margin: 0 }}>
        거리는 위·아래 벽이면 왼쪽 모서리에서, 왼쪽·오른쪽 벽이면 아래쪽 모서리에서 문 가장자리까지 잽니다.
      </p>
      <Checkbox label="비상구도 입력" checked={withExit} onChange={(event) => setWithExit(event.target.checked)} />
      {withExit && doorFields(exit, setExit, "비상구")}
      {problem && <p className="et-caption et-muted" style={{ margin: 0 }}>{problem}</p>}
      <div className="et-row">
        <Button variant="primary" icon={<Ruler className="et-ico" />} disabled={problem !== null} onClick={create}>
          실측값으로 공간 만들기
        </Button>
        <LinkButton onClick={() => onShapeOnly(width ?? 20, depth ?? 15)}>
          <Square className="et-ico et-ico--sm" aria-hidden="true" /> 모양만 먼저 그리기
        </LinkButton>
      </div>
    </div>
  );
}
