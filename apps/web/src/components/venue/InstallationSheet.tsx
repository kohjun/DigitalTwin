"use client";

import { Download } from "lucide-react";
import { useId, type ReactNode } from "react";
import type { Floor, LayoutObject, LayoutOut, SupplyLine } from "@/lib/api";
import { MeasuredPlan } from "./MeasuredPlan";
import { AisleOverlay } from "./AisleOverlay";
import { aisleWidth } from "@/lib/aislePaths";
import { DoorSweepReport } from "./DoorSweepReport";
import { SightlineOverlay, SightlineReport, type SightView } from "./SightlineReport";
import { cadUnits, measurementBasisLabels, surfaceDescription, surfaceName } from "@/lib/installation";
import { SeatAccessTable, SeatMarkers, seatNumbers, seatStatus, type SeatResult } from "./SeatAccess";
import "./design-comparison.css";

type Installation = Pick<LayoutOut, "doc" | "name" | "revision" | "prop_specs">;
type SheetLayout = Installation & Pick<LayoutOut, "report" | "stock" | "booking_supply">;
const installationMeters = new Intl.NumberFormat("ko-KR", { minimumFractionDigits: 3, maximumFractionDigits: 4 });
const furnitureMeters = new Intl.NumberFormat("ko-KR", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const furnitureNames = new Intl.Collator("ko", { numeric: true });

function placedSize(item: LayoutObject): number[] | null {
  const footprint = item.footprint;
  if (footprint.shape === "rect") return footprint.size;
  if (footprint.shape === "circle") return [2 * footprint.radius_m, 2 * footprint.radius_m];
  return null;
}

function countedFurniture(objects: LayoutObject[]) {
  const groups = new Map<string, { label: string; dimensions: string; height: string; count: number }>();
  for (const item of objects) {
    const size = placedSize(item);
    const shape = item.footprint.shape;
    const key = JSON.stringify([item.label, item.model_asset_id ?? item.model_preset ?? item.type, shape, size ?? item.id, item.height_m]);
    const group = groups.get(key);
    if (group) { group.count++; continue; }
    const dimensions = size === null ? "다각형 · 도면 참조" : shape === "circle"
      ? `지름 ${furnitureMeters.format(size[0])} m` : `${size.map(n => furnitureMeters.format(n)).join(" × ")} m`;
    groups.set(key, { label: item.label, dimensions, height: furnitureMeters.format(item.height_m), count: 1 });
  }
  return [...groups].sort(([, left], [, right]) => furnitureNames.compare(left.label, right.label));
}

export function seating(layout: Installation) {
  const objects = layout.doc.objects ?? [];
  return {
    seats: objects.reduce((total, o) => total + (o.seat_count ?? 0), 0),
    unknown: objects.filter((o) => o.seat_count == null).length,
  };
}


export function saveInventory(layout: Installation, inventoryModels: Record<string, string> = {}, floor?: Floor, bases?: Record<string, number>, seatAccess?: SeatResult | null) {
  const seatRows = new Map(seatAccess?.rows.map(row => [row.object_id, row]));
  const rows: (string | number)[][] = [["배치안", "리비전", "물품 ID", "이름", "모델", "X(m)", "Y(m)", "폭(m)", "깊이(m)", "높이(m)", "회전(°)", "외곽점(m)", "설치 좌석 수",
    "설치 기준면", "기준면에서 밑면(m)", "층 바닥에서 밑면(m)", "프로젝트 표고 기준 밑면(m)", "기준면 ID",
    "좌석 접근 결과", "보행 접근 좌석 수", "접근 가능 자리 번호", "보행 폭(m)", "기준 입구 ID"]];
  const hasRepeat = layout.doc.objects?.some(item => item.repeat_position);
  if (hasRepeat) rows[0].push("반복 원본 ID", "반복 행", "반복 열");
  const hasSpecs = Object.keys(layout.prop_specs ?? {}).length > 0;
  if (hasSpecs) rows[0].push("등록 품명", "규격 버전", "등록 폭(m)", "등록 깊이(m)", "등록 높이(m)", "치수 근거", "고객 모델", "모델 출처");
  for (const item of layout.doc.objects ?? []) {
    const f = item.footprint;
    const spec = layout.prop_specs?.[item.id];
    const row = seatRows.get(item.id);
    const center = f.shape === "polygon" ? ["", ""] : f.center;
    const size = placedSize(item) ?? ["", ""];
    const model = Object.hasOwn(inventoryModels, item.id) ? inventoryModels[item.id] : item.model_asset_id ?? item.model_preset ?? item.type;
    const base = bases?.[item.id] ?? (item.support_zone_id ? undefined : item.mount_offset_m ?? 0);
    rows.push([layout.name, layout.revision, item.id, item.label, model, ...center, ...size,
      item.height_m, f.shape === "rect" ? f.rotation_deg ?? 0 : "", f.shape === "polygon" ? JSON.stringify(f.points) : "", item.seat_count ?? "",
      surfaceName(floor, item.support_zone_id), item.mount_offset_m ?? 0, base == null ? "" : +base.toFixed(6), floor && base != null ? +(floor.elevation_m + base).toFixed(6) : "",
      item.support_zone_id || floor?.id || "", row ? seatStatus(row) : item.seat_count ? "이 버전에 검사 기록 없음" : "", row?.reachable ?? "",
      row ? seatNumbers(row) : "", row ? seatAccess?.diameter_m ?? "" : "", row ? seatAccess?.entry_id ?? "" : "",
      ...(hasRepeat ? [item.repeat_position?.source_id ?? "", item.repeat_position?.row ?? "", item.repeat_position?.column ?? ""] : []),
      ...(hasSpecs ? [spec?.name ?? "", spec?.revision ?? "", spec?.width_m ?? "", spec?.depth_m ?? "", spec?.height_m ?? "",
        spec?.measurement_basis ? measurementBasisLabels[spec.measurement_basis] : "", spec ? (spec.customer_model === "footprint" ? "치수 모형" : "3D 모델") : "",
        spec?.model_credit ?? ""] : [])]);
  }
  downloadCsv(`${layout.name}-r${layout.revision}-물품배치.csv`, rows);
}

export function downloadCsv(filename: string, rows: (string | number)[][]) {
  const cell = (value: string | number) => {
    const text = typeof value === "string" && /^\s*[=+@-]/.test(value) ? `'${value}` : String(value);
    return `"${text.replaceAll('"', '""')}"`;
  };
  const blob = new Blob(["\uFEFF", rows.map((row) => row.map(cell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function InstallationSheet({ floor, layout, drawingUrl, inventoryModels, children, onSightView, supply, supplyScope }: {
  floor: Floor; layout: SheetLayout; drawingUrl: string; inventoryModels?: Record<string, string>; children?: ReactNode; onSightView?: (view: SightView) => void;
  supply?: SupplyLine[]; supplyScope?: string;
}) {
  const heightCaption = useId();
  const objects = layout.doc.objects ?? [];
  const mounted = objects.filter(item => item.support_zone_id || item.mount_offset_m);
  const slopes = floor.floor_zones?.filter(zone => zone.slope || zone.survey) ?? [];
  const { seats, unknown } = seating(layout);
  const groups = countedFurniture(objects);
  const supplies = supply ?? layout.booking_supply ?? (layout.stock ?? []).flatMap(row => row.quantity == null ? [] : [{
    label: row.label, required: row.required, shortfall: Math.max(0, row.required - row.quantity),
  }]);
  const scope = supplyScope ?? `${floor.name} · ${layout.booking_supply ? "행사 시간대 가용 수량 기준" : "현재 팀 보유량 기준"}`;
  return <article className="design-sheet">
    <h2>{layout.name} <small>r{layout.revision}</small></h2>
    <MeasuredPlan floor={floor} layout={layout} showDoorSweeps showPathKey={Boolean(layout.doc.aisle_paths?.length)}>
      {layout.report.seat_access && <SeatMarkers rows={layout.report.seat_access.rows} />}
      <SightlineOverlay results={layout.report.sightlines} />
      {layout.doc.aisle_paths?.map((p, i) => <AisleOverlay key={p.id} label={p.label} number={i + 1} points={p.points}
        result={layout.report.aisle_paths?.find(m => m.id === p.id)} />)}
    </MeasuredPlan>
    <div className="design-sheet-downloads">
      <a className="et-btn et-btn--secondary" href={drawingUrl} download
        aria-label={`설치 평면도 DXF (mm) · ${floor.name} · ${layout.name} r${layout.revision}`}>
        <Download size={15} aria-hidden="true" />설치 평면도 DXF (mm)</a>
      {floor.cad_reference && <a className="et-btn et-btn--secondary" href={`${drawingUrl}&coordinates=source`} download
        aria-label={`원본 좌표 DXF (${cadUnits[floor.cad_reference.unit_code]}) · ${floor.name} · ${layout.name} r${layout.revision}`}>
        <Download size={15} aria-hidden="true" />원본 좌표 DXF ({cadUnits[floor.cad_reference.unit_code]})</a>}
      <button className="et-btn et-btn--secondary" onClick={() => saveInventory(layout, inventoryModels, floor, layout.report.object_bases_m, layout.report.seat_access)}><Download size={15} aria-hidden="true" /> 치수·좌표 CSV</button>
    </div>
    <dl><dt>보행 가능 면적</dt><dd>{layout.report.walkable_area_m2?.toLocaleString() ?? "계산 전"} ㎡</dd>
      <dt>배치 물품</dt><dd>{objects.length}개</dd>
      <dt>등록한 설치 좌석</dt><dd>{seats}석{unknown > 0 && <small> · 미입력 물품 {unknown}개</small>}</dd>
      {seats > 0 && <><dt>입구에서 접근 가능한 좌석</dt><dd>{layout.report.seat_access
        ? <>{layout.report.seat_access.reachable}석 <small>차단 {layout.report.seat_access.blocked}석 · 미판정 {layout.report.seat_access.unassessed}석</small></>
        : "이 버전에 검사 기록 없음"}</dd></>}
      <dt>검사한 최소 통로 폭</dt><dd>{layout.doc.min_aisle_m ?? 1.2} m</dd>
      <dt>기준 폭을 충족하지 못한 경로</dt><dd>{layout.report.route_widths.length}개</dd></dl>
    {slopes.length > 0 && <table className="design-slopes"><caption>경사면 설치 치수</caption>
      <thead><tr><th scope="col">기준면</th><th scope="col">높이와 경사</th></tr></thead>
      <tbody>{slopes.map(zone => <tr key={zone.id}><th scope="row">{surfaceName(floor, zone.id)}</th>
        <td>{surfaceDescription(zone)}{zone.survey && <button type="button" className="et-btn et-btn--secondary"
          onClick={() => downloadCsv(`${zone.id}-r${layout.revision}-측량점.csv`, [["x","y","z"], ...zone.survey!.points])}>측량점 CSV (층 기준)</button>}</td></tr>)}</tbody></table>}
    {Boolean(layout.doc.dimensions?.length) && <table><caption>가장자리 간격</caption>
      <thead><tr><th scope="col">도면 치수선</th><th scope="col">최단 직선거리</th></tr></thead>
      <tbody>{layout.doc.dimensions?.map((d, i) => {
        const distance = layout.report.dimensions?.find((v) => v.id === d.id)?.distance_m;
        return <tr key={d.id}><th scope="row">{i + 1}. {d.label}</th><td>{distance == null ? "대상 확인 필요" : distance.toFixed(3) + " m"}</td></tr>;
      })}</tbody></table>}
    {Boolean(layout.doc.aisle_paths?.length) && <table className="aisle-results"><caption>지정 동선의 최소 폭</caption>
      <thead><tr><th scope="col">동선</th><th scope="col">최소 폭</th><th scope="col">시작점부터</th></tr></thead>
      <tbody>{layout.doc.aisle_paths?.map((p, i) => {
        const m = layout.report.aisle_paths?.find(a => a.id === p.id);
        return <tr key={p.id}><th scope="row">{i+1}. {p.label}</th>
          <td>{aisleWidth(m)}{m?.meets_minimum === false && <small>기준 미달</small>}</td>
          <td>{m?.along_m != null ? `${m.along_m.toFixed(3)} m` : "—"}
            {m?.at && <small>X {m.at[0].toFixed(3)}<br />Y {m.at[1].toFixed(3)} m</small>}</td></tr>;
      })}</tbody></table>}
    {supplies.length > 0 && <section>
      <table><caption>집기 조달표 <small>{scope}</small></caption>
        <thead><tr><th scope="col">수량 등록 품목</th><th scope="col">배치</th><th scope="col">추가 필요</th></tr></thead>
        <tbody>{supplies.map((row, i) => <tr key={i}><th scope="row">{row.label}</th><td>{row.required}개</td>
          <td>{row.shortfall > 0 ? <strong>{row.shortfall}개 부족</strong> : "수량 충족"}</td></tr>)}</tbody></table>
      <button className="et-btn et-btn--secondary" onClick={() => downloadCsv(`집기조달-${layout.name}-r${layout.revision}.csv`, [
        ["집계 범위", "품목", "배치 수량", "추가 필요 수량"], ...supplies.map(r => [scope, r.label, r.required, r.shortfall]),
      ])}><Download size={15} /> 조달표 CSV</button>
    </section>}
    <table className="design-furniture-count"><caption>설치 수량표</caption><thead><tr>
      <th scope="col">물품</th><th scope="col">배치 치수</th><th scope="col">수량</th></tr></thead>
      <tbody>{groups.map(([key, item]) => <tr key={key}><th scope="row">{item.label}</th>
        <td>{item.dimensions}<small>높이 {item.height} m</small></td><td>{item.count}</td></tr>)}</tbody></table>
    {Object.keys(layout.prop_specs ?? {}).length > 0 && <table className="design-prop-specs"><caption>팀 가구 규격과 배치 치수</caption>
      <thead><tr><th scope="col">물품 · 규격</th><th scope="col">폭 × 깊이 × 높이 (m)</th></tr></thead>
      <tbody>{objects.map(item => {
        const spec = layout.prop_specs?.[item.id];
        if (!spec) return null;
        const placed = placedSize(item);
        return <tr key={item.id}><th scope="row">{item.label}<small>{spec.name} · v{spec.revision}</small>
          <small>{spec.measurement_basis ? measurementBasisLabels[spec.measurement_basis] : "치수 근거 미기록"}</small></th>
          <td>등록 {[spec.width_m, spec.depth_m, spec.height_m].join(" × ")}<br />
            배치 {placed ? [...placed, item.height_m].map(n => +n.toFixed(4)).join(" × ") : `다각형 · 높이 ${item.height_m}`}
            <small>{spec.customer_model === "footprint" ? "치수 모형" : "3D 모델"}{spec.model_credit && " · " + spec.model_credit}</small></td></tr>;
      })}</tbody></table>}
    {layout.report.seat_access && <SeatAccessTable result={layout.report.seat_access} doc={layout.doc} floor={floor} />}
    <DoorSweepReport floor={floor} doc={layout.doc} report={layout.report} installation />
    <SightlineReport doc={layout.doc} results={layout.report.sightlines} onView={onSightView} />
    {mounted.length > 0 && <div className="design-height-table" role="region" aria-labelledby={heightCaption} tabIndex={0}>
      <table><caption id={heightCaption}>집기 밑면 설치 높이</caption>
      <thead><tr><th scope="col">물품</th><th scope="col">기준면</th><th scope="col">면 기준</th><th scope="col">층 기준</th></tr></thead>
      <tbody>{mounted.map(item => {
        const base = layout.report.object_bases_m?.[item.id];
        return <tr key={item.id}><th scope="row">{item.label}</th><td>{surfaceName(floor, item.support_zone_id)}</td>
          <td>{installationMeters.format(item.mount_offset_m ?? 0)} m</td><td>{base == null ? "기준면 확인 필요" : installationMeters.format(base) + " m"}</td></tr>;
      })}</tbody></table></div>}
    {children}
  </article>;
}
