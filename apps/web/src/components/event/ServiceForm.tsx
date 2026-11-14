"use client";

import { RotateCcw, Save } from "lucide-react";
import { useState } from "react";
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
}: {
  item: LayoutObject;
  doc: LayoutDoc;
  demand: DemandPlan | null;
  onCommands: (commands: LayoutCommand[], undoLabel?: string) => void;
  onVisit: (objectId: string, value: number) => void;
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
  const gateOpen = demand?.arrival.gate_open ?? "13:30";
  const closes = demand?.departure.bins.at(-1)?.end ?? "18:00";

  const [mode, setMode] = useState<Mode>(service?.mode ?? (item.type === "stage" || item.type === "rest_area" ? "open" : "servers"));
  const [units, setUnits] = useState(service?.units ?? 1);
  const [capacity, setCapacity] = useState(service?.capacity_per_unit ?? 4);
  const [times, setTimes] = useState(range(service?.service_time_s ?? service?.dwell_time_s, DEFAULT_TIMES[item.type] ?? [60, 120, 240]));
  const [turnover, setTurnover] = useState(service?.turnover_s?.value ?? 0);
  const [side, setSide] = useState<Side>("front");
  const [length, setLength] = useState(queueLength(service?.queue?.path));
  const [onFull, setOnFull] = useState<OnFull>(service?.queue?.on_full ?? (item.type === "reception" ? "wait_outside" : "balk"));
  const [required, setRequired] = useState(service?.staff_required ?? 0);
  const [start, setStart] = useState(service?.hours[0]?.start ?? gateOpen);
  const [end, setEnd] = useState(service?.hours[0]?.end ?? closes);

  const assigned = (doc.staff ?? []).filter((s) => s.assigned_object === item.id);
  const visits = demand?.profiles[0].visit_probability ?? {};
  const footprint = item.footprint as RectFootprint;

  function apply() {
    onCommands([
      {
        op: "configure_service",
        id: item.id,
        mode,
        hours: [{ start, end }],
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
  const timeLabel = mode === "open" ? "체류 시간" : "서비스 시간";

  return (
    <div className="et-stack">
      <div className="et-row">
        <span className="et-label">시설 운영</span>
        {!service && <Badge size="sm">유형별 기본값 사용 중</Badge>}
      </div>
      <SelectField<Mode>
        label="처리 방식"
        value={mode}
        options={[
          ["servers", "창구형 (한 명씩)"],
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
          <label className="et-label" htmlFor={`${item.id}-start`}>
            운영 시작
          </label>
          <input id={`${item.id}-start`} className="et-input et-input--sm" type="time" value={start} onChange={(event) => setStart(event.target.value)} />
        </div>
        <div className="et-field">
          <label className="et-label" htmlFor={`${item.id}-end`}>
            운영 종료
          </label>
          <input id={`${item.id}-end`} className="et-input et-input--sm" type="time" value={end} onChange={(event) => setEnd(event.target.value)} />
        </div>
      </div>
      <div className="et-insp__pair">
        <NumberField label="필요 운영진" unit="명" step={1} min={0} value={required} onCommit={(v) => setRequired(Math.round(v ?? 0))} />
        <NumberField label="배정 운영진" unit="명" step={1} min={0} value={assigned.length} onCommit={(v) => setStaff(Math.round(v ?? 0))} />
      </div>
      <div className="et-row">
        <Button variant="primary" size="sm" icon={<Save className="et-ico" />} onClick={apply}>
          운영 설정 적용
        </Button>
        {service && (
          <Button size="sm" icon={<RotateCcw className="et-ico" />} onClick={() => onCommands([{ op: "clear_service", id: item.id }], `${item.label} 운영 설정을 기본값으로 되돌렸습니다`)}>
            기본값으로
          </Button>
        )}
      </div>
      {item.type !== "reception" && item.type !== "rest_area" && demand && (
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
