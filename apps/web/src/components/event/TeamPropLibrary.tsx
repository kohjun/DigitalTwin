"use client";

import { useEffect, useId, useState } from "react";
import type { FormEvent } from "react";
import { api } from "@/lib/api";
import type { AssetOut, TeamProp, TeamPropSpec } from "@/lib/api";
import { CATALOG_GROUPS, propAssetToCatalogItem } from "@/lib/catalog";
import { measurementBasisLabels } from "@/lib/installation";
import "./team-props.css";

type Props = {
  venueId: string;
  assets: AssetOut[];
  search: string;
  onRefresh: (assets: AssetOut[]) => void;
  onPlace: (asset: AssetOut) => void;
};

function SpecForm({ asset, busy, onSave }: {
  asset: AssetOut;
  busy: boolean;
  onSave: (spec: TeamPropSpec, listed: boolean) => void;
}) {
  const entry = asset.team_prop;
  const spec = entry?.spec;
  const [shape, setShape] = useState<TeamPropSpec["shape"]>(spec?.shape ?? "rect");
  const [seats, setSeats] = useState(String(spec?.seat_count ?? ""));
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const width = Number(data.get("width"));
    onSave({
      name: String(data.get("name")).trim(),
      category: data.get("category") as TeamPropSpec["category"],
      shape, width_m: width, depth_m: shape === "circle" ? width : Number(data.get("depth")),
      height_m: Number(data.get("height")),
      seat_count: seats === "" ? null : Number(seats),
      seat_access_edge: data.get("edge") ? Number(data.get("edge")) : null,
      blocks_walking: data.has("blocks"),
      measurement_basis: (data.get("basis") || null) as TeamPropSpec["measurement_basis"],
      measurement_note: String(data.get("note")).trim() || null,
      model_credit: String(data.get("credit")).trim() || null,
      customer_model: data.get("model") as TeamPropSpec["customer_model"],
    }, true);
  }
  return <form aria-label="팀 가구 규격" onSubmit={submit}>
    <fieldset disabled={busy}>
      <legend>등록 규격</legend>
      <label>가구 이름<input name="name" required maxLength={100} pattern=".*\S.*" defaultValue={propAssetToCatalogItem(asset).label} /></label>
      <label>분류<select name="category" defaultValue={spec?.category ?? "decor"}>
        {CATALOG_GROUPS.map(group => <option key={group.id} value={group.id}>{group.label}</option>)}
      </select></label>
      <label>바닥 형태<select value={shape} onChange={e => setShape(e.target.value as TeamPropSpec["shape"])}>
        <option value="rect">직사각형</option><option value="circle">원형</option>
      </select></label>
      <div className="ed-team-measures">
        <label>{shape === "circle" ? "지름 (m)" : "폭 (m)"}<input name="width" type="number" required min="0.000001" step="any" defaultValue={spec?.width_m} /></label>
        {shape === "rect" && <label>깊이 (m)<input name="depth" type="number" required min="0.000001" step="any" defaultValue={spec?.depth_m} /></label>}
        <label>높이 (m)<input name="height" type="number" required min="0.000001" step="any" defaultValue={spec?.height_m} /></label>
        <label>좌석 수<input name="seats" type="number" min="0" step="1" placeholder="미지정" value={seats} onChange={e => setSeats(e.target.value)} /></label>
      </div>
      {Number(seats) > 0 && <label>{shape === "rect" ? "좌석 접근면" : "첫 좌석 방향"}
        <select key={shape} name="edge" aria-label={shape === "rect" ? "좌석 접근면" : "첫 좌석 방향"}
          defaultValue={shape === spec?.shape ? spec.seat_access_edge ?? "" : ""}>
          <option value="">배치할 때 지정</option>
          {(shape === "rect" ? ["앞면", "오른쪽 면", "뒷면", "왼쪽 면"] : ["남쪽", "동쪽", "북쪽", "서쪽"])
            .map((side, i) => <option key={i} value={i}>{side}</option>)}
        </select>
      </label>}
      <label className="ed-team-check"><input type="checkbox" name="blocks" defaultChecked={spec?.blocks_walking ?? true} />보행을 막는 가구</label>
      <label>치수 근거<select name="basis" defaultValue={spec?.measurement_basis ?? ""}>
        <option value="">미기록</option>{Object.entries(measurementBasisLabels).map(([key, text]) =>
          <option key={key} value={key}>{text}</option>)}
      </select></label>
      <label>팀 전용 측정 메모<input name="note" maxLength={240} defaultValue={spec?.measurement_note ?? ""} /></label>
    </fieldset>
    <fieldset disabled={busy}>
      <legend>고객 발행 설정</legend>
      <label>투어에 표시할 모델<select name="model" defaultValue={spec?.customer_model ?? "include"}>
        <option value="include">업로드한 3D 모델</option><option value="footprint">배치 치수 모형만</option>
      </select></label>
      <label>고객용 모델 출처 표기<input name="credit" maxLength={240} defaultValue={spec?.model_credit ?? ""} /></label>
      <small>다른 공간에 가져간 이 모델에도 다음 발행부터 적용됩니다. 이미 보낸 링크는 공유 관리에서 철회할 수 있습니다.</small>
      <button type="submit" className="ed-team-primary">{entry?.listed ? "규격 저장" : "팀 카탈로그에 등록"}</button>
      {entry?.listed && <button type="button" onClick={() => onSave(entry.spec, false)}>팀 목록에서 숨기기</button>}
    </fieldset>
  </form>;
}

