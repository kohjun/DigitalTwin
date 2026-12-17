"use client";

import { useId, useState } from "react";
import { ApiError, api, type StockLine, type StockValue } from "@/lib/api";
import { findCatalogItem } from "@/lib/catalog";
import "./team-props.css";

export function stockModelName(row: StockLine) {
  if (row.revision || !row.model_key.startsWith("preset:")) return row.label;
  const preset = row.model_key.slice(7), item = findCatalogItem(preset);
  return item?.modelPreset === preset ? item.label : row.label;
}

export type FurnitureStockProps = {
  rows: StockLine[];
  onSave: (key: string, value: StockValue) => void;
  onConflict: () => Promise<void>;
  onSaving?: (saving: boolean) => void;
  bookedEvent?: boolean;
};

export function FurnitureStock({ rows, onSave, onConflict, bookedEvent, onSaving }: FurnitureStockProps) {
  const id = useId();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const row = rows.find(r => r.model_key === key) ?? rows[0];
  const short = rows.filter(r => r.quantity != null && r.required > r.quantity);
  if (!row) return null;
  return <details className="ed-stock">
    <summary>팀 보유 수량 {short.length > 0 && <strong>부족 {short.length}종</strong>}</summary>
    {bookedEvent && <p>이 수량은 팀이 보유한 총수량입니다. 예약 시간대의 가용 수량은 예약 집기 배정에서 확인하세요.</p>}
    {short.map(r => <p key={r.model_key} className="ed-stock-short">{stockModelName(r)} · {r.required - r.quantity!}개 추가 필요</p>)}
    <form onSubmit={async e => {
      e.preventDefault();
      const raw = new FormData(e.currentTarget).get("quantity");
      setBusy(true); onSaving?.(true); setMessage(""); setError("");
      try {
        const value = await api.saveStock(row.model_key, {label: stockModelName(row), revision: row.revision,
          quantity: raw === "" ? null : Number(raw)});
        onSave(row.model_key, value);
        setMessage(value.quantity == null ? "보유 수량을 미등록으로 변경했습니다." : `${value.label} 보유 ${value.quantity}개를 저장했습니다.`);
      } catch (e) {
        setError(e instanceof Error ? e.message : "보유 수량을 저장하지 못했습니다.");
        if (e instanceof ApiError && e.status === 409) {
          try { await onConflict(); setError("다른 팀원이 수정한 최신 보유 수량을 불러왔습니다. 수량을 확인하고 다시 저장하세요."); }
          catch { setError("최신 보유 수량을 불러올 수 없습니다. 편집 화면을 다시 열어 주세요."); }
        }
      }
      finally { setBusy(false); onSaving?.(false); }
    }}>
      <fieldset disabled={busy}><legend>배치에 사용한 모델</legend>
        <label htmlFor={id}>품목</label>
        <select id={id} value={row.model_key} onChange={e => { setKey(e.target.value);setMessage("");setError(""); }}>
          {rows.map(r => <option key={r.model_key} value={r.model_key}>{stockModelName(r)} · 배치 {r.required}개</option>)}
        </select>
        <label htmlFor={id + "-quantity"}>팀 보유 수량 (개)</label>
        <input key={row.model_key + "-" + row.revision} id={id + "-quantity"} name="quantity" type="number" inputMode="numeric"
          min="0" max="2147483647" step="1" placeholder="미등록" defaultValue={row.quantity ?? ""} aria-describedby={id + "-hint"} />
        <span className="ed-stock-invalid">0 이상의 정수를 입력하세요.</span>
        <small id={id + "-hint"}>같은 모델을 쓰는 팀 공간에 적용됩니다. 비워 두면 수량 비교에서 제외합니다.</small>
        <button type="submit">보유 수량 저장</button>
      </fieldset>
    </form>
    {error && <p role="alert">{error}</p>}
    <p role="status">{message}</p>
  </details>;
}
