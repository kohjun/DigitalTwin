"use client";

import { RotateCcw, Save } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Data";
import { NumberField, SelectField } from "@/components/venue/Fields";
import type { DemandPlan, LayoutCommand, LayoutDoc, LayoutObject, Point, RectFootprint } from "@/lib/api";

type Mode = "servers" | "batch" | "open";
type Side = "front" | "back" | "left" | "right";
type OnFull = "balk" | "wait_outside";
type Distribution = { dist: string; value?: number; min?: number | null; mode?: number; max?: number | null; mean?: number };

function range(distribution: Distribution | undefined, fallback: [number, number, number]): [number, number, number] {
  if (!distribution) return fallback;
  if (distribution.dist === "fixed") return [distribution.value ?? 0, distribution.value ?? 0, distribution.value ?? 0];
  if (distribution.dist === "triangular") return [distribution.min ?? 0, distribution.mode ?? 0, distribution.max ?? 0];
  return fallback;
}

function queueLength(path: Point[] | undefined): number {
  if (!path || path.length < 2) return 5;
  return Math.round(Math.hypot(path[1][0] - path[0][0], path[1][1] - path[0][1]) * 10) / 10;
}

function queueSide(item: LayoutObject): Side {
  const { service, footprint } = item;
  if (!service || service.mode === "open" || footprint.shape !== "rect") return "front";
  const [x, y] = service.access_point;
  const dx = x - footprint.center[0], dy = y - footprint.center[1];
  const angle = (footprint.rotation_deg ?? 0) * Math.PI / 180;
  const localX = dx * Math.cos(angle) + dy * Math.sin(angle);
  const localY = dy * Math.cos(angle) - dx * Math.sin(angle);
  if (Math.abs(localX) > Math.abs(localY)) return localX < 0 ? "left" : "right";
  return localY > 0 ? "back" : "front";
}

const DEFAULT_TIMES: Record<string, [number, number, number]> = {
  reception: [15, 30, 60],
  booth: [60, 180, 300],
  stage: [300, 900, 1800],
  food: [60, 120, 240],
  photo_zone: [30, 90, 180],
  rest_area: [120, 300, 600],
};

