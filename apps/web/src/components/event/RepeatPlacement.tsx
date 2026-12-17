"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Grid2X2, X } from "lucide-react";
import { api, type Floor, type LayoutCommand, type LayoutObject, type LayoutOut, type Point } from "@/lib/api";
import { newId, rectCorners } from "@/lib/plan-geometry";
import { MeasuredPlan } from "../venue/MeasuredPlan";
import "./repeat-placement.css";

type Repeat = Extract<LayoutCommand, { op: "repeat_objects" }>;
type Props = { item: LayoutObject; layout: LayoutOut; floor: Floor; disabled: boolean;
  apply: (command: Repeat, revision: number) => Promise<boolean> };

function extents(item: LayoutObject): Point[] {
  const fp = item.footprint;
  if (fp.shape === "polygon") return fp.points as Point[];
  if (fp.shape === "rect") return rectCorners(fp);
  const [x, y] = fp.center, r = fp.radius_m;
  return [[x-r, y-r], [x+r, y+r]];
}

function addedIssues(before: LayoutOut, after: LayoutOut) {
  const seen = new Map<string, number>();
  const key = (i: LayoutOut["report"]["issues"][number]) => JSON.stringify([i.severity, i.code, i.ref, i.message]);
  for (const issue of before.report.issues) seen.set(key(issue), (seen.get(key(issue)) ?? 0) + 1);
  return after.report.issues.filter(issue => {
    const id = key(issue), count = seen.get(id) ?? 0;
    if (count === 0) return true;
    seen.set(id, count - 1);
    return false;
  });
}

