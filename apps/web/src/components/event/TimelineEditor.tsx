"use client";

import { CalendarPlus, Plus, Trash2 } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { useToast } from "@/components/feedback/Toast";
import { Button, IconButton } from "@/components/ui/Button";
import { NumberField, SelectField, TextField } from "@/components/venue/Fields";
import { ApiError, api } from "@/lib/api";
import type { DemandPlan, EventOut, LayoutDoc } from "@/lib/api";
import { DESTINATION_TYPES } from "@/lib/catalog";

type Session = DemandPlan["programs"][number];
type BreakWindow = DemandPlan["breaks"][number];

// 처리 방식을 따로 정하지 않았을 때 개방형으로 동작하는 시설 유형(simulation_input 기본값과 같음)
const OPEN_BY_DEFAULT = new Set(["stage", "booth", "food", "photo_zone", "rest_area"]);
const KINDS = [
  ["keynote", "기조·발표"],
  ["performance", "공연"],
  ["workshop", "워크숍·체험"],
  ["draw", "추첨·경품"],
  ["ceremony", "개·폐막식"],
  ["other", "기타"],
] as const;
const GATHER_DEFAULT: Record<string, number> = { keynote: 15, performance: 20, workshop: 5, draw: 10, ceremony: 15, other: 10 };
const OVERFLOW = [
  ["stand", "주변에 서서 봄"],
  ["leave", "못 들어가고 다른 곳으로"],
] as const;

/** HH:MM 입력. 형식이 맞을 때만 저장합니다. */
function TimeField({ label, value, onCommit }: { label: string; value: string; onCommit: (value: string) => void }) {
  const id = useId();
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <div className="et-field">
      <label className="et-label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        type="time"
        className="et-input et-input--sm"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={() => /^\d{2}:\d{2}$/.test(text) && text !== value && onCommit(text)}
      />
    </div>
  );
}

const percent = (value: number) => Math.round(value * 100);

/**
 * 행사 타임라인(세션·점심/휴식) 편집기. 세션은 사전 집결부터 끝날 때까지 참석자를 붙잡고,
 * 정원을 넘으면 넘침 규칙을 따르며, 끝나면 일부가 먹거리·휴게로 갑니다(docs/05 B1).
 */