export default function ServiceForm({
  item,
  doc,
  demand,
  onCommands,
  onVisit,
  receptionSetup = false,
}: {
  item: LayoutObject;
  doc: LayoutDoc;
  demand: DemandPlan | null;
  onCommands: (commands: LayoutCommand[], undoLabel?: string) => void;
  onVisit?: (objectId: string, value: number) => void;
  receptionSetup?: boolean;
}) {
  const service = item.service as
    | {
        mode: Mode;
        units?: number;
        capacity_per_unit?: number;
        min_start?: number;
        service_time_s?: Distribution;
        dwell_time_s?: Distribution;
        turnover_s?: Distribution;
        staff_required?: number;
        hours: { start: string; end: string }[];
        queue?: { path: Point[]; on_full?: OnFull };
      }
    | null
    | undefined;
  const formId = useId();
  const gateOpen = demand?.arrival.gate_open ?? "13:30";
  const closes = demand?.departure.bins.at(-1)?.end ?? "18:00";

  const [mode, setMode] = useState<Mode>(receptionSetup && !service ? "servers" : service?.mode ??
    (item.type === "reception" || item.type === "stage" || item.type === "rest_area" ? "open" : "servers"));
  const [units, setUnits] = useState(service?.units ?? 1);
  const [capacity, setCapacity] = useState(service?.capacity_per_unit ?? 4);
  const savedTimes = range(service?.service_time_s ?? service?.dwell_time_s, DEFAULT_TIMES[item.type] ?? [60, 120, 240]);
  const [times, setTimes] = useState(savedTimes);
  const [turnover, setTurnover] = useState(service?.turnover_s?.value ?? 0);
  const [side, setSide] = useState<Side>(() => queueSide(item));
  const [length, setLength] = useState(service?.queue || item.type !== "reception" ? queueLength(service?.queue?.path) : 2);
  const [onFull, setOnFull] = useState<OnFull>(service?.queue?.on_full ?? (item.type === "reception" ? "wait_outside" : "balk"));
  const [required, setRequired] = useState(service?.staff_required ?? 0);
  const [start, setStart] = useState(service?.hours[0]?.start ?? gateOpen);
  const [end, setEnd] = useState(service?.hours[0]?.end ?? closes);

  const assigned = (doc.staff ?? []).filter((s) => s.assigned_object === item.id);
  const visits = demand?.profiles[0].visit_probability ?? {};
  const footprint = item.footprint as RectFootprint;

  function apply() {
    const current = item.service;
    // A timing edit must keep an existing desk's custom queue path, extra shifts and distributions.
    if (receptionSetup && current && current.mode === mode && (current.mode === "open" ||
      (side === queueSide(item) && length === queueLength(service?.queue?.path)))) {
      const patch: Record<string, unknown> = {};
      if (times.some((value, i) => value !== savedTimes[i])) {
        patch[current.mode === "open" ? "dwell_time_s" : "service_time_s"] = times[0] === times[2]
          ? { dist: "fixed", value: times[0] } : { dist: "triangular", min: times[0], mode: times[1], max: times[2] };
      }
      if (start !== current.hours[0]?.start || end !== current.hours[0]?.end)
        patch.hours = [{ start, end }, ...current.hours.slice(1)];
      if (required !== (current.staff_required ?? 0)) patch.staff_required = required;
      if (current.mode !== "open") {
        if (units !== (current.units ?? 1)) patch.units = units;
        if (turnover !== (service?.turnover_s?.value ?? 0)) patch.turnover_s = { dist: "fixed", value: turnover };
        if (onFull !== (current.queue.on_full ?? "balk")) patch.queue = { ...current.queue, on_full: onFull };
        if (current.mode === "batch" && capacity !== current.capacity_per_unit) {
          patch.capacity_per_unit = capacity;
          patch.min_start = Math.max(1, Math.ceil(capacity / 2));
        }
      }
      onCommands(Object.keys(patch).length ? [{ op: "update_service", id: item.id, patch: { ...patch, source: "estimated" } }] : []);
      return;
    }
    onCommands([
      {
        op: "configure_service",
        id: item.id,
        mode,
        hours: [{ start, end }, ...(service?.hours.slice(1) ?? [])],
        units,
        capacity_per_unit: capacity,
        min_start: Math.max(1, Math.ceil(capacity / 2)),
        service_time_s: times,
        turnover_s: turnover,
        staff_required: required,
        side,
        queue_length_m: length,
        on_full: onFull,
        reach_m: item.type === "stage" ? 3 : item.type === "rest_area" ? 0 : 1.5,
        density_target_pm2: 1.5,
        source: "estimated",
      },
    ]);
  }

  function setStaff(count: number) {
    const commands: LayoutCommand[] = [];
    for (let i = assigned.length; i < count; i += 1) {
      commands.push({
        op: "assign_staff",
        staff: {
          id: `st_${item.id}_${i}`,
          role: item.type,
          assigned_object: item.id,
          position: footprint.center as Point,
          shift: { start, end },
        },
      });
    }
    for (const staff of assigned.slice(count)) commands.push({ op: "remove_staff", staff_id: staff.id });
    if (commands.length) onCommands(commands);
  }

  const queued = mode !== "open";
  const SettingsGroup = receptionSetup ? "details" : "div";
  const timeLabel = mode === "open" ? "체류 시간" : item.type === "reception" ? "예상 접수 시간" : "서비스 시간";
  const inputError = times[0] > times[1] || times[1] > times[2] ? "시간은 최소 ≤ 보통 ≤ 최대 순서로 입력하세요." :
    !start || !end || start >= end ? "운영 종료는 시작보다 늦어야 합니다." :
    queued && length <= 0 ? "대기열 길이는 0m보다 길어야 합니다." : "";

  return (
    <div className="et-stack">
      {!receptionSetup && <div className="et-row">
        <span className="et-label">시설 운영</span>
        {!service && <Badge size="sm">유형별 기본값 사용 중</Badge>}
      </div>}
      <SelectField<Mode>
        label="처리 방식"
        value={mode}
        options={[
          ["servers", "개별 창구 (한 명씩)"],
          ["batch", "회차형 (여러 명 동시에)"],
          ["open", "개방형 (대기 없이 체류)"],
        ]}
        onChange={setMode}
      />
      {queued && (
        <div className="et-insp__pair">
          <NumberField label="창구 수" unit="개" step={1} min={1} value={units} onCommit={(v) => v && setUnits(Math.round(v))} />
          {mode === "batch" && <NumberField label="회당 인원" unit="명" step={1} min={1} value={capacity} onCommit={(v) => v && setCapacity(Math.round(v))} />}
        </div>
      )}
      <div className="et-insp__trio">
        <NumberField label={`${timeLabel} 최소`} unit="초" step={5} min={0} value={times[0]} onCommit={(v) => v != null && setTimes([v, times[1], times[2]])} />
        <NumberField label="보통" unit="초" step={5} min={0} value={times[1]} onCommit={(v) => v != null && setTimes([times[0], v, times[2]])} />
        <NumberField label="최대" unit="초" step={5} min={0} value={times[2]} onCommit={(v) => v != null && setTimes([times[0], times[1], v])} />
      </div>
      <SettingsGroup className={receptionSetup ? "event-desk-more" : undefined}>
        {receptionSetup && <summary>대기줄·운영 시간·인력</summary>}
        <div className="et-stack">
          {queued && (
            <>
              <NumberField label="교체 시간" unit="초" step={5} min={0} value={turnover} onCommit={(v) => setTurnover(v ?? 0)} />
              <div className="et-insp__pair">
                <SelectField<Side>
                  label="대기열 위치"
                  value={side}
                  options={[
                    ["front", "앞쪽"],
                    ["back", "뒤쪽"],
                    ["left", "왼쪽"],
                    ["right", "오른쪽"],
                  ]}
                  onChange={setSide}
                />
                <NumberField label="대기열 길이" unit="m" value={length} onCommit={(v) => v && setLength(v)} />
              </div>
              <SelectField<OnFull>
                label="대기열이 가득 차면"
                value={onFull}
                options={[
                  ["balk", "다른 시설로 이동"],
                  ["wait_outside", "입구 밖에서 대기"],
                ]}
                onChange={setOnFull}
              />
            </>
          )}
          <div className="et-insp__pair">
            <div className="et-field">
              <label className="et-label" htmlFor={`${formId}-start`}>
                운영 시작
              </label>
              <input id={`${formId}-start`} className="et-input et-input--sm" type="time" value={start} onChange={(event) => setStart(event.target.value)} />
            </div>
            <div className="et-field">
              <label className="et-label" htmlFor={`${formId}-end`}>
                운영 종료
              </label>
              <input id={`${formId}-end`} className="et-input et-input--sm" type="time" value={end} onChange={(event) => setEnd(event.target.value)} />
            </div>
          </div>
          <div className="et-insp__pair">
            <NumberField label="필요 운영진" unit="명" step={1} min={0} value={required} onCommit={(v) => setRequired(Math.round(v ?? 0))} />
            {!receptionSetup && <NumberField label="배정 운영진" unit="명" step={1} min={0} value={assigned.length} onCommit={(v) => setStaff(Math.round(v ?? 0))} />}
          </div>
        </div>
      </SettingsGroup>
      {inputError && <p role="alert" className="et-err">{inputError}</p>}
      <div className="et-row">
        <Button variant="primary" size="sm" disabled={Boolean(inputError)} icon={<Save className="et-ico" />} onClick={apply}>
          {receptionSetup ? "접수 설정 저장" : "운영 설정 적용"}
        </Button>
        {service && (
          <Button size="sm" icon={<RotateCcw className="et-ico" />} onClick={() => onCommands([{ op: "clear_service", id: item.id }], `${item.label} 운영 설정을 기본값으로 되돌렸습니다`)}>
            {receptionSetup ? "개방형 기본값 복원" : "기본값으로"}
          </Button>
        )}
      </div>
      {item.type !== "reception" && item.type !== "rest_area" && demand && onVisit && (
        <NumberField
          label="방문 확률"
          unit="%"
          step={5}
          min={0}
          placeholder="유형별 기본값"
          value={visits[item.id] === undefined ? null : Math.round(visits[item.id] * 100)}
          onCommit={(v) => v != null && onVisit(item.id, Math.min(100, v) / 100)}
        />
      )}
    </div>
  );
}