export default function TeamPropLibrary({ venueId, assets, search, onRefresh, onPlace }: Props) {
  const id = useId();
  const [list, setList] = useState<TeamProp[]>([]);
  const [reload, setReload] = useState(0);
  const [canEdit, setCanEdit] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [selected, setSelected] = useState("");
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    Promise.all([api.teamProps(), api.getVenue(venueId), api.account()]).then(([rows, venue, account]) => {
      if (!active) return;
      setList(rows);
      const role = account.workspaces.find(w => w.id === account.active)?.role;
      setCanEdit(role === "owner" || role === "editor");
      onRefresh(venue.assets.filter(asset => asset.kind === "prop_glb"));
    }).catch(e => { if (active) setError(e.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [venueId, reload, onRefresh]);
  const originals = assets.filter(asset => !asset.team_prop || asset.id === asset.team_prop.source_asset_id);
  const source = originals.find(asset => asset.id === selected) ?? originals[0];
  const visible = list.filter(row => row.spec.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  async function save(spec: TeamPropSpec, listed: boolean) {
    if (!source) return;
    setBusy(true);
    setStatus("");
    setError("");
    try {
      const entry = await api.publishTeamProp(source.id, source.team_prop?.revision ?? 0, spec, listed);
      onRefresh(assets.map(asset => asset.id === source.id ? { ...asset, team_prop: entry } : asset));
      setList(rows => [...rows.filter(row => row.source_asset_id !== source.id), ...(listed ? [entry] : [])]
        .sort((a, b) => a.spec.name.localeCompare(b.spec.name, "ko")));
      setStatus(listed ? `${entry.spec.name} 규격 v${entry.revision}을 저장했습니다.` : "팀 목록에서 숨겼습니다. 기존 배치에는 계속 표시됩니다.");
    } catch (e) { setError(e instanceof Error ? e.message : "규격을 저장하지 못했습니다."); }
    finally { setBusy(false); }
  }
  async function place(entry: TeamProp) {
    setBusy(true);
    setStatus("");
    setError("");
    try { onPlace(await api.useTeamProp(venueId, entry)); }
    catch (e) { setError(e instanceof Error ? e.message : "가구를 가져오지 못했습니다."); }
    finally { setBusy(false); }
  }
  return <section className="ed-team-library" aria-label="팀 가구 카탈로그">
    <div className="ed-team-heading"><strong>팀 가구</strong>
      <button type="button" disabled={busy || loading} onClick={() => setReload(v => v + 1)}>새로고침</button>
    </div>
    {loading ? <p role="status">팀 가구를 불러오는 중…</p> : <>
      {visible.map(row => <article key={row.source_asset_id}>
        <strong>{row.spec.name}</strong>
        <small>{row.spec.shape === "circle" ? `지름 ${row.spec.width_m}` : `${row.spec.width_m} × ${row.spec.depth_m}`} m · 높이 {row.spec.height_m} m · v{row.revision}</small>
        <small>{row.spec.measurement_basis ? measurementBasisLabels[row.spec.measurement_basis] : "치수 근거 미기록"} · 고객용 {row.spec.customer_model === "footprint" ? "치수 모형" : "3D 모델"}</small>
        {canEdit && <button type="button" disabled={busy} aria-label={`${row.spec.name} 가져와 배치`} onClick={() => place(row)}>가져와 배치</button>}
      </article>)}
      {!error && !visible.length && <p>{search.trim() ? "검색어와 일치하는 팀 가구가 없습니다." : "등록한 팀 가구가 없습니다."}</p>}
      {canEdit && <details><summary>팀 가구 등록·관리</summary>
        {!source ? <p>이 공간에 GLB 모델을 올리면 팀 가구로 등록할 수 있습니다.</p> : <>
          <label htmlFor={id}>이 공간에 올린 모델</label>
          <select id={id} value={source.id} onChange={e => setSelected(e.target.value)} disabled={busy}>
            {originals.map(asset => <option key={asset.id} value={asset.id}>{String(asset.meta.filename ?? asset.id)}</option>)}
          </select>
          <SpecForm key={`${source.id}-${source.team_prop?.revision ?? 0}`} asset={source} busy={busy} onSave={save} />
        </>}
      </details>}
    </>}
    {error && <p role="alert">{error}</p>}
    <p role="status">{status}</p>
  </section>;
}
