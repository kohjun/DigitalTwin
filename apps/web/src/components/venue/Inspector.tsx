"use client";

import { NumberField, SelectField, TextField } from "@/components/venue/Fields";
import OpeningPlacement from "./OpeningPlacement";
import { SlopeEditor } from "./SlopeEditor";
import SurveyEditor from "./SurveyEditor";
import { surfaceName } from "@/lib/installation";
import type { Floor, Measurement, Opening, Point, RectFootprint, Space, SurveyFrame, SurveyPreview, SurveyReference, TerrainSurvey } from "@/lib/api";
import { dist, edgeOf, newId, round3, signedArea } from "@/lib/plan-geometry";
import type { Selection } from "@/lib/plan-types";

type Role = NonNullable<Opening["roles"]>[number];

const ROLES: readonly (readonly [Role, string])[] = [
  ["main_entrance", "주 출입구"],
  ["entrance", "입구"],
  ["exit", "출구"],
  ["emergency_exit", "비상구"],
];

function MeasureField({
  label,
  target,
  measurements,
  onMeasure,
  readOnly,
}: {
  label: string;
  target: string;
  measurements: Measurement[];
  onMeasure: (ref: string, value: number | null) => void;
  readOnly: boolean;
}) {
  const current = measurements.find((m) => m.target_ref === target);
  return (
    <div className="measure">
      <NumberField
        label={label}
        value={current?.measured_m ?? null}
        disabled={readOnly}
        placeholder="줄자로 잰 값"
        onCommit={(value) => onMeasure(target, value)}
      />
    </div>
  );
}