function RepeatDialog({ item, layout, floor, disabled, apply, dismiss }: Props & { dismiss: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const name = useId();
  const [key] = useState(() => newId("repeat"));
  const [ids, setIds] = useState([item.id]);
  const [rows, setRows] = useState("1"), [columns, setColumns] = useState("2");
  const [horizontal, setHorizontal] = useState("0.5"), [vertical, setVertical] = useState("1");
  const [heading, setHeading] = useState(String(item.footprint.shape === "rect" ? item.footprint.rotation_deg ?? 0 : 0));
  const [side, setSide] = useState<"left" | "right">("left");
  const [result, setResult] = useState<{command: Repeat; layout: LayoutOut} | null>(null);
  const [failure, setFailure] = useState<{command: Repeat; text: string} | null>(null);
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const count = (Number(rows) * Number(columns) - 1) * ids.length;
  const command = useMemo((): Repeat | null => {
    const numeric = [rows, columns, horizontal, vertical, heading];
    if (numeric.some(value => !value.trim() || !Number.isFinite(Number(value))) ||
        ![rows, columns].every(n => Number.isInteger(+n) && +n >= 1) ||
        +horizontal < 0 || +vertical < 0 || count < 1 || count > 100) return null;
    return {op: "repeat_objects", key, ids, rows: +rows, columns: +columns, column_gap_m: +horizontal,
      row_gap_m: +vertical, heading_deg: +heading, row_side: side};
  }, [key, ids, rows, columns, horizontal, vertical, heading, side, count]);

  useEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); }, []);
  useEffect(() => {
    if (!command) return;
    let active = true;
    const timer = window.setTimeout(() => {
      api.dryRun(layout.id, layout.revision, [command], "user").then(preview => {
        if (active) { setResult({command, layout: preview}); setFailure(null); }
      }).catch(error => {
        if (active) setFailure({command, text: error instanceof Error ? error.message : "배치 검사를 마치지 못했습니다."});
      });
    }, 300);
    return () => { active = false; window.clearTimeout(timer); };
  }, [layout.id, layout.revision, command, attempt]);

  const checked = result && result.command === command && result.layout.revision === layout.revision ? result.layout : null;
  const error = failure?.command === command ? failure.text : "";
  const issues = checked ? addedIssues(layout, checked) : [];
  const errors = issues.filter(i => i.severity === "error");
  const warnings = issues.filter(i => i.severity !== "error");
  const original = layout.doc.objects ?? [];
  const added = checked?.doc.objects?.slice(original.length) ?? [];
  const display = checked ?? layout;
  const plan = {...display, doc: {...display.doc, objects: [
    ...original.map(o => ids.includes(o.id) ? {...o, color: "#ae7950"} : o),
    ...added.map(o => ({...o, color: "#468a79"})),
  ]}};
  const planPoints = [...floor.spaces.flatMap(s => s.boundary as Point[]), ...added.flatMap(extents)];
  const seats = added.reduce((n, o) => n + (o.seat_count ?? 0), 0);
  const stock = (checked?.stock ?? []).filter(row => row.quantity != null && row.required > row.quantity &&
    row.required > (layout.stock?.find(s => s.model_key === row.model_key)?.required ?? 0));

  return <dialog ref={dialog} className="repeat-dialog" aria-labelledby={name}
    onCancel={e => { if (saving) e.preventDefault(); }} onClose={dismiss}>
    <header><div><h2 id={name}>행·열 반복 배치</h2><p>{layout.name} · {floor.name}</p></div>
      <button type="button" className="et-icon-btn" aria-label="반복 배치 닫기" disabled={saving} onClick={() => dialog.current?.close()}><X size={19}/></button></header>
    <div className="repeat-body">
      <div className="repeat-preview">
        <MeasuredPlan floor={floor} layout={plan} detail={{points: planPoints, caption: "반복 배치 평면도"}} />
        <p className="repeat-key"><span>기준 묶음 {ids.length}개</span><span>추가 물품 {added.length}개</span></p>
      </div>
      <form id={name + "-form"} className="repeat-controls" onSubmit={async e => {
        e.preventDefault();
        if (!command || !checked || errors.length || error || saving || disabled) return;
        setSaving(true);
        if (await apply(command, layout.revision)) dialog.current?.close();
        else { setFailure({command, text:"저장하지 못했습니다. 현재 배치를 다시 확인하세요."}); setSaving(false); }
      }}>
        <fieldset disabled={saving || disabled}><legend>기준 묶음</legend>
          <strong>{item.label}</strong>
          <details><summary>함께 반복할 물품 선택 · {ids.length}개</summary>
            <div className="repeat-members">{original.map(o => <label key={o.id}>
              <input type="checkbox" checked={ids.includes(o.id)} disabled={o.id === item.id} onChange={e =>
                setIds(e.target.checked ? [...ids, o.id] : ids.filter(id => id !== o.id))} />
              {o.label}{o.repeat_position && ` · ${o.repeat_position.row}행 ${o.repeat_position.column}열`}
            </label>)}</div>
          </details>
        </fieldset>
        <fieldset disabled={saving || disabled}><legend>수량과 간격</legend>
          <div className="repeat-grid">
            <label>행 수<input required type="number" min="1" max="101" step="1" value={rows} onChange={e=>setRows(e.target.value)} /></label>
            <label>열 수<input required type="number" min="1" max="101" step="1" value={columns} onChange={e=>setColumns(e.target.value)} /></label>
            <label>행 사이 (m)<input required type="number" min="0" step="any" value={vertical} onChange={e=>setVertical(e.target.value)} /></label>
            <label>열 사이 (m)<input required type="number" min="0" step="any" value={horizontal} onChange={e=>setHorizontal(e.target.value)} /></label>
          </div>
          <small>기준 묶음이 1행 1열입니다. 간격은 각 축에서 묶음의 가장자리 사이를 잽니다.</small>
        </fieldset>
        <fieldset disabled={saving || disabled}><legend>배치 방향</legend><div className="repeat-grid">
          <label>열 진행 각도 (°)<input required type="number" step="any" value={heading} onChange={e=>setHeading(e.target.value)} /></label>
          <label>다음 행<select value={side} onChange={e=>setSide(e.target.value as typeof side)}>
            <option value="left">진행 방향의 왼쪽</option><option value="right">진행 방향의 오른쪽</option></select></label>
        </div><small>도면 오른쪽이 0°, 위쪽이 90°입니다.</small></fieldset>
      </form>
    </div>
    <div className="repeat-result" role="status">
      {!command ? "행·열과 간격을 확인하세요. 한 번에 물품 1~100개를 추가할 수 있습니다." :
        error ? error : !checked ? "배치 가능 여부를 확인하고 있습니다." :
        errors.length ? `배치 오류 ${errors.length}건 · ${errors[0].message}` :
        `물품 ${added.length}개 추가 · 등록 좌석 ${seats}석 추가`}
      {stock.map(s => <small key={s.model_key}>{s.label} · 보유 수량보다 {s.required - (s.quantity ?? 0)}개 많습니다.</small>)}
      {issues.length > 0 && <details><summary>검사 결과 · 오류 {errors.length}건, 주의 {warnings.length}건</summary>
        <ul>{issues.map((i, n) => <li key={n}>{i.message}</li>)}</ul></details>}
    </div>
    <footer><button type="button" className="et-btn et-btn--secondary" disabled={saving} onClick={() => dialog.current?.close()}>취소</button>
      {error && <button type="button" className="et-btn et-btn--secondary" onClick={() => {setFailure(null);setResult(null);setAttempt(n=>n+1);}}>다시 검사</button>}
      <button className="et-btn et-btn--primary" form={name + "-form"} type="submit" disabled={!checked || !!errors.length || !!error || saving || disabled}>반복 배치 적용</button>
    </footer>
  </dialog>;
}

export default function RepeatPlacement(props: Props) {
  const [open, setOpen] = useState(false);
  return <><button type="button" className="et-btn et-btn--secondary" disabled={props.disabled} onClick={()=>setOpen(true)}>
    <Grid2X2 size={15}/> 행·열 반복 배치</button>
    {open && <RepeatDialog {...props} dismiss={()=>setOpen(false)} />}</>;
}