export function TimelineEditor({ demand, doc, event, onSave }: { demand: DemandPlan; doc: LayoutDoc; event?: EventOut; onSave: (next: DemandPlan) => void }) {
  const toast = useToast();
  const [loadingStarter, setLoadingStarter] = useState(false);
  // 세션은 참석자가 끝날 때까지 머무는 개방형 시설(무대, 휴게·체험 공간 등)에서만 엽니다. 줄 서는 부스는 제외합니다.
  const venues = (doc.objects ?? []).filter(
    (o) => DESTINATION_TYPES.has(o.type) && o.type !== "reception" && (o.service ? o.service.mode === "open" : OPEN_BY_DEFAULT.has(o.type)),
  );
  const sessions = demand.programs ?? [];
  const breaks = demand.breaks ?? [];
  const placeOptions = venues.map((o) => [o.id, o.label] as const);
  const setSession = (index: number, patch: Partial<Session>) => onSave({ ...demand, programs: sessions.map((s, i) => (i === index ? { ...s, ...patch } : s)) });
  const setBreak = (index: number, patch: Partial<BreakWindow>) => onSave({ ...demand, breaks: breaks.map((b, i) => (i === index ? { ...b, ...patch } : b)) });
  const stage = venues.find((o) => o.type === "stage") ?? venues[0];
  const start = demand.arrival.official_start;
  const empty = sessions.length === 0 && breaks.length === 0;
  const [starterFor, setStarterFor] = useState<string>();
  const eventType = event?.event_type;
  useEffect(() => {
    if (!eventType || !empty) return;
    let current = true;
    api.listEventTypes().then(types => {
      if (current) setStarterFor(types.find(t => t.id === eventType && t.has_starter)?.id);
    }).catch(() => { if (current) setStarterFor(undefined); });
    return () => { current = false; };
  }, [eventType, empty]);

  /** 행사 종류별 기본 일정(서버 템플릿)을 받아 첫 무대에 넣습니다. 비어 있을 때만 보여 덮어쓰지 않습니다. */
  async function addStarter() {
    if (!event || !stage || !empty || starterFor !== event.event_type) return;
    setLoadingStarter(true);
    try {
      const starter = await api.getStarterTimeline(event.id, stage.id);
      onSave({ ...demand, programs: starter.programs, breaks: starter.breaks });
      toast.success(`기본 일정 ${starter.programs.length}개 세션을 넣었습니다`, { sub: "시각·참석 비율을 행사에 맞게 고치세요." });
    } catch (caught) {
      toast.error(caught instanceof ApiError ? caught.message : "기본 일정을 불러오지 못했습니다.");
    } finally {
      setLoadingStarter(false);
    }
  }

  return (
    <div className="et-stack ev-timeline">
      <div className="et-label">세션</div>
      {sessions.length === 0 && <p className="et-caption et-muted">세션이 없습니다. 무대 공연, 발표, 추첨처럼 시각이 정해진 순서를 넣으면 그 전후의 몰림을 계산합니다.</p>}
      {empty && event && starterFor === event.event_type && stage && (
        <div>
          <Button size="sm" icon={<CalendarPlus className="et-ico" />} loading={loadingStarter} disabled={loadingStarter} onClick={() => void addStarter()}>
            행사 유형 기본 일정 넣기
          </Button>
          <p className="et-caption et-muted" style={{ margin: "4px 0 0" }}>
            {stage.label}에 행사 종류에 맞는 세션(개막·발표·공연 등)과 점심·휴식을 넣습니다. 넣은 뒤 고칠 수 있습니다.
          </p>
        </div>
      )}
      {sessions.map((session, index) => (
        <section key={`${session.object_id}-${index}`} className="ev-timeline__item">
          <div className="ev-timeline__head">
            <TextField label="세션 이름" inline value={session.title ?? ""} onCommit={(title) => setSession(index, { title })} />
            <IconButton size="sm" icon={<Trash2 className="et-ico" />} label="세션 빼기" onClick={() => onSave({ ...demand, programs: sessions.filter((_, i) => i !== index) })} />
          </div>
          <div className="ev-timeline__grid">
            <SelectField label="장소" value={session.object_id} options={placeOptions} onChange={(object_id) => setSession(index, { object_id })} />
            <SelectField label="유형" value={(session.kind ?? "performance") as (typeof KINDS)[number][0]} options={KINDS} onChange={(kind) => setSession(index, { kind })} />
            <TimeField label="시작" value={session.start} onCommit={(value) => setSession(index, { start: value })} />
            <TimeField label="종료" value={session.end} onCommit={(value) => setSession(index, { end: value })} />
            <NumberField label="참석 비율" unit="%" size="sm" min={0} step={5} value={percent(session.attendance)} onCommit={(v) => setSession(index, { attendance: Math.min(100, v ?? 0) / 100 })} />
            <NumberField
              label="사전 집결"
              unit="분 전"
              size="sm"
              min={0}
              step={5}
              placeholder={String(GATHER_DEFAULT[session.kind ?? "performance"])}
              value={session.gather_min ?? null}
              onCommit={(v) => setSession(index, { gather_min: v })}
            />
            <NumberField label="정원" unit="명" size="sm" min={1} step={10} placeholder="영역 수용" value={session.capacity ?? null} onCommit={(v) => setSession(index, { capacity: v == null ? null : Math.round(v) })} />
            <SelectField label="정원 초과 시" value={(session.overflow ?? "stand") as "stand" | "leave"} options={OVERFLOW} onChange={(overflow) => setSession(index, { overflow })} />
            <NumberField label="끝난 뒤 먹거리·휴게로" unit="%" size="sm" min={0} step={5} value={percent(session.after_food ?? 0)} onCommit={(v) => setSession(index, { after_food: Math.min(100, v ?? 0) / 100 })} />
          </div>
        </section>
      ))}
      {stage ? (
        <div>
          <Button
            size="sm"
            icon={<Plus className="et-ico" />}
            onClick={() =>
              onSave({
                ...demand,
                programs: [
                  ...sessions,
                  { object_id: stage.id, title: `세션 ${sessions.length + 1}`, kind: "performance", start, end: start, attendance: 0.4, source: "estimated", overflow: "stand", after_food: 0.2 },
                ],
              })
            }
          >
            세션 추가
          </Button>
        </div>
      ) : (
        <p className="et-caption et-muted">세션을 열 무대·체험 공간 같은 시설을 먼저 배치하세요.</p>
      )}

      <div className="et-label" style={{ marginTop: 8 }}>
        점심·휴식 시간
      </div>
      {breaks.length === 0 && <p className="et-caption et-muted">점심·휴식 시간을 넣으면 그 시간에 먹거리·휴게 시설로 몰리는 수요를 계산합니다.</p>}
      {breaks.map((window, index) => (
        <section key={`${window.label}-${index}`} className="ev-timeline__item">
          <div className="ev-timeline__head">
            <TextField label="이름" inline value={window.label ?? "점심"} onCommit={(label) => setBreak(index, { label })} />
            <IconButton size="sm" icon={<Trash2 className="et-ico" />} label="휴식 시간 빼기" onClick={() => onSave({ ...demand, breaks: breaks.filter((_, i) => i !== index) })} />
          </div>
          <div className="ev-timeline__grid">
            <TimeField label="시작" value={window.start} onCommit={(value) => setBreak(index, { start: value })} />
            <TimeField label="종료" value={window.end} onCommit={(value) => setBreak(index, { end: value })} />
            <NumberField label="먹거리·휴게로 가는 비율" unit="%" size="sm" min={0} step={5} value={percent(window.share)} onCommit={(v) => setBreak(index, { share: Math.min(100, v ?? 0) / 100 })} />
          </div>
        </section>
      ))}
      <div>
        <Button size="sm" icon={<Plus className="et-ico" />} onClick={() => onSave({ ...demand, breaks: [...breaks, { label: "점심", start: "12:00", end: "13:00", share: 0.5, source: "estimated" }] })}>
          점심·휴식 추가
        </Button>
      </div>
      <p className="et-caption et-muted">사전 집결 기본값: 기조·발표·개막 15분, 공연 20분, 추첨 10분, 워크숍 5분 전. 모두 현장 관찰 전 가정값입니다.</p>
    </div>
  );
}