export default function Inspector({
  floor,
  selection,
  measurements,
  readOnly,
  onFloor,
  onSelect,
  onMeasure,
  previewSurvey,
  surveyReference,
  surveyCsvUrl,
  onRemoved,
}: {
  floor: Floor;
  selection: Selection;
  measurements: Measurement[];
  readOnly: boolean;
  onFloor: (next: Floor, reference?: SurveyReference) => void;
  onSelect: (selection: Selection) => void;
  onMeasure: (ref: string, value: number | null) => void;
  previewSurvey: (boundary: Point[], points: TerrainSurvey["points"], frame?: SurveyFrame) => Promise<SurveyPreview>;
  surveyReference?: SurveyReference | null;
  surveyCsvUrl: (zone: string, crs: SurveyReference["crs"] | "local", height: string, includeBoundary?: boolean) => string;
  /** 지운 뒤 실행 취소 토스트를 띄울 수 있게 무엇을 지웠는지 알려 줍니다. */
  onRemoved?: (what: string) => void;
}) {
  if (!selection) {
    return <div className="fields"><p className="et-caption et-muted">도면에서 공간, 변, 문, 기둥을 선택하면 속성과 실측값을 입력할 수 있습니다.</p>
      {!!floor.spaces.length && <SelectField label="공간 선택" value="" options={[["", "공간을 선택하세요"], ...floor.spaces.map(s => [s.id, s.name] as const)]}
        onChange={id => { if (id) onSelect({ kind: "space", id }); }} />}
      {!!floor.floor_zones?.length && <SelectField label="바닥면 선택" value=""
        options={[["", "바닥면을 선택하세요"], ...floor.floor_zones.map(z => [z.id, surfaceName(floor, z.id)] as const)]}
        onChange={id => { if (id) onSelect({ kind: "zone", id }); }} />}</div>;
  }
  const spaces = floor.spaces as Space[];
  function saveOpening(next: Opening) {
    const existing = floor.openings ?? [];
    onFloor({ ...floor, openings: existing.some(o => o.id === next.id) ? existing.map(o => o.id === next.id ? next : o) : [...existing, next] });
    onSelect({ kind: "opening", id: next.id });
  }
  const measureProps = { measurements, onMeasure, readOnly };

  const REMOVED: Record<string, string> = { space: "공간", edge: "공간", opening: "문·창문", column: "기둥", fixed: "고정 시설", nogo: "금지 구역", zone: "바닥 단차", safety: "안전 시설" };
  const del = (next: Partial<Floor>) => {
    onFloor({ ...floor, ...next });
    if (selection) onRemoved?.(REMOVED[selection.kind] ?? "항목");
    onSelect(null);
  };
  const remove = (
    <button type="button" className="et-btn et-btn--danger et-btn--sm" disabled={readOnly} onClick={removeSelected}>
      삭제
    </button>
  );

  function removeSelected() {
    if (!selection) return;
    switch (selection.kind) {
      case "space":
      case "edge":
        del({
          spaces: spaces.filter((s) => s.id !== selection.id),
          openings: (floor.openings ?? []).filter((o) => o.space_id !== selection.id),
        });
        break;
      case "opening":
        del({ openings: (floor.openings ?? []).filter((o) => o.id !== selection.id) });
        break;
      case "column":
        del({ columns: (floor.columns ?? []).filter((c) => c.id !== selection.id) });
        break;
      case "fixed":
        del({ fixed_objects: (floor.fixed_objects ?? []).filter((c) => c.id !== selection.id) });
        break;
      case "nogo":
        del({ no_go_zones: (floor.no_go_zones ?? []).filter((c) => c.id !== selection.id) });
        break;
      case "zone":
        del({ floor_zones: (floor.floor_zones ?? []).filter((c) => c.id !== selection.id) });
        break;
      case "safety":
        del({ safety_assets: (floor.safety_assets ?? []).filter((c) => c.id !== selection.id) });
        break;
    }
  }

  if (selection.kind === "space" || selection.kind === "edge") {
    const space = spaces.find((s) => s.id === selection.id);
    if (!space) return null;
    const boundary = space.boundary as Point[];
    const setSpace = (patch: Partial<Space>) => onFloor({ ...floor, spaces: spaces.map((s) => (s.id === space.id ? { ...s, ...patch } : s)) });
    const addOpening = !readOnly && <OpeningPlacement key={space.id + (selection.kind === "edge" ? selection.index : "-room")} space={space} floor={floor}
      initialEdge={selection.kind === "edge" ? selection.index : 0} readOnly={false} onSave={saveOpening} />;

    if (selection.kind === "edge") {
      const [a, b] = edgeOf(boundary, selection.index);
      const length = dist(a, b);
      const setLength = (value: number | null) => {
        if (value == null || length === 0) return;
        // 끝 꼭짓점을 변 방향으로 옮겨 길이를 맞춥니다.
        const end: Point = [round3(a[0] + ((b[0] - a[0]) / length) * value), round3(a[1] + ((b[1] - a[1]) / length) * value)];
        const index = (selection.index + 1) % boundary.length;
        setSpace({ boundary: boundary.map((p, i) => (i === index ? end : p)) });
      };
      return (
        <div className="fields">
          <h3>
            {space.name} · 변 {selection.index + 1}
          </h3>
          <NumberField label="모델 길이(m)" value={round3(length)} disabled={readOnly} onCommit={setLength} />
          <MeasureField label="실측 길이(m)" target={`space/${space.id}/edge/${selection.index}`} {...measureProps} />
          {addOpening}
          <button type="button" className="et-link" onClick={() => onSelect({ kind: "space", id: space.id })}>
            공간 전체 속성 보기
          </button>
        </div>
      );
    }

    const siteSurface = (floor.floor_zones ?? []).find(zone => {
      const n = boundary.length;
      if (zone.boundary.length !== n) return false;
      const start = zone.boundary.findIndex(([x,y]) => x === boundary[0][0] && y === boundary[0][1]);
      return start >= 0 && [1,-1].some(direction => boundary.every(([x,y],i) => {
        const p = zone.boundary[(start+direction*i+n)%n];
        return p[0] === x && p[1] === y;
      }));
    });
    return (
      <div className="fields">
        <h3>공간</h3>
        <TextField label="이름" value={space.name} disabled={readOnly} onCommit={(name) => setSpace({ name })} />
        <SelectField
          label="종류"
          value={space.kind as "hall"}
          disabled={readOnly}
          options={[
            ["hall", "홀"],
            ["corridor", "복도·로비"],
            ["room", "방"],
            ["outdoor", "야외 마당·테라스"],
          ]}
          onChange={(kind) => setSpace({ kind })}
        />
        <p className="readout">면적 {Math.abs(signedArea(boundary)).toFixed(1)}㎡</p>
        <SelectField label="편집할 변" value="" options={[["", "변을 선택하세요"], ...boundary.map((_, i) =>
          [String(i), `${i + 1}번 변 · ${round3(dist(...edgeOf(boundary, i)))} m`] as const)]}
          onChange={value => { if (value !== "") onSelect({ kind: "edge", id: space.id, index: Number(value) }); }} />
        {(floor.openings ?? []).some(o => o.space_id === space.id) && <SelectField label="편집할 문·창문" value=""
          options={[["", "문·창문 선택"], ...(floor.openings ?? []).filter(o => o.space_id === space.id).map(o =>
            [o.id, `${o.kind === "door" ? "문" : "창문"} · ${o.edge_index + 1}번 변 · 시작에서 ${round3(o.offset_m)} m`] as const)]}
          onChange={id => { if (id) onSelect({ kind: "opening", id }); }} />}
        {addOpening}
        {space.kind === "outdoor" && (!readOnly || siteSurface) && <button type="button" className="et-btn et-btn--secondary" onClick={() => {
          const id = siteSurface?.id ?? newId("terrain");
          if (!siteSurface) onFloor({...floor, floor_zones:[...(floor.floor_zones ?? []), {
            id, kind:space.name+" 지형", boundary, level_m:0, source:space.source, walkable:true,
          }]});
          onSelect({kind:"zone",id});
        }}>{siteSurface ? "부지 바닥면 열기" : "부지 경계로 바닥면 추가"}</button>}
        {space.kind !== "outdoor" && <><div className="row">
          <NumberField label="천장 높이(m)" value={space.ceiling_m} disabled={readOnly} onCommit={(v) => v && setSpace({ ceiling_m: v })} />
          <NumberField label="사용 가능 높이(m)" value={space.clear_height_m} disabled={readOnly} onCommit={(v) => v && setSpace({ clear_height_m: v })} />
        </div>
        <MeasureField label="천장 높이 실측(m)" target={`space/${space.id}/ceiling`} {...measureProps} />
        </>}
        {!readOnly && remove}
      </div>
    );
  }

  if (selection.kind === "opening") {
    const opening = (floor.openings ?? []).find((o) => o.id === selection.id);
    if (!opening) return null;
    const set = (patch: Partial<Opening>) =>
      onFloor({ ...floor, openings: (floor.openings ?? []).map((o) => (o.id === opening.id ? { ...o, ...patch } : o)) });
    const owner = spaces.find(s => s.id === opening.space_id);
    const position = owner && <OpeningPlacement key={[opening.id, opening.edge_index, opening.offset_m, opening.width_m].join("-")}
      space={owner} floor={floor} opening={opening} readOnly={readOnly} onSave={saveOpening} />;
    const back = owner && <button type="button" className="et-link" onClick={() => onSelect({ kind: "space", id: owner.id })}>공간 전체 속성 보기</button>;

    if (opening.kind === "window") {
      return (
        <div className="fields">
          <h3>창문</h3>
          {position}
          <div className="row">
            <NumberField label="높이(m)" value={opening.height_m} disabled={readOnly} onCommit={(v) => v && set({ height_m: v })} />
            <NumberField label="창턱(m)" value={opening.sill_m} min={0} disabled={readOnly} onCommit={(v) => set({ sill_m: v })} />
          </div>
          {back}{!readOnly && remove}
        </div>
      );
    }

    if (opening.photo_candidate) return <div className="fields">
      <h3>사진에서 추정한 문</h3>
      <p>어디로 연결되는지 확인할 수 없어 통행할 수 없습니다. 현장에서 확인한 문은 이 후보를 지우고 새로 추가하세요.</p>
      {position}
      {back}{!readOnly && remove}
    </div>;

    const swing = opening.swing ?? { hinge: "start" as const, direction: "into_space" as const, leaves: 1 };
    const targets: readonly (readonly [string, string])[] = [["outside", "건물 밖"], ...spaces.filter((s) => s.id !== opening.space_id).map((s) => [s.id, s.name] as const)];
    const roles = opening.roles ?? [];
    return (
      <div className="fields">
        <h3>문</h3>
        {position}
        <div className="row">
          <NumberField label="높이(m)" value={opening.height_m} disabled={readOnly} onCommit={(v) => v && set({ height_m: v })} />
        </div>
        <MeasureField label="폭 실측(m)" target={`opening/${opening.id}/width`} {...measureProps} />
        {back}
        <SelectField label="연결" value={opening.connects_to ?? "outside"} options={targets} disabled={readOnly} onChange={(connects_to) => set({ connects_to })} />
        <fieldset>
          <legend>용도</legend>
          {ROLES.map(([role, text]) => (
            <label key={role} className="check">
              <input
                type="checkbox"
                disabled={readOnly}
                checked={roles.includes(role)}
                onChange={(event) => set({ roles: event.target.checked ? [...roles, role] : roles.filter((r) => r !== role) })}
              />
              {text}
            </label>
          ))}
        </fieldset>
        <label className="check">
          <input type="checkbox" disabled={readOnly} checked={opening.passable} onChange={(event) => set({ passable: event.target.checked })} />
          실제로 통행 가능
        </label>
        <label className="check"><input type="checkbox" checked={Boolean(opening.swing)} disabled={readOnly}
          onChange={e => set({ swing: e.target.checked ? swing : null })} />여닫이 정보 입력</label>
        {opening.swing && <><div className="row">
          <SelectField
            label="개방 방향"
            value={swing.direction}
            disabled={readOnly}
            options={[
              ["into_space", "안쪽"],
              ["out_of_space", "바깥쪽"],
            ]}
            onChange={(direction) => set({ swing: { ...swing, direction } })}
          />
          <SelectField
            label="문짝"
            value={String(swing.leaves ?? 1) as "1"}
            disabled={readOnly}
            options={[
              ["1", "외여닫이"],
              ["2", "양여닫이"],
            ]}
            onChange={(leaves) => set({ swing: { ...swing, leaves: Number(leaves) } })}
          />
        </div>
        {(swing.leaves ?? 1) === 1 && (
          <SelectField
            label="경첩 위치"
            value={swing.hinge}
            disabled={readOnly}
            options={[
              ["start", "변의 시작 쪽"],
              ["end", "변의 끝 쪽"],
            ]}
            onChange={(hinge) => set({ swing: { ...swing, hinge } })}
          />
        )}</>}
        {!readOnly && remove}
      </div>
    );
  }

  if (selection.kind === "column" || selection.kind === "fixed") {
    const isColumn = selection.kind === "column";
    const column = isColumn ? (floor.columns ?? []).find((c) => c.id === selection.id) : undefined;
    const fixed = !isColumn ? (floor.fixed_objects ?? []).find((c) => c.id === selection.id) : undefined;
    const item = column ?? fixed;
    if (!item || item.footprint.shape !== "rect") return null;
    const footprint: RectFootprint = item.footprint;
    const setFootprint = (patch: Partial<RectFootprint>) => {
      const next = { ...footprint, ...patch };
      if (isColumn) onFloor({ ...floor, columns: (floor.columns ?? []).map((c) => (c.id === item.id ? { ...c, footprint: next } : c)) });
      else onFloor({ ...floor, fixed_objects: (floor.fixed_objects ?? []).map((c) => (c.id === item.id ? { ...c, footprint: next } : c)) });
    };
    const setFixed = (patch: Partial<NonNullable<typeof fixed>>) =>
      onFloor({ ...floor, fixed_objects: (floor.fixed_objects ?? []).map((c) => (c.id === item.id ? { ...c, ...patch } : c)) });
    const [w, d] = footprint.size as Point;
    return (
      <div className="fields">
        <h3>{isColumn ? "기둥" : "고정 시설물"}</h3>
        <div className="row">
          <NumberField label="가로(m)" value={w} disabled={readOnly} onCommit={(v) => v && setFootprint({ size: [v, d] })} />
          <NumberField label="세로(m)" value={d} disabled={readOnly} onCommit={(v) => v && setFootprint({ size: [w, v] })} />
        </div>
        <NumberField label="회전(도)" value={footprint.rotation_deg ?? 0} min={-360} disabled={readOnly} onCommit={(v) => setFootprint({ rotation_deg: v ?? 0 })} />
        {isColumn && (
          <div className="row">
            <MeasureField label="가로 실측" target={`column/${item.id}/size/0`} {...measureProps} />
            <MeasureField label="세로 실측" target={`column/${item.id}/size/1`} {...measureProps} />
          </div>
        )}
        {fixed && (
          <>
            <SelectField
              label="종류"
              value={fixed.kind as "counter"}
              disabled={readOnly}
              options={[
                ["counter", "카운터"],
                ["sofa", "소파"],
                ["shelf", "선반"],
                ["stage", "고정 무대"],
                ["fridge", "냉장고"],
                ["other", "기타"],
              ]}
              onChange={(kind) => setFixed({ kind })}
            />
            <NumberField label="높이(m)" value={fixed.height_m} disabled={readOnly} onCommit={(v) => v && setFixed({ height_m: v })} />
            <SelectField
              label="이동 가능 여부"
              value={fixed.mobility}
              disabled={readOnly}
              options={[
                ["fixed", "고정"],
                ["movable", "이동 가능"],
                ["confirm", "확인 필요"],
              ]}
              onChange={(mobility) => setFixed({ mobility })}
            />
          </>
        )}
        {!readOnly && remove}
      </div>
    );
  }

  if (selection.kind === "nogo") {
    const zone = (floor.no_go_zones ?? []).find((z) => z.id === selection.id);
    if (!zone) return null;
    return (
      <div className="fields">
        <h3>통행 금지 구역</h3>
        <TextField
          label="사유"
          value={zone.reason}
          disabled={readOnly}
          onCommit={(reason) => onFloor({ ...floor, no_go_zones: (floor.no_go_zones ?? []).map((z) => (z.id === zone.id ? { ...z, reason } : z)) })}
        />
        {!readOnly && remove}
      </div>
    );
  }

  if (selection.kind === "zone") {
    const zone = (floor.floor_zones ?? []).find((z) => z.id === selection.id);
    if (!zone) return null;
    const set = (patch: Partial<typeof zone>, reference?: SurveyReference) => onFloor({
      ...floor, floor_zones: (floor.floor_zones ?? []).map(z => z.id === zone.id ? { ...z, ...patch } : z),
    }, reference);
    return (
      <div className="fields">
        <h3>{surfaceName(floor, zone.id)}</h3>
        {!zone.survey && <>
          <NumberField label={zone.slope ? "시작 높이(m)" : "바닥 높이(m)"} value={zone.level_m} min={-Infinity} disabled={readOnly} onCommit={(v) => set({ level_m: v ?? 0 })} />
          <SlopeEditor key={JSON.stringify([zone.id, zone.slope])} zone={zone} disabled={readOnly} onApply={slope => set({ slope })} />
        </>}
        <SurveyEditor key={JSON.stringify([floor.id, floor.elevation_m, zone, surveyReference])} zone={zone} elevation={floor.elevation_m}
          reference={surveyReference} csvUrl={(crs, height, perimeter) => surveyCsvUrl(zone.id, crs, height, perimeter)}
          disabled={readOnly} preview={(points, frame) => previewSurvey(zone.boundary, points, frame)}
          apply={(survey, ref) => set({survey, slope: null}, ref)} />
        <label className="check">
          <input type="checkbox" disabled={readOnly} checked={zone.walkable} onChange={(event) => set({ walkable: event.target.checked })} />
          걸어서 지나갈 수 있음
        </label>
        {!readOnly && remove}
      </div>
    );
  }

  const asset = (floor.safety_assets ?? []).find((a) => a.id === selection.id);
  if (!asset) return null;
  return (
    <div className="fields">
      <h3>안전 시설</h3>
      <SelectField
        label="종류"
        value={asset.kind as "extinguisher"}
        disabled={readOnly}
        options={[
          ["extinguisher", "소화기"],
          ["hydrant", "소화전"],
        ]}
        onChange={(kind) => onFloor({ ...floor, safety_assets: (floor.safety_assets ?? []).map((a) => (a.id === asset.id ? { ...a, kind } : a)) })}
      />
      {!readOnly && remove}
    </div>
  );
}
