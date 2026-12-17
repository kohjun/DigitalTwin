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

/** Independently entered drawing dimensions for a single rectangular design. */
export function DrawingReview({space,openings,busy,apply}:{
  space:Space;openings:Opening[];busy:boolean;apply:(result:TapeResult)=>Promise<void>;
}) {
  const [error,setError]=useState("");
  const [dimensions,setDimensions]=useState(["","",""]);
  const [a,b,c,d]=space.boundary;
  if(space.boundary.length!==4 || a[0]!==0 || a[1]!==0 || b[1]!==0 || d[0]!==0 ||
    c[0]!==b[0] || c[1]!==d[1] || space.ceiling_m<2.1 || space.source!=="estimated")return null;
  const recovery=openings.length===2 && openings.every(o=>o.kind==="door" && o.source==="drawing" && o.space_id===space.id);
  if(openings.length && !recovery)return null;
  const fields=["도면 가로","도면 세로","도면 높이"];
  const registered=[b[0],d[1],space.ceiling_m];
  const doors=["주 출입구","비상구"];
  return <details className="drawing-review">
    <summary>도면 치수·출입구 입력</summary>
    <form onSubmit={async e=>{
      e.preventDefault();
      if(busy)return;
      setError("");
      const form=new FormData(e.currentTarget);
      const num=(key:string)=>Number(form.get(key));
      const width=num("d0"),depth=num("d1"),height=num("d2");
      if(Math.abs(width-b[0])>.001 || Math.abs(depth-d[1])>.001 || Math.abs(height-space.ceiling_m)>.001){
        setError("현재 공간과 도면 치수가 다릅니다. 벽 길이와 천장 높이를 먼저 확인하세요.");return;
      }
      const inputs=doors.map((_,i)=>({wall:String(form.get("side"+i)) as Wall,from:num("start"+i),width:num("width"+i)}));
      if(!recovery){
        const [main,exit]=inputs;
        if(main.wall===exit.wall && main.from<exit.from+exit.width && exit.from<main.from+main.width){
          setError("주 출입구와 비상구가 겹칩니다. 문 위치와 폭을 확인하세요.");return;
        }
        for(const [i,door] of inputs.entries()){
          const length=EDGE[door.wall]%2===0?width:depth;
          if(door.from+door.width>length+1e-9){setError(doors[i]+"가 벽을 벗어납니다. 시작 거리와 폭을 확인하세요.");return;}
        }
      }
      const next:Opening[]=recovery?openings:inputs.map((door,i)=>({
        ...doorOnWall(space,door,i?["exit","emergency_exit"]:["main_entrance","entrance","exit"],width,depth)!,
        source:"drawing" as const,
      }));
      const measurements:Measurement[]=[...["edge/0","edge/1","ceiling"].map((key,i)=>({
        target_ref:"space/"+space.id+"/"+key,measured_m:num("d"+i),method:"drawing" as const,
      })),...next.map(o=>({target_ref:"opening/"+o.id+"/width",measured_m:o.width_m,method:"drawing" as const}))];
      try{await apply({space,openings:next,measurements});}
      catch(cause){setError(cause instanceof Error?cause.message:"도면 기준값을 저장하지 못했습니다.");}
    }}>
      <p>도면과 같으면 등록 치수를 사용하세요. 도면 기준값(m)으로 저장합니다.</p>
      {dimensions.some(value=>!value) && <Button type="button" disabled={busy}
        onClick={()=>setDimensions(values=>values.map((value,i)=>value || String(registered[i])))}>
        등록 치수 {registered.join(" × ")} m 사용
      </Button>}
      <div>{fields.map((label,i)=><label key={label} htmlFor={"draw-d"+i}>{label}
        <input id={"draw-d"+i} name={"d"+i} type="number" min="0.01" step="0.001" required inputMode="decimal"
          value={dimensions[i]} onChange={e=>setDimensions(values=>values.map((value,j)=>i===j?e.target.value:value))}/></label>)}</div>
      {recovery?<p>등록된 문 두 곳의 폭으로 치수 대조를 마칩니다.</p>:<>
        <p>시작 거리는 왼쪽 또는 아래 모서리에서 문까지 잽니다. 문 높이는 2.1m입니다.</p>
        {doors.map((label,i)=><div key={label}>
          <label htmlFor={"draw-side"+i}>{label}<select name={"side"+i} id={"draw-side"+i} defaultValue={i?"e":"w"}>
            {WALLS.map(([k,v])=><option key={k} value={k}>{v.split("(")[0]}</option>)}</select></label>
          {["start","width"].map((key,j)=><label key={key} htmlFor={"draw-"+key+i}>{j?"문 폭":"시작 거리"}
            <input id={"draw-"+key+i} name={key+i} type="number" min={j?"0.1":"0"} step="0.001" inputMode="decimal" required/></label>)}
        </div>)}
      </>}
      {error && <p role="alert">{error}</p>}
      <Button variant="primary" type="submit" disabled={busy}>{recovery?"치수 다시 저장":"도면 기준값 저장"}</Button>
    </form>
  </details>;
}
