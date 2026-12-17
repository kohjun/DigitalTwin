"use client";

import { useEffect, useId, useRef, useState } from "react";
import { api, type Floor, type LayoutCommand, type LayoutOut, type Point } from "@/lib/api";
import { aisleWidth, type AislePath, type AisleMeasurement } from "@/lib/aislePaths";
import { newId } from "@/lib/plan-geometry";
import { MeasuredPlan } from "@/components/venue/MeasuredPlan";
import { AisleOverlay } from "@/components/venue/AisleOverlay";
import "./aisle-paths.css";

type Props = { floor: Floor; layout: LayoutOut; disabled: boolean; apply: (command: LayoutCommand) => Promise<boolean> };
type Waypoint = { key: string; x: string; y: string };

function waypoint(p?: Point): Waypoint {
  return { key: newId("point"), x: p ? String(p[0]) : "", y: p ? String(p[1]) : "" };
}

function PathDialog({ floor, layout, disabled, apply, path, close }: Props & { path: AislePath; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useId();
  const [label, setLabel] = useState(path.label);
  const [rows, setRows] = useState(() => path.points.map(p => waypoint(p)));
  const [measurement, setMeasurement] = useState<AisleMeasurement | undefined>(() => layout.report.aisle_paths?.find(m => m.id === path.id));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const locked = disabled || busy;
  const points = rows.filter(r => r.x.trim() && r.y.trim()).map(r => [Number(r.x), Number(r.y)] as Point);
  useEffect(() => {
    const node = dialog.current!;
    if (!node.open) node.showModal();
  }, []);

  function change(next: Waypoint[]) {
    setRows(next);
    setMeasurement(undefined);
    setError("");
  }
  function append(point?: Point) {
    if (locked) return;
    if (point && rows.length && !rows.at(-1)!.x && !rows.at(-1)!.y) {
      change([...rows.slice(0, -1), { ...rows.at(-1)!, x: String(point[0]), y: String(point[1]) }]);
    } else if (rows.length < 64) change([...rows, waypoint(point)]);
  }
  async function submit(save: boolean) {
    if (locked) return;
    if (!label.trim() || points.length < 2 || points.length !== rows.length) {
      setError("동선 이름과 두 개 이상의 지점 좌표를 입력하세요."); return;
    }
    if (points.some((p, i) => i > 0 && p[0] === points[i-1][0] && p[1] === points[i-1][1])) {
      setError("연속한 두 지점의 좌표가 같습니다. 한 지점을 이동하거나 삭제하세요."); return;
    }
    const command: LayoutCommand = { op: "set_aisle_path", path: { id: path.id, label: label.trim(), points } };
    setBusy(true); setError("");
    try {
      if (save) {
        if (await apply(command)) dialog.current?.close();
        else setError("동선을 저장하지 못했습니다. 입력한 좌표를 확인한 뒤 다시 저장하세요.");
      } else {
        const result = await api.dryRun(layout.id, layout.revision, [command], "user");
        setMeasurement(result.report.aisle_paths?.find(m => m.id === path.id));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "동선을 측정하지 못했습니다.");
    } finally { setBusy(false); }
  }

  return <dialog ref={dialog} className="aisle-dialog" aria-labelledby={field+"-title"}
    onClose={close} onCancel={event => { if (busy) event.preventDefault(); }}>
    <header><h1 id={field+"-title"}>동선 폭 측정</h1>
      <button type="button" className="et-btn et-btn--secondary" disabled={busy} onClick={() => dialog.current?.close()}>닫기</button></header>
    <div className="aisle-dialog-body">
      <div className="aisle-drawing">
        <MeasuredPlan floor={floor} layout={layout} showPathKey onPoint={p => append(p)}>
          <AisleOverlay points={points} label={label || "그리는 동선"} result={measurement} editing />
        </MeasuredPlan>
        <p>도면을 눌러 이동할 지점을 순서대로 추가하세요. 좌표는 미터 단위로 수정할 수 있습니다.</p>
        <div className="aisle-readout" role="status">
          <span>지정 동선의 최소 폭</span><strong>{measurement ? aisleWidth(measurement) : "측정 전"}</strong>
          {measurement?.at && <span>{measurement.status === "blocked" ? "첫 차단 위치" : "측정 위치"} · 시작점에서 {measurement.along_m?.toFixed(3)} m
            <br />X {measurement.at[0].toFixed(3)} · Y {measurement.at[1].toFixed(3)} m</span>}
          {measurement?.status === "measured" && <span>배치 기준 {layout.doc.min_aisle_m ?? 1.2} m · {measurement.meets_minimum ? "충족" : "미달"}</span>}
        </div>
      </div>
      <form aria-label="동선 지점 편집" onSubmit={event => {
        event.preventDefault();
        void submit(((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value === "save");
      }}>
        <fieldset disabled={locked}><legend>동선 지점</legend>
          <label htmlFor={field+"-name"}>동선 이름</label>
          <input className="et-input" id={field+"-name"} name="path-name" autoFocus required maxLength={80}
            value={label} onChange={e => {setLabel(e.target.value); setError("");}} />
          <ol>{rows.map((row, i) => <li key={row.key}>
            <span>{i+1}</span>
            {(["x","y"] as const).map(axis => <label key={axis}>{axis.toUpperCase()} (m)
              <input className="et-input" type="number" step="any" required name={row.key+"-"+axis}
                aria-label={`지점 ${i+1} ${axis.toUpperCase()} (m)`} value={row[axis]} onChange={event => {
                  change(rows.map(r => r.key === row.key ? { ...r, [axis]: event.target.value } : r));
                }} /></label>)}
            <button type="button" className="et-link" aria-label={`지점 ${i+1} 삭제`}
              onClick={() => change(rows.filter(r => r.key !== row.key))}>삭제</button>
          </li>)}</ol>
          <button type="button" className="et-btn et-btn--secondary" disabled={rows.length >= 64} onClick={() => append()}>좌표로 지점 추가</button>
        </fieldset>
        {error && <p role="alert">{error}</p>}
        <footer><button disabled={locked} className="et-btn et-btn--secondary" type="submit" value="preview">폭 미리 측정</button>
          <button disabled={locked} className="et-btn et-btn--primary" type="submit" value="save">동선 저장</button></footer>
      </form>
    </div>
  </dialog>;
}

export function AislePaths(props: Props) {
  const [editing, setEditing] = useState<AislePath | null>(null);
  const paths = props.layout.doc.aisle_paths ?? [];
  return <div className="aisle-path-list">
    {paths.map(p => {
      const m = props.layout.report.aisle_paths?.find(item => item.id === p.id);
      return <div key={p.id}><button className="et-link" type="button" disabled={props.disabled} onClick={() => setEditing(p)}>{p.label}</button>
        <span>{aisleWidth(m)}</span><button className="et-link" type="button" disabled={props.disabled} aria-label={p.label+" 동선 삭제"}
          onClick={() => void props.apply({ op:"delete_aisle_path", id:p.id })}>삭제</button></div>;
    })}
    <button type="button" className="et-btn et-btn--secondary" disabled={props.disabled || paths.length >= 32}
      onClick={() => setEditing({id:newId("aisle"),label:"",points:[]})}>도면에 동선 그리기</button>
    {editing && <PathDialog {...props} path={editing} close={() => setEditing(null)} />}
  </div>;
}
