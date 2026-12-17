"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { api, type Floor, type LayoutCommand, type LayoutOut, type Sightline, type SightResult } from "@/lib/api";
import { newId } from "@/lib/plan-geometry";
import { MeasuredPlan } from "@/components/venue/MeasuredPlan";
import { SightlineOverlay, sightStatus, type SightView } from "@/components/venue/SightlineReport";
import "./aisle-paths.css";
import "./sightlines.css";

type Props = { floor: Floor; layout: LayoutOut; disabled: boolean; apply: (command: LayoutCommand) => Promise<boolean> };

function SightDialog({ floor, layout, disabled, apply, line, close }: Props & { line: Sightline; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<SightResult | undefined>(() => layout.report.sightlines?.find(r => r.id === line.id));
  useEffect(() => { if (!ref.current?.open) ref.current?.showModal(); }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || disabled) return;
    const form = new FormData(event.currentTarget);
    const get = (key: string) => String(form.get(key));
    function point(side: string): Sightline["observer"] {
      return {object_id:get(side), height_m:Number(get(side+"-z")), offset_m:[Number(get(side+"-x")),Number(get(side+"-y"))]};
    }
    const next = { id:line.id, label:get("label").trim(), observer:point("observer"), target:point("target") };
    if (!next.label || next.observer.object_id === next.target.object_id) {
      setError("이름을 입력하고 서로 다른 기준 물품 두 개를 선택하세요."); return;
    }
    const command: LayoutCommand = {op:"set_sightline",sightline:next};
    const save = ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement)?.value === "save";
    setBusy(true); setError("");
    try {
      if (save) {
        if (await apply(command)) ref.current?.close();
        else setError("관람 시야를 저장하지 못했습니다. 배치 버전과 입력값을 확인하세요.");
      } else {
        const preview = await api.dryRun(layout.id, layout.revision, [command], "user");
        setResult(preview.report.sightlines?.find(r => r.id === line.id));
      }
    } catch (err) { setError(err instanceof Error ? err.message : "시야를 계산하지 못했습니다."); }
    finally { setBusy(false); }
  }
  return <dialog ref={ref} className="aisle-dialog sight-dialog" aria-labelledby={id+"-title"} onClose={close}
    onCancel={e => { if (busy) e.preventDefault(); }}>
    <header><h1 id={id+"-title"}>관람 시야 설정</h1><button className="et-link" type="button" disabled={busy} onClick={() => ref.current?.close()}>닫기</button></header>
    <div className="aisle-dialog-body"><div className="aisle-drawing">
      <MeasuredPlan floor={floor} layout={layout}><SightlineOverlay results={result ? [result] : []} /></MeasuredPlan>
      <p role="status">{result ? sightStatus(result) : "기준 물품과 높이를 정하고 시야를 계산하세요."}</p>
      <p>원은 관람 위치, 점은 목표입니다. ×는 가장 먼저 가리는 위치입니다.</p>
    </div>
    <form aria-labelledby={id+"-title"} onSubmit={submit} onChange={() => {setResult(undefined);setError("");}}>
      <label htmlFor={id+"-name"}>시야 이름</label>
      <input className="et-input" id={id+"-name"} name="label" required maxLength={80} defaultValue={line.label} autoFocus disabled={busy || disabled} />
      {(["observer","target"] as const).map(side => {
        const p = line[side];
        return <fieldset disabled={busy || disabled} key={side}><legend>{side === "observer" ? "관람 위치" : "목표 지점"}</legend>
          <label>기준 물품<select className="et-select" name={side} defaultValue={p.object_id} required>
            {layout.doc.objects?.map(o => <option value={o.id} key={o.id}>{o.label} · {o.id}</option>)}
          </select></label>
          <label>{side === "observer" ? "눈높이" : "목표 높이"} (m)<input className="et-input" type="number" name={side+"-z"} required min="0" step="any" defaultValue={p.height_m} /></label>
          <div className="sight-offsets">{(["X","Y"] as const).map((axis,i) => <label key={axis}>중심에서 {axis} (m)
            <input className="et-input" type="number" name={side+"-"+axis.toLowerCase()} required step="any" defaultValue={p.offset_m?.[i] ?? 0} /></label>)}</div>
        </fieldset>;
      })}
      <p>높이는 물품 밑면에서 잽니다. 직사각형 물품을 회전하면 X·Y 방향도 함께 회전합니다.</p>
      {error && <p role="alert">{error}</p>}
      <footer><button type="submit" value="measure" className="et-btn et-btn--secondary" disabled={busy || disabled}>시야 계산</button>
        <button type="submit" value="save" className="et-btn et-btn--primary" disabled={busy || disabled}>시야 저장</button></footer>
    </form></div>
  </dialog>;
}

export function SightlineEditor({ onView, ...props }: Props & {onView?: (view: SightView) => void}) {
  const [editing, setEditing] = useState<Sightline | null>(null);
  const lines = props.layout.doc.sightlines ?? [], objects = props.layout.doc.objects ?? [];
  return <div className="sight-editor">
    {lines.map(line => {
      const result = props.layout.report.sightlines?.find(r => r.id === line.id);
      return <div key={line.id}><strong>{line.label}</strong><span data-sight={result?.status}>{sightStatus(result)}</span>
        <div className="sight-actions">
          {onView && result?.observer && result.target && <button type="button" className="et-link" disabled={props.disabled} onClick={() => onView({label:line.label,result})} aria-label={line.label+"에서 보기"}>좌석에서 보기</button>}
          <button type="button" className="et-link" aria-label={line.label+" 편집"} disabled={props.disabled} onClick={() => setEditing(line)}>편집</button>
          <button type="button" className="et-link" aria-label={line.label+" 삭제"} disabled={props.disabled} onClick={() => void props.apply({op:"delete_sightline",id:line.id})}>삭제</button>
        </div></div>;
    })}
    <button className="et-btn et-btn--secondary" disabled={props.disabled || objects.length < 2 || lines.length >= 32}
      onClick={() => setEditing({id:newId("sight"),label:"",observer:{object_id:objects[0].id,height_m:1.15,offset_m:[0,0]},target:{object_id:objects[1].id,height_m:1,offset_m:[0,0]}})}>관람 위치 추가</button>
    {objects.length < 2 && <p>기준 물품 두 개를 배치하면 시야를 확인할 수 있습니다.</p>}
    {editing && <SightDialog {...props} line={editing} close={() => setEditing(null)} />}
  </div>;
}
