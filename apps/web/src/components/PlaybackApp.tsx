"use client";

import {
  Activity,
  Armchair,
  ArrowLeft,
  Bell,
  Box,
  CircleAlert,
  Clock,
  Crosshair,
  DoorOpen,
  Film,
  Footprints,
  Home,
  Layers,
  LogOut,
  Map as MapIcon,
  MapPin,
  Minus,
  MousePointer2,
  SlidersHorizontal,
  Plus,
  Radio,
  Sparkles,
  Tag,
  UserCheck,
  Users,
  Wine,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { memo, useCallback, useEffect, useImperativeHandle, useMemo, useId, useRef, useState, type ComponentProps, type Ref } from "react";
import VenueCanvas, { objectFootprint, polygonCenter } from "@/components/VenueCanvas";
import type {
  CameraGoal,
  HoverTarget,
  LiveHudSnapshot,
  PlaybackClock,
  RenderPerfStats,
  SelectionTarget,
  ViewMode,
} from "@/components/VenueCanvas";
import { CatalogIcon } from "@/components/event/CatalogIcon";
import { Button, cx } from "@/components/ui/Button";
import { CanvasOverlay, DensityLegend, PlaybackBar } from "@/components/ui/Canvas";
import { DensityBadge, densityLevel } from "@/components/ui/Data";
import { Disclaimer, EmptyState, PageSkeleton } from "@/components/ui/Notice";
import { SegmentedToggle } from "@/components/ui/Toggle";
import { fmtDuration, fmtNum, fmtPercent } from "@/lib/format";
import { DensityField, STATE_META, Trajectory, formatClock } from "@/lib/playback";
import { eventScenes, type EventScene } from "@/lib/eventScenes";
import type { AgentJourney, AgentSample, Manifest, SceneObject, StationSummary } from "@/lib/playback";
import {
  EventBehaviorIndex,
  HOLDING_LABEL,
  type AgentLiveState,
  type StationLiveActivity,
  type TimelineEvent,
} from "@/lib/simEvents";

import "./playback-controls.css";

const SPEEDS = [1, 5, 15, 30, 60, 120];
const LEGEND_ORDER = ["walking", "deciding", "to_service", "queued", "in_service", "lingering",
  "to_seat", "seated", "standing", "circulating", "talking", "exiting"];
const SEEK_STEP_S = 60;

const SPRING_PANEL = { type: "spring" as const, stiffness: 390, damping: 30, mass: 0.85 };
const SPRING_POP = { type: "spring" as const, stiffness: 500, damping: 32, mass: 0.7 };

type SiteStop = {
  id: string;
  kind: "home" | "object" | "zone";
  label: string;
  sub: string;
  target: [number, number];
  distance: number;
  objectId?: string;
};

type CursorOverlay = { x: number; y: number; clicking?: boolean } | null;

type DirectorPose = {
  simSeconds: number;
  cameraTarget?: [number, number];
  cameraDistance?: number;
  selected?: SelectionTarget;
  showDensity?: boolean;
  showLabels?: boolean;
  showCeiling?: boolean;
  dropdownOpen?: boolean;
  fleetTab?: "all" | "queue" | "open";
  cursor?: CursorOverlay;
};

declare global {
  interface Window {
    __EDT_DIRECTOR__?: {
      ready: boolean;
      waitReady: () => Promise<void>;
      getInfo: () => {
        duration: number;
        nAgents: number;
        bounds: [number, number, number, number];
        peakTimeS: number;
        clockStart: string;
        stops: SiteStop[];
        timelineEvents: TimelineEvent[];
        objects: { id: string; label: string; type: string; center: [number, number] }[];
        findActiveAgent: (seconds: number, preferredState?: string) => number | null;
        sampleAgentPos: (index: number, seconds: number) => [number, number] | null;
      };
      setFrame: (pose: DirectorPose) => Promise<void>;
    };
  }
}

function hhmm(start: string, seconds: number): string {
  return formatClock(start, seconds).slice(0, 5);
}

const JOURNEY_STEPS = [
  { id: "enter", label: "입장", icon: DoorOpen },
  { id: "move", label: "이동·탐색", icon: Footprints },
  { id: "queue", label: "대기 줄", icon: Clock },
  { id: "service", label: "체험·이용", icon: Sparkles },
  { id: "exit", label: "퇴장", icon: LogOut },
] as const;

const EVENT_STEPS = [
  { id: "enter", label: "입장", icon: DoorOpen },
  { id: "queue", label: "접수", icon: Clock },
  { id: "move", label: "자리 이동", icon: Footprints },
  { id: "service", label: "본행사", icon: Armchair },
  { id: "exit", label: "퇴장", icon: LogOut },
] as const;

function eventStep(state: string, visited: Set<string>) {
  if (state === "exiting" || state === "gone") return 4;
  if (["seated", "standing", "talking", "circulating"].includes(state)
      || visited.has("seated") || visited.has("standing")) return 3;
  if (state === "to_seat" || (state === "walking" && visited.has("in_service"))) return 2;
  if (["queued", "to_service", "in_service"].includes(state)) return 1;
  return 0;
}

function stepStateOf(
  stepId: (typeof JOURNEY_STEPS)[number]["id"],
  currentState: string,
  visited: Set<string>,
): "done" | "active" | "todo" {
  const order = ["enter", "move", "queue", "service", "exit"];
  const activeStep =
    currentState === "exiting" || currentState === "gone"
      ? "exit"
      : currentState === "in_service" || currentState === "lingering"
        ? "service"
        : currentState === "queued"
          ? "queue"
          : currentState === "walking" || currentState === "deciding" || currentState === "to_service"
            ? "move"
            : "enter";
  if (stepId === activeStep) return "active";
  if (stepId === "enter" && currentState !== "outside") return "done";
  if (stepId === "queue" && visited.has("queued")) return "done";
  if (stepId === "service" && (visited.has("in_service") || visited.has("lingering"))) return "done";
  return order.indexOf(stepId) < order.indexOf(activeStep) ? "done" : "todo";
}

const KpiCards = memo(function KpiCards({ summary, inside, entered, exited, nowPeak, queuedNow, inServiceNow }: {
  summary: Manifest["summary"]; inside: number; entered: number; exited: number; nowPeak: number | null; queuedNow: number; inServiceNow: number;
}) {
  return (
    <div className="sim-kpis">
      <div className="sim-kpi">
        <span className="sim-kpi__ico">
          <Users className="et-ico et-ico--sm" aria-hidden="true" />
        </span>
        <div>
          <div className="sim-kpi__label">장내 현재 인원</div>
          <div className="sim-kpi__val et-num">
            {inside}
            <small> / {summary.participants}명</small>
          </div>
          <div className="sim-kpi__sub et-num">누적 입장 {entered}명 · 퇴장 {exited}명</div>
        </div>
      </div>

      <div className="sim-kpi">
        <span className={cx("sim-kpi__ico", nowPeak != null && nowPeak >= 1.6 && "sim-kpi__ico--amber")}>
          <Activity className="et-ico et-ico--sm" aria-hidden="true" />
        </span>
        <div>
          <div className="sim-kpi__label">{nowPeak != null ? "실시간 최고 밀도" : "전체 실행 최고 밀도"}</div>
          <div className="sim-kpi__val et-num">
            {nowPeak != null ? fmtNum(nowPeak, 2) : summary.peak_density_pm2 != null ? fmtNum(summary.peak_density_pm2, 2) : "–"}
            <small> 명/㎡</small>
          </div>
          <div className="sim-kpi__sub">
            {nowPeak == null ? "시간별 밀도 자료 없음" : nowPeak > 0 ? <DensityBadge level={densityLevel(nowPeak)} /> : "여유로운 흐름"}
          </div>
        </div>
      </div>

      <div className="sim-kpi">
        <span className={cx("sim-kpi__ico", queuedNow >= 3 && "sim-kpi__ico--amber")}>
          <Clock className="et-ico et-ico--sm" aria-hidden="true" />
        </span>
        <div>
          <div className="sim-kpi__label">대기 · 체험 현황</div>
          <div className="sim-kpi__val et-num">
            {queuedNow}
            <small>명 대기</small>
          </div>
          <div className="sim-kpi__sub et-num">
            체험·체류 {inServiceNow}명 · 평균 대기 {summary.wait_mean_s != null ? fmtDuration(summary.wait_mean_s) : "–"}
          </div>
        </div>
      </div>
    </div>
  );
});

function PerformanceBadge({ ref }: { ref: Ref<(stats: RenderPerfStats) => void> }) {
  const [stats, setStats] = useState<RenderPerfStats | null>(null);
  useImperativeHandle(ref, () => setStats, []);
  return stats && <div className="sim-perf-pill et-num" title="현재 기기의 초당 프레임 수와 드로우콜">
    <span className={cx("sim-perf-dot", stats.fps >= 60 ? "is-good" : "is-warn")} />
    {stats.fps} FPS · {stats.drawCalls} calls · Ink &amp; Wash
  </div>;
}

function PlaybackTimeline({ ref, clockStart, duration, scenes, onScene, ...controls }: Omit<ComponentProps<typeof PlaybackBar>, "time" | "end" | "progress" | "ticks"> & {
  ref: Ref<(seconds: number) => void>; clockStart: string; duration: number;
  scenes: EventScene[]; onScene: (scene: EventScene) => void;
}) {
  const [seconds, setSeconds] = useState(0);
  useImperativeHandle(ref, () => setSeconds, []);
  const ticks = useMemo(() => Array.from({ length: 5 }, (_, i) => hhmm(clockStart, duration * i / 4)), [clockStart, duration]);
  const active = scenes.findLast(s => seconds >= s.second);
  return <>
    {scenes.length > 0 && <nav className="replay-scenes" data-mixed={scenes.some(s => s.members || s.focus?.solo)} aria-label="행사 장면">
      {scenes.map(scene => <button type="button" key={scene.label} onClick={() => onScene(scene)}
        aria-current={scene === active ? "step" : undefined}
        title={formatClock(clockStart, scene.second)}>{scene.label}</button>)}
    </nav>}
    <PlaybackBar {...controls} time={hhmm(clockStart, seconds)} end={hhmm(clockStart, duration)}
      progress={duration > 0 ? seconds / duration : 0} ticks={ticks} />
  </>;
}

function stationPanelChanged(previous: Record<string, StationLiveActivity>, next: Record<string, StationLiveActivity>,
  selectedId: string | null, hoveredId: string | null) {
  const ids = Object.keys(next);
  return ids.length !== Object.keys(previous).length || ids.some(id => {
    const a = previous[id], b = next[id];
    if (!a || a.activeCount !== b.activeCount || a.queuedCount !== b.queuedCount || a.alert !== b.alert || a.tag !== b.tag) return true;
    return (id === selectedId || id === hoveredId)
      && (Math.round(a.progress * 100) !== Math.round(b.progress * 100) || (a.progress > 0) !== (b.progress > 0));
  });
}

const EventFeedItems = memo(function EventFeedItems({ events, reached, current, jump }: {
  events: TimelineEvent[]; reached: number; current?: string; jump: (event: TimelineEvent) => void;
}) {
  return events.map((event, index) => <button key={event.id} type="button"
    className={cx("sim-ev", `is-${event.severity}`, index < reached && "is-reached", current === event.id && "is-current")}
    onClick={() => jump(event)}>
    <span className="sim-ev__clock et-num">{event.clock}</span>
    <span className="sim-ev__body"><strong>{event.title}</strong><small>{event.detail}</small></span>
  </button>);
});

const FacilityRow = memo(function FacilityRow({ id, facility, active, queued, alert, selected, choose }: {
  id: string; facility: StationSummary; active: number; queued: number; alert: boolean; selected: boolean;
  choose: (target: SelectionTarget) => void;
}) {
  const dot = alert ? "is-amber" : active + queued > 0 ? "is-blue" : facility.queue_peak >= 5 ? "is-ochre" : "is-muted";
  return <tr className={cx("sim-fleet__row", selected && "is-selected")}>
    <td><button className="replay-facility" type="button" onClick={() => choose({ kind: "object", id })}>
      <span className={cx("sim-dot", dot)} aria-hidden="true" />{facility.label}
    </button></td>
    <td className="n et-num">{queued > 0 ? <span className="sim-amber-txt">{active}+{queued}</span> : `${active}명`}</td>
    <td className="n et-num">{facility.served}명</td>
    <td className="n et-num">{facility.wait_mean_s == null ? "–" : fmtDuration(facility.wait_mean_s)}</td>
  </tr>;
});

const ParticipantCounts = memo(function ParticipantCounts({ values, names }: { values: number[]; names: string[] }) {
  const max = Math.max(1, ...LEGEND_ORDER.map(name => values[names.indexOf(name)] ?? 0));
  return <ul className="sim-states__list">{LEGEND_ORDER.filter(name => names.includes(name)).map(name => {
    const value = values[names.indexOf(name)] ?? 0;
    const { hex, label } = STATE_META[name];
    return <li key={name}>
      <span className="pb-dot" style={{ background: hex }} aria-hidden="true" /><span>{label}</span>
      <strong className="et-num">{value}명</strong>
      <span className="sim-bar" aria-hidden="true"><i style={{ width: `${value / max * 100}%`, background: hex }} /></span>
    </li>;
  })}</ul>;
});

function Player({ joinusFurniture, onClose, manifest, runUrl, title, backHref, tourObjectIds }: { joinusFurniture?:React.ReactNode; manifest: Manifest; runUrl: string; title: string; onClose?:()=>void; backHref?: string; tourObjectIds?: string[] }) {
  const trajectory = useMemo(() => new Trajectory(manifest, runUrl), [manifest, runUrl]);
  const scenes = useMemo(() => manifest.event ? eventScenes(manifest.event) : [], [manifest.event]);
  const [eventIndex, setEventIndex] = useState<EventBehaviorIndex>(() => new EventBehaviorIndex(manifest, trajectory));
  const [density, setDensity] = useState<DensityField | null>(null);
  const [densityLoaded, setDensityLoaded] = useState(!manifest.density);
  const [showDensity, setShowDensity] = useState(false);
  const [showMiniPins, setShowMiniPins] = useState(false);
  const [showCeiling, setShowCeiling] = useState(false);
  const [showRoomProps, setShowRoomProps] = useState(false);
  const perfBadge = useRef<((stats: RenderPerfStats) => void) | null>(null);
  const reportPerf = useCallback((stats: RenderPerfStats) => perfBadge.current?.(stats), []);
  const [bakedMeta, setBakedMeta] = useState({ hasBaked: Boolean(manifest.bundle_slug), hasRoomProps: false });

  const menuGroup = useId();
  const menuBar = useRef<HTMLElement>(null);
  const places = useRef<HTMLDetailsElement>(null);
  const viewTools = useRef<HTMLDetailsElement>(null);
  const operations = useRef<HTMLDetailsElement>(null);
  const help = useRef<HTMLDetailsElement>(null);
  const [explored, setExplored] = useState(false);
  const closeMenus = useCallback(() => {
    const open = menuBar.current?.querySelector<HTMLDetailsElement>(".replay-menu[open]");
    if (!open) return false;
    if (open.contains(document.activeElement)) open.querySelector("summary")?.focus();
    open.open = false;
    return true;
  }, []);
  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Element && !menuBar.current?.contains(event.target)) closeMenus();
    };
    document.addEventListener("pointerdown", dismiss, true);
    return () => document.removeEventListener("pointerdown", dismiss, true);
  }, [closeMenus]);
  const [feedOpen, setFeedOpen] = useState(true);
  const [fleetOpen, setFleetOpen] = useState(false);
  const [fleetTab, setFleetTab] = useState<"all" | "queue" | "open">("all");
  const [activeStopId, setActiveStopId] = useState("home");
  const [selected, setSelected] = useState<SelectionTarget>(null);
  const [hovered, setHovered] = useState<HoverTarget>(null);
  const [followAgent, setFollowAgent] = useState(false);
  const [autoTour, setAutoTour] = useState(false);
  const [directorMode, setDirectorMode] = useState(false);
  const [cursor, setCursor] = useState<CursorOverlay>(null);
  const [cancelGlideSeq, setCancelGlideSeq] = useState(0);

  const waitReadyPromise = useMemo(() => trajectory.preloadAll(), [trajectory]);
  useEffect(() => {
    let active = true;
    void waitReadyPromise.then(() => {
      if (active) setEventIndex(new EventBehaviorIndex(manifest, trajectory));
    });
    return () => {
      active = false;
    };
  }, [waitReadyPromise, manifest, trajectory]);

  const bounds = manifest.scene.bounds;
  const venueCenter: [number, number] = useMemo(
    () => [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2],
    [bounds],
  );
  const venueSpan = useMemo(() => Math.max(bounds[2] - bounds[0], bounds[3] - bounds[1]) + 3, [bounds]);
  const [homeDist, setHomeDist] = useState(venueSpan);

  const [cameraGoal, setCameraGoal] = useState<CameraGoal | null>(null);
  const cameraSeq = useRef(0);

  const glideTo = useCallback((target: [number, number], distance: number, instant = false) => {
    cameraSeq.current += 1;
    setCameraGoal({ kind: "focus", target, distance, instant, seq: cameraSeq.current });
  }, []);

  const cancelActiveGlide = useCallback(() => {
    setCancelGlideSeq((v) => v + 1);
  }, []);

  const stops = useMemo<SiteStop[]>(() => {
    const list: SiteStop[] = [
      { id: "home", kind: "home", label: "전체 공간 보기", sub: `${manifest.summary.participants}명 · 전체 조망`, target: venueCenter, distance: homeDist },
    ];
    for (const obj of manifest.scene.objects) {
      const fp = objectFootprint(obj);
      const station = manifest.summary.stations[obj.id];
      list.push({
        id: `obj:${obj.id}`,
        kind: "object",
        label: obj.label,
        sub: station ? `이용 ${station.served}명 · 최대 줄 ${station.queue_peak}명` : obj.type,
        target: fp.center as [number, number],
        distance: Math.max(8.5, Math.min(14, Math.max(fp.size[0], fp.size[1]) * 3.1)),
        objectId: obj.id,
      });
    }
    for (const z of manifest.scene.zones ?? []) {
      const center = polygonCenter({ exterior: z.points, holes: [] });
      list.push({
        id: `zone:${z.id}`,
        kind: "zone",
        label: z.label,
        sub: "혼잡 관찰 구역",
        target: center,
        distance: Math.max(11, venueSpan * 0.56),
      });
    }
    return list;
  }, [manifest, venueCenter, homeDist, venueSpan]);

  const clock = useRef<PlaybackClock>({ seconds: 0, playing: true, speed: 30 });
  const counts = useRef(new Uint16Array(manifest.state_names.length));
  const [view, setView] = useState<ViewMode>("perspective");
  const timelineTime = useRef<((seconds: number) => void) | null>(null);
  const [reached, setReached] = useState(0);
  const [recentEvent, setRecentEvent] = useState<TimelineEvent | null>(null);
  const [densityFrame, setDensityFrame] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(30);
  const [liveCounts, setLiveCounts] = useState<number[]>(() => Array.from(counts.current));
  const [liveStations, setLiveStations] = useState<Record<string, StationLiveActivity>>({});
  const latestStations = useRef(liveStations);
  const selectedStationId = selected?.kind === "object" ? selected.id : null;
  const hoveredStationId = hovered?.kind === "object" ? hovered.id : null;
  const [selectedAgentLive, setSelectedAgentLive] = useState<AgentLiveState | null>(null);
  const [hoveredAgentLive, setHoveredAgentLive] = useState<AgentLiveState | null>(null);
  const [djActive, setDjActive] = useState(false);
  const [selectedSample, setSelectedSample] = useState<AgentSample | null>(null);
  const [selectedJourney, setSelectedJourney] = useState<AgentJourney | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("director") === "1") {
      setDirectorMode(true);
      clock.current.playing = false;
      clock.current.manual = true;
      setPlaying(false);
    }
  }, []);

  useEffect(() => {
    const meta = manifest.density;
    if (!meta) return;
    let active = true;
    fetch(`${runUrl}/${meta.file}`)
      .then((response) => {
        if (!response.ok) throw new Error(String(response.status));
        return response.arrayBuffer();
      })
      .then((buffer) => {
        if (!active) return;
        setDensity(new DensityField(meta, new Uint8Array(buffer)));
        setDensityLoaded(true);
      })
      .catch((error: unknown) => {
        console.error(error);
        if (active) setDensityLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [manifest, runUrl]);

  const refreshSelectedAgent = useCallback(
    (sel: SelectionTarget, nowS: number) => {
      if (sel?.kind !== "agent") {
        setSelectedSample(null);
        setSelectedJourney(null);
        return;
      }
      setSelectedSample(trajectory.sampleAgent(sel.index, nowS));
      setSelectedJourney(trajectory.extractJourney(sel.index, nowS, 240, 240, 2));
    },
    [trajectory],
  );

  const displayTime = useCallback((seconds: number) => {
    timelineTime.current?.(seconds);
    setDensityFrame(density?.frameIndex(seconds) ?? 0);
    const events = eventIndex.timelineEvents;
    const future = events.findIndex(event => event.timeS > seconds);
    const passed = future < 0 ? events.length : future;
    const last = events[passed - 1];
    setReached(passed);
    setRecentEvent(last && seconds - last.timeS <= 300 ? last : null);
  }, [density, eventIndex]);

  useEffect(() => { displayTime(clock.current.seconds); }, [displayTime]);

  useEffect(() => {
    setLiveStations(latestStations.current);
  }, [selectedStationId, hoveredStationId]);

  const handleLiveSnapshot = useCallback((snap: LiveHudSnapshot) => {
    displayTime(snap.seconds);
    setPlaying(snap.playing);
    setLiveCounts(before => before.length === snap.counts.length && before.every((value, i) => value === snap.counts[i]) ? before : snap.counts);
    latestStations.current = snap.stations;
    setLiveStations(before => stationPanelChanged(before, snap.stations, selectedStationId, hoveredStationId) ? snap.stations : before);
    setSelectedAgentLive(snap.selectedAgentLive);
    setHoveredAgentLive(snap.hoveredAgentLive);
    setDjActive(snap.djActive);
    if (selected?.kind === "agent") refreshSelectedAgent(selected, snap.seconds);
  }, [displayTime, selected, selectedStationId, hoveredStationId, refreshSelectedAgent]);

  useEffect(() => {
    if (selected?.kind !== "agent") {
      setSelectedSample(null);
      setSelectedJourney(null);
      return;
    }
    refreshSelectedAgent(selected, clock.current.seconds);
  }, [selected, refreshSelectedAgent]);

  const duration = trajectory.durationSeconds;

  const togglePlaying = useCallback(() => {
    if (!clock.current.playing && clock.current.seconds >= duration) clock.current.seconds = 0;
    clock.current.playing = !clock.current.playing;
    setPlaying(clock.current.playing);
    if (!clock.current.playing) cancelActiveGlide();
  }, [duration, cancelActiveGlide]);

  const seek = useCallback(
    (value: number, keepCamera = false) => {
      const next = Math.max(0, Math.min(duration, value));
      clock.current.seconds = next;
      displayTime(next);
      if (!keepCamera) cancelActiveGlide();
      refreshSelectedAgent(selected, next);
    },
    [duration, selected, refreshSelectedAgent, cancelActiveGlide, displayTime],
  );

  function showScene({ second, focus, members }: EventScene) {
    closeMenus();
    setExplored(true);
    setAutoTour(false);
    setFollowAgent(false);
    setHovered(null);
    setSelected(null);
    seek(second);
    // Watch a conversation at normal speed, even when the overview was accelerated.
    const rate = focus || members ? 1 : 5;
    setSpeed(rate);
    clock.current.speed = rate;
    const subjects = members ?? (focus ? [focus.agent, focus.partner] : []);
    const people = subjects.flatMap(id => {
      const person = id != null ? trajectory.sampleAgent(id, second) : null;
      return person?.visible ? [person] : [];
    });
    if (people.length) {
      const x = people.reduce((total, p) => total + p.x, 0) / people.length;
      const y = people.reduce((total, p) => total + p.y, 0) / people.length;
      const span = Math.max(...people.map(p => Math.hypot(p.x - x, p.y - y)));
      const distance = focus?.solo ? 8 : Math.max(4.8, 3.6 + 2.8 * span);
      // Keep the outer group members clear of the controls in portrait view.
      const margin = members ? Math.max(1, window.innerHeight / window.innerWidth * .58) : 1;
      glideTo([x, y], distance * margin, true);
    } else {
      setCameraGoal({ kind: "home", seq: ++cameraSeq.current });
    }
  }

  const pickStop = useCallback(
    (stop: SiteStop, manual = true) => {
      setActiveStopId(stop.id);
      if (manual) {
        closeMenus();
        setAutoTour(false);
        setExplored(true);
      }
      setFollowAgent(false);
      setHovered(null);
      if (manual && stop.objectId) setSelected({ kind: "object", id: stop.objectId });
      else setSelected(null);
      if (stop.kind === "home") setCameraGoal({ kind: "home", seq: ++cameraSeq.current });
      else glideTo(stop.target, stop.distance);
    },
    [glideTo, closeMenus],
  );

  const handleSelect = useCallback(
    (target: SelectionTarget) => {
      closeMenus();
      setAutoTour(false);
      if (target) setExplored(true);
      setSelected(target);
      setHovered(null);
      if (target?.kind === "object") {
        const stop = stops.find((s) => s.objectId === target.id);
        if (stop) {
          setActiveStopId(stop.id);
          setFollowAgent(false);
          glideTo(stop.target, stop.distance);
        }
      } else if (target?.kind === "agent") {
        cancelActiveGlide();
        setFollowAgent(true);
        refreshSelectedAgent(target, clock.current.seconds);
      } else {
        setFollowAgent(false);
      }
    },
    [stops, glideTo, refreshSelectedAgent, cancelActiveGlide, closeMenus],
  );

  const handleUserOrbitStart = useCallback(() => {
    setExplored(true);
    setFollowAgent(false);
    setAutoTour(false);
  }, []);

  const jumpToEvent = useCallback(
    (ev: TimelineEvent) => {
      closeMenus();
      setExplored(true);
      setAutoTour(false);
      seek(ev.timeS, true);
      if (ev.stationId) {
        const stop = stops.find((s) => s.objectId === ev.stationId);
        if (stop) {
          setActiveStopId(stop.id);
          setSelected({ kind: "object", id: ev.stationId });
          setFollowAgent(false);
          glideTo(stop.target, stop.distance);
        }
      }
    },
    [seek, stops, glideTo, closeMenus],
  );

  const findActiveAgent = useCallback(
    (atSeconds: number, preferredState?: string): number | null => {
      const xy = new Float32Array(manifest.n_agents * 2);
      const st = new Uint8Array(manifest.n_agents);
      if (!trajectory.sample(atSeconds, xy, st)) return null;
      const prefIdx = preferredState ? manifest.state_names.indexOf(preferredState) : -1;
      let fallback: number | null = null;
      for (let i = 0; i < manifest.n_agents; i++) {
        const name = manifest.state_names[st[i]] ?? "outside";
        if (!STATE_META[name]?.visible || Number.isNaN(xy[i * 2])) continue;
        if (prefIdx >= 0 && st[i] === prefIdx) return i;
        if (fallback === null) fallback = i;
      }
      return fallback;
    },
    [manifest, trajectory],
  );

  const focusNextActiveAgent = useCallback(
    (preferredState?: string) => {
      const currentIdx = selected?.kind === "agent" ? selected.index : -1;
      const xy = new Float32Array(manifest.n_agents * 2);
      const st = new Uint8Array(manifest.n_agents);
      if (!trajectory.sample(clock.current.seconds, xy, st)) return;
      const prefIdx = preferredState ? manifest.state_names.indexOf(preferredState) : -1;
      let firstVisible: number | null = null;
      for (let offset = 1; offset <= manifest.n_agents; offset++) {
        const i = (currentIdx + offset) % manifest.n_agents;
        const name = manifest.state_names[st[i]] ?? "outside";
        if (!STATE_META[name]?.visible || Number.isNaN(xy[i * 2])) continue;
        if (firstVisible === null) firstVisible = i;
        if (prefIdx < 0 || st[i] === prefIdx) {
          handleSelect({ kind: "agent", index: i });
          return;
        }
      }
      if (firstVisible !== null) handleSelect({ kind: "agent", index: firstVisible });
    },
    [selected, manifest, trajectory, handleSelect],
  );

  useEffect(() => {
    if (!autoTour || directorMode) return;
    const orderedStops: SiteStop[] = [];
    for (const id of manifest.tour_object_ids ?? tourObjectIds ?? []) {
      const found = stops.find((s) => s.objectId === id);
      if (found) orderedStops.push(found);
    }
    const tourList = orderedStops.length > 0 ? [stops[0], ...orderedStops] : stops.slice(0, 6);
    let step = 0;
    const runStep = () => {
      pickStop(tourList[step], false);
      step = (step + 1) % tourList.length;
    };
    runStep();
    const id = window.setInterval(runStep, 4200);
    return () => window.clearInterval(id);
  }, [autoTour, directorMode, stops, pickStop, manifest.tour_object_ids, tourObjectIds]);

  useEffect(() => {
    const api = {
      ready: densityLoaded,
      waitReady: async () => {
        await waitReadyPromise;
        while (!densityLoaded && manifest.density) {
          await new Promise((r) => setTimeout(r, 40));
        }
      },
      getInfo: () => ({
        duration,
        nAgents: manifest.n_agents,
        bounds,
        peakTimeS: manifest.summary.peak_density_time_s ?? Math.round(duration * 0.45),
        clockStart: manifest.clock_start,
        stops,
        timelineEvents: eventIndex.timelineEvents,
        objects: manifest.scene.objects.map((o) => ({
          id: o.id,
          label: o.label,
          type: o.type,
          center: objectFootprint(o).center as [number, number],
        })),
        findActiveAgent,
        sampleAgentPos: (index: number, sec: number): [number, number] | null => {
          const s = trajectory.sampleAgent(index, sec);
          return s && s.visible && !Number.isNaN(s.x) ? [s.x, s.y] : null;
        },
      }),
      setFrame: async (pose: DirectorPose) => {
        clock.current.manual = true;
        clock.current.playing = false;
        clock.current.seconds = pose.simSeconds;
        await trajectory.ensureReady(pose.simSeconds);
        displayTime(pose.simSeconds);
        if (pose.showDensity !== undefined) setShowDensity(pose.showDensity);
        if (pose.showLabels !== undefined) setShowMiniPins(pose.showLabels);
        if (pose.showCeiling !== undefined) setShowCeiling(pose.showCeiling);
        if (pose.dropdownOpen !== undefined && places.current) places.current.open = pose.dropdownOpen;
        if (pose.fleetTab !== undefined) {
          setFleetTab(pose.fleetTab);
          setFleetOpen(true);
          if (operations.current) operations.current.open = true;
        }
        if (pose.cursor !== undefined) setCursor(pose.cursor);
        if (pose.selected !== undefined) {
          setSelected(pose.selected);
          setFollowAgent(false);
          refreshSelectedAgent(pose.selected, pose.simSeconds);
        }
        if (pose.cameraTarget && pose.cameraDistance !== undefined) {
          glideTo(pose.cameraTarget, pose.cameraDistance, true);
        }
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      },
    };
    window.__EDT_DIRECTOR__ = api;
    return () => {
      delete window.__EDT_DIRECTOR__;
    };
  }, [
    densityLoaded,
    waitReadyPromise,
    manifest,
    duration,
    bounds,
    stops,
    eventIndex,
    findActiveAgent,
    trajectory,
    refreshSelectedAgent,
    glideTo,
    displayTime,
  ]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
      if (event.key === "Escape") {
        if (!closeMenus()) {
          setSelected(null);
          setFollowAgent(false);
          setAutoTour(false);
        }
        return;
      }
      if (event.target instanceof Element && event.target.closest("input, select, textarea, button, a, summary, [contenteditable]")) return;
      if (event.key === " ") {
        event.preventDefault();
        if (!event.repeat) togglePlaying();
      } else if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
        event.preventDefault();
        seek(clock.current.seconds + (event.key === "ArrowRight" ? SEEK_STEP_S : -SEEK_STEP_S));
      } else if (event.key.toLowerCase() === "h") {
        pickStop(stops[0]);
      } else if (event.key === "?" && viewTools.current && help.current) {
        viewTools.current.open = true;
        help.current.open = true;
        help.current.querySelector("summary")?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [togglePlaying, seek, pickStop, stops, closeMenus]);

  const summary = manifest.summary;
  const inside = liveCounts.reduce((sum, value, i) => (STATE_META[manifest.state_names[i]]?.visible ? sum + value : sum), 0);
  const entered = manifest.state_names.reduce((sum, name, i) => (name === "outside" ? sum : sum + (liveCounts[i] ?? 0)), 0);
  const queuedNow = liveCounts[manifest.state_names.indexOf("queued")] ?? 0;
  const inServiceNow =
    (liveCounts[manifest.state_names.indexOf("in_service")] ?? 0) +
    (liveCounts[manifest.state_names.indexOf("lingering")] ?? 0);
  const nowPeak = useMemo(() => density?.frameMax(densityFrame) ?? null, [density, densityFrame]);
  const peakAt = summary.peak_density_time_s != null && duration > 0 ? Math.min(1, summary.peak_density_time_s / duration) : null;

  const selectedObject: SceneObject | null =
    selected?.kind === "object" ? manifest.scene.objects.find((o) => o.id === selected.id) ?? null : null;
  const selectedStation = selectedObject ? summary.stations[selectedObject.id] ?? null : null;
  const selectedStationLive = selectedObject ? liveStations[selectedObject.id] ?? null : null;

  const stationRows = useMemo(() => {
    const entries = Object.entries(summary.stations);
    if (fleetTab === "queue") return entries.filter(([, s]) => s.kind !== "open");
    if (fleetTab === "open") return entries.filter(([, s]) => s.kind === "open");
    return entries;
  }, [summary.stations, fleetTab]);

  const activeStop = stops.find((s) => s.id === activeStopId) ?? stops[0];

  const zoomBy = (factor: number) => {
    setExplored(true);
    setFollowAgent(false);
    setAutoTour(false);
    setCameraGoal({ kind: "zoom", factor, seq: ++cameraSeq.current });
  };

  const hoveredStationObj = hovered?.kind === "object" ? manifest.scene.objects.find((o) => o.id === hovered.id) ?? null : null;
  const hoveredStationAct = hovered?.kind === "object" ? liveStations[hovered.id] ?? null : null;
  const hoveredStationSummary = hovered?.kind === "object" ? summary.stations[hovered.id] ?? null : null;

  const tooltipPos = useMemo(() => {
    if (!hovered) return null;
    const vw = typeof window !== "undefined" ? window.innerWidth : 1440;
    const vh = typeof window !== "undefined" ? window.innerHeight : 900;
    return {
      left: Math.min(vw - 264, Math.max(12, hovered.x + 18)),
      top: Math.min(vh - 170, Math.max(66, hovered.y - 12)),
    };
  }, [hovered]);

  const detailKey = selected
    ? selected.kind === "agent"
      ? `agent:${selected.index}`
      : `object:${selected.id}`
    : "overview";

  return (
    <div className={cx("pb-shell sim-shell sim-paper replay-game", directorMode && "is-director")}>
      <header className="sim-topbar replay-topbar" ref={menuBar}>
        <div className="sim-topbar__left">
          {backHref ? (
            <a href={backHref} className="sim-icon-btn" aria-label="결과로">
              <ArrowLeft className="et-ico" aria-hidden="true" />
            </a>
          ) : (
            <button type="button" className="sim-icon-btn" aria-label="뒤로" onClick={onClose??(()=>window.history.back())}>
              <ArrowLeft className="et-ico" aria-hidden="true" />
            </button>
          )}
          <div className="replay-title">
            <h1>{title}</h1>
            <span><Users size={13} aria-hidden="true" /> 장내 {inside}명</span>
          </div>
        </div>
        <nav className="replay-actions" aria-label="재생 도구">
          <details name={menuGroup} className="replay-menu" ref={places}>
            <summary><MapPin aria-hidden="true" />장소</summary>
            <section className="replay-panel replay-places" aria-label="장소 이동">
              <header className="replay-panel__head"><h2>장소 이동</h2>
                <button type="button" aria-label="장소 목록 닫기" onClick={closeMenus}><X aria-hidden="true" /></button>
              </header>
              {stops.map(stop => <button key={stop.id} type="button"
                className="replay-place" aria-pressed={activeStop.id === stop.id} onClick={() => pickStop(stop)}>
                {stop.kind === "home" ? <Home size={17} aria-hidden="true" /> : <MapPin size={17} aria-hidden="true" />}
                <span>{stop.label}</span>
              </button>)}
            </section>
          </details>
          <details name={menuGroup} className="replay-menu" ref={viewTools}>
            <summary><SlidersHorizontal aria-hidden="true" />보기</summary>
            <section className="replay-panel replay-settings" aria-label="보기 설정">
              <header className="replay-panel__head"><h2>보기 설정</h2>
                <button type="button" aria-label="보기 설정 닫기" onClick={closeMenus}><X aria-hidden="true" /></button>
              </header>
              <div className="replay-settings__controls">
                <SegmentedToggle<ViewMode>
                  label="시점"
                  value={view}
                  onChange={setView}
                  options={[
                    { value: "perspective", label: "3D", icon: <Box className="et-ico et-ico--sm" /> },
                    { value: "top", label: "평면", icon: <MapIcon className="et-ico et-ico--sm" /> },
                  ]}
                />
                {bakedMeta.hasBaked && (
                  <button type="button" className="sim-chip" aria-pressed={showCeiling} title="벽과 기둥의 전체 높이 및 천장 표시" onClick={() => setShowCeiling((v) => !v)}>
                    천장·벽
                  </button>
                )}
                {!joinusFurniture && bakedMeta.hasRoomProps && (
                  <button type="button" className="sim-chip" aria-pressed={showRoomProps} onClick={() => setShowRoomProps((v) => !v)}>
                    <Armchair className="et-ico et-ico--sm" aria-hidden="true" /> 기존 가구
                  </button>
                )}
                {density && (
                  <button type="button" className="sim-chip" aria-pressed={showDensity} onClick={() => setShowDensity(!showDensity)}>
                    <Layers className="et-ico et-ico--sm" aria-hidden="true" /> 혼잡도
                  </button>
                )}
                <button type="button" className="sim-chip" aria-pressed={showMiniPins} onClick={() => setShowMiniPins(!showMiniPins)}>
                  <Tag className="et-ico et-ico--sm" aria-hidden="true" /> 장소 이름
                </button>
                {!directorMode && (
                  <button
                    type="button"
                    className={cx("sim-chip sim-chip--accent", autoTour && "is-on")}
                    aria-pressed={autoTour}
                    onClick={() => { setAutoTour((v) => !v); closeMenus(); }}
                  >
                    <Film className="et-ico et-ico--sm" aria-hidden="true" /> {autoTour ? "투어 중지" : "자동 투어"}
                  </button>
                )}
              </div>
              <details ref={help} className="replay-secondary"><summary>조작 방법</summary>
                <p>화면을 끌어 시점을 바꾸고, 사람이나 시설을 누르면 자세히 볼 수 있습니다.</p>
                <p><kbd>Space</kbd> 재생·정지　<kbd>←</kbd> <kbd>→</kbd> 1분 이동　<kbd>H</kbd> 전체 보기</p>
              </details>
              {!directorMode && <PerformanceBadge ref={perfBadge} />}
            </section>
          </details>
          <details name={menuGroup} className="replay-menu" ref={operations}>
            <summary><Activity aria-hidden="true" />현황</summary>
            <section className="replay-panel replay-stats" aria-label="운영 현황">
              <header className="replay-panel__head"><h2>운영 현황</h2>
                <button type="button" aria-label="현황 닫기" onClick={closeMenus}><X aria-hidden="true" /></button>
              </header>
              <KpiCards summary={summary} inside={inside} entered={entered} exited={liveCounts[manifest.state_names.indexOf("gone")] ?? 0}
                nowPeak={nowPeak} queuedNow={queuedNow} inServiceNow={inServiceNow} />
              {eventIndex.timelineEvents.length > 0 && (
                <div className={cx("sim-panel sim-feed", !feedOpen && "is-collapsed")}>
                  <div className="sim-panel__head">
                    <button type="button" className="sim-panel__toggle" aria-expanded={feedOpen} onClick={() => setFeedOpen((v) => !v)}>
                      <Bell className="et-ico et-ico--sm sim-accent" aria-hidden="true" />
                      <strong>주요 장면</strong>
                      <span className="sim-count-pill et-num">{eventIndex.timelineEvents.length}</span>
                    </button>
                  </div>
                  <AnimatePresence initial={false}>
                    {feedOpen && (
                      <motion.div
                        className="sim-feed__list"
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: "auto" }}
                        exit={{ opacity: 0, height: 0 }}
                        transition={SPRING_PANEL}
                      >
                        <EventFeedItems events={eventIndex.timelineEvents} reached={reached}
                          current={recentEvent?.id} jump={jumpToEvent} />
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              )}

              {Object.keys(summary.stations).length > 0 && (
                <div className={cx("sim-panel sim-fleet", !fleetOpen && "is-collapsed")}>
                  <div className="sim-panel__head">
                    <button type="button" className="sim-panel__toggle" aria-expanded={fleetOpen} onClick={() => setFleetOpen((v) => !v)}>
                      <strong>시설 운영 현황</strong>
                      <span className="sim-count-pill et-num">{Object.keys(summary.stations).length}</span>
                    </button>
                    {fleetOpen && (
                      <div className="sim-seg" role="group" aria-label="시설 필터">
                        {(
                          [
                            ["all", "전체"],
                            ["queue", "대기열"],
                            ["open", "오픈"],
                          ] as const
                        ).map(([id, lbl]) => (
                          <button
                            key={id}
                            type="button"
                            aria-pressed={fleetTab === id}
                            className={cx("sim-seg__btn", fleetTab === id && "is-active")}
                            onClick={() => setFleetTab(id)}
                          >
                            {lbl}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  {fleetOpen && (
                    <div className="sim-fleet__body">
                      <table className="sim-table">
                        <thead>
                          <tr>
                            <th>시설</th>
                            <th className="n">현재</th>
                            <th className="n">누적</th>
                            <th className="n">평균 대기</th>
                          </tr>
                        </thead>
                        <tbody>
                          {stationRows.map(([id, st]) => {
                            const act = liveStations[id];
                            return <FacilityRow key={id} id={id} facility={st} active={act?.activeCount ?? 0} queued={act?.queuedCount ?? 0}
                              alert={Boolean(act?.alert)} selected={selected?.kind === "object" && selected.id === id} choose={handleSelect} />;
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
              <details className="replay-secondary">
                <summary>참가자 행동</summary>
                <ParticipantCounts values={liveCounts} names={manifest.state_names} />
              </details>
              <Button size="sm" variant="primary" disabled={!inside} icon={<Crosshair className="et-ico et-ico--sm" />} onClick={() => focusNextActiveAgent()}>
                참가자 1명 추적
              </Button>
              {djActive && <p className="replay-dj"><Radio size={14} aria-hidden="true" /> DJ 공연 중</p>}
              <Disclaimer inline />
            </section>
          </details>
        </nav>
      </header>

      <section className="pb-stage et-canvas" aria-label="3D 행사 시뮬레이션">
        <VenueCanvas
          roomContents={joinusFurniture}
          manifest={manifest}
          trajectory={trajectory}
          eventIndex={eventIndex}
          clock={clock}
          counts={counts}
          view={view}
          density={showDensity ? density : null}
          selected={selected}
          hovered={hovered}
          selectedJourney={selectedJourney}
          cameraGoal={cameraGoal}
          cancelGlideSeq={cancelGlideSeq}
          followAgent={followAgent}
          showMiniPins={showMiniPins}
          showCeiling={showCeiling}
          showRoomProps={showRoomProps}
          onSelect={handleSelect}
          onHover={setHovered}
          onUserOrbitStart={handleUserOrbitStart}
          onHomeDistance={setHomeDist}
          onLiveSnapshot={handleLiveSnapshot}
          onBakedMeta={setBakedMeta}
          onPerfStats={reportPerf}
        />

        {/* Right Detail Card + Live Action & Journey Tracker (motion spring transitions) */}
        {selected && <aside className="sim-detail" aria-label="선택 상세 및 상태">
          <AnimatePresence mode="wait">
            <motion.div
              key={detailKey}
              className="sim-card"
              initial={{ opacity: 0, x: 14, scale: 0.98 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={{ opacity: 0, x: 10, scale: 0.98 }}
              transition={SPRING_PANEL}
            >
              {selected?.kind === "agent" ? (
                <>
                  <div className="sim-card__head">
                    <span className="sim-badge-ico">
                      <UserCheck className="et-ico et-ico--sm" aria-hidden="true" />
                    </span>
                    <div className="sim-card__title">
                      <strong>참가자 #{selected.index + 1}</strong>
                      <small>{selectedAgentLive?.actionLabel ?? (selectedSample ? STATE_META[selectedSample.stateName]?.label : "추적 준비 중")}</small>
                    </div>
                    <button type="button" className="sim-icon-btn sim-icon-btn--sm" onClick={() => handleSelect(null)} aria-label="선택 해제">
                      <X className="et-ico et-ico--sm" />
                    </button>
                  </div>

                  {selectedAgentLive && selectedAgentLive.progress > 0 && (
                    <div className="sim-util">
                      <div className="sim-util__head">
                        <span>{selectedAgentLive.chat || selectedAgentLive.action === "group_talk" || selectedAgentLive.action === "talking" ? "대화 진행률" : "현재 작업 진행률"}</span>
                        <strong className="et-num">{Math.round(selectedAgentLive.progress * 100)}%</strong>
                      </div>
                      <div className="sim-util__bar">
                        <i style={{ width: `${Math.round(selectedAgentLive.progress * 100)}%` }} />
                      </div>
                    </div>
                  )}

                  <div className="sim-metrics-row">
                    <div>
                      <span>소지품</span>
                      <strong className="sim-hold-val">
                        {selectedAgentLive?.holdingItem === "drink" && <Wine className="et-ico et-ico--sm sim-accent" />}
                        {HOLDING_LABEL[selectedAgentLive?.holdingItem ?? "none"]}
                      </strong>
                    </div>
                    <div>
                      <span>누적 대기</span>
                      <strong className="et-num">{fmtDuration(selectedAgentLive?.waitAccumS ?? 0)}</strong>
                    </div>
                    <div>
                      <span>이동 속도</span>
                      <strong className="et-num">{selectedSample ? `${selectedSample.speedMps.toFixed(1)} m/s` : "–"}</strong>
                    </div>
                  </div>

                  {selectedAgentLive?.nextStationLabel && (
                    <div className="sim-dest-pill">
                      <span>현재·다음 구역</span>
                      <strong>{selectedAgentLive.stationLabel ?? selectedAgentLive.nextStationLabel}</strong>
                    </div>
                  )}

                  <div className="sim-tracker" aria-label="참가자 여정 단계">
                    {(manifest.event ? EVENT_STEPS : JOURNEY_STEPS).map((st, i) => {
                      const Icon = st.icon;
                      const current = selectedSample?.stateName ?? "outside";
                      const visited = selectedJourney?.visitedStates ?? new Set<string>();
                      const step = eventStep(current, visited);
                      const mode = manifest.event
                        ? (i === step ? "active" : i < step ? "done" : "todo")
                        : stepStateOf(st.id, current, visited);
                      return (
                        <div key={st.id} className={cx("sim-step", `is-${mode}`)}>
                          <span className="sim-step__dot">
                            <Icon className="et-ico et-ico--sm" aria-hidden="true" />
                          </span>
                          <span className="sim-step__lbl">{st.label}</span>
                        </div>
                      );
                    })}
                  </div>

                  <div className="sim-card__acts">
                    <Button
                      size="sm"
                      variant={followAgent ? "primary" : "secondary"}
                      icon={<Crosshair className="et-ico et-ico--sm" />}
                      onClick={() => setFollowAgent((v) => !v)}
                    >
                      {followAgent ? "추적 중" : "카메라 추적"}
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => focusNextActiveAgent()}>
                      다음 참가자
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => pickStop(stops[0])}>
                      전체 보기
                    </Button>
                  </div>
                </>
              ) : selectedObject ? (
                <>
                  <div className="sim-card__head">
                    <span className={cx("sim-badge-ico", selectedStationLive?.alert && "is-amber")}>
                      <CatalogIcon type={selectedObject.model_preset || selectedObject.type} small />
                    </span>
                    <div className="sim-card__title">
                      <strong>{selectedObject.label}</strong>
                      <small>{selectedStationLive?.tag ?? (selectedStation ? (selectedStation.kind === "open" ? "오픈 체류 구역" : "대기열 서비스 시설") : "공간 가구 · 소품")}</small>
                    </div>
                    <button type="button" className="sim-icon-btn sim-icon-btn--sm" onClick={() => handleSelect(null)} aria-label="선택 해제">
                      <X className="et-ico et-ico--sm" />
                    </button>
                  </div>

                  {selectedStationLive && (selectedStationLive.activeCount > 0 || selectedStationLive.queuedCount > 0) && (
                    <div className="sim-util">
                      <div className="sim-util__head">
                        <span>실시간 처리 진행률 ({selectedStationLive.activeCount}명 이용 · {selectedStationLive.queuedCount}명 대기)</span>
                        <strong className="et-num">{Math.round(selectedStationLive.progress * 100)}%</strong>
                      </div>
                      <div className="sim-util__bar">
                        <i style={{ width: `${Math.round(selectedStationLive.progress * 100)}%` }} />
                      </div>
                    </div>
                  )}

                  {selectedStation ? (
                    <>
                      <div className="sim-metrics-row">
                        <div>
                          <span>누적 이용</span>
                          <strong className="et-num">{selectedStation.served}명</strong>
                        </div>
                        <div>
                          <span>최대 대기 줄</span>
                          <strong className="et-num">{selectedStation.queue_peak}명</strong>
                        </div>
                        <div>
                          <span>평균 대기</span>
                          <strong className="et-num">
                            {selectedStation.wait_mean_s == null ? "–" : fmtDuration(selectedStation.wait_mean_s)}
                          </strong>
                        </div>
                      </div>
                      {selectedStation.utilization != null && (
                        <div className="sim-util">
                          <div className="sim-util__head">
                            <span>시설 가동률</span>
                            <strong className="et-num">{fmtPercent(selectedStation.utilization)}</strong>
                          </div>
                          <div className="sim-util__bar">
                            <i style={{ width: `${Math.min(100, Math.round(selectedStation.utilization * 100))}%` }} />
                          </div>
                        </div>
                      )}
                    </>
                  ) : (
                    <p className="sim-muted-p">
                      높이 {selectedObject.height_m.toFixed(2)}m
                    </p>
                  )}

                  <div className="sim-card__acts">
                    <Button size="sm" variant="primary" onClick={() => focusNextActiveAgent("in_service")}>
                      이용 참가자 추적
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => pickStop(stops[0])}>
                      전체 보기
                    </Button>
                  </div>
                </>
              ) : null}
            </motion.div>
          </AnimatePresence>
        </aside>}

        {/* Instant Zero-Click Floating Hover Tooltip (motion spring + AnimatePresence) */}
        <AnimatePresence>
          {hovered && tooltipPos && (
            <motion.div
              key={hovered.kind === "agent" ? `tt-a-${hovered.index}` : `tt-o-${hovered.id}`}
              className="sim-tooltip"
              style={{ left: tooltipPos.left, top: tooltipPos.top }}
              role="tooltip"
              initial={{ opacity: 0, scale: 0.94, y: 4 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95 }}
              transition={SPRING_POP}
            >
              {hovered.kind === "agent" && hoveredAgentLive ? (
                <>
                  <div className="sim-tooltip__head">
                    <strong>참가자 #{hovered.index + 1}</strong>
                    <span className="sim-tooltip__badge">{hoveredAgentLive.actionLabel}</span>
                  </div>
                  {hoveredAgentLive.progress > 0 && (
                    <div className="sim-tooltip__prog">
                      <i style={{ width: `${Math.round(hoveredAgentLive.progress * 100)}%` }} />
                    </div>
                  )}
                  <dl className="sim-tooltip__dl">
                    <div>
                      <dt>소지품</dt>
                      <dd>{HOLDING_LABEL[hoveredAgentLive.holdingItem]}</dd>
                    </div>
                    <div>
                      <dt>구역·목적지</dt>
                      <dd>{hoveredAgentLive.stationLabel ?? hoveredAgentLive.nextStationLabel}</dd>
                    </div>
                    <div>
                      <dt>누적 대기</dt>
                      <dd className="et-num">{fmtDuration(hoveredAgentLive.waitAccumS)}</dd>
                    </div>
                  </dl>
                  <div className="sim-tooltip__hint">눌러서 동선 추적</div>
                </>
              ) : hovered.kind === "object" && hoveredStationObj ? (
                <>
                  <div className="sim-tooltip__head">
                    <strong>{hoveredStationObj.label}</strong>
                    {hoveredStationAct?.tag && (
                      <span className={cx("sim-tooltip__badge", hoveredStationAct.alert && "is-warn")}>
                        {hoveredStationAct.tag}
                      </span>
                    )}
                  </div>
                  {hoveredStationAct && hoveredStationAct.progress > 0 && (
                    <div className="sim-tooltip__prog">
                      <i style={{ width: `${Math.round(hoveredStationAct.progress * 100)}%` }} />
                    </div>
                  )}
                  <dl className="sim-tooltip__dl">
                    <div>
                      <dt>현재 이용 · 대기</dt>
                      <dd className="et-num">
                        {hoveredStationAct ? `${hoveredStationAct.activeCount}명 · 대기 ${hoveredStationAct.queuedCount}명` : "0명"}
                      </dd>
                    </div>
                    {hoveredStationSummary && (
                      <div>
                        <dt>누적 · 평균 대기</dt>
                        <dd className="et-num">
                          {hoveredStationSummary.served}명 · {hoveredStationSummary.wait_mean_s == null ? "–" : fmtDuration(hoveredStationSummary.wait_mean_s)}
                        </dd>
                      </div>
                    )}
                  </dl>
                  <div className="sim-tooltip__hint">눌러서 시설 보기</div>
                </>
              ) : null}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Right Zoom Column */}
        <div className="sim-zoom">
          <button type="button" className="sim-zoom__btn" onClick={() => zoomBy(0.78)} title="확대" aria-label="확대">
            <Plus className="et-ico et-ico--sm" />
          </button>
          <button type="button" className="sim-zoom__btn" onClick={() => zoomBy(1.28)} title="축소" aria-label="축소">
            <Minus className="et-ico et-ico--sm" />
          </button>
          <button type="button" className="sim-zoom__btn" onClick={() => pickStop(stops[0])} title="전체 보기 (H)" aria-label="전체 보기">
            <Home className="et-ico et-ico--sm" />
          </button>
        </div>

        {density && showDensity && (
          <CanvasOverlay position="br" className="pb-legend sim-legend">
            <DensityLegend note="0.5m 격자 · 30초 평균" />
          </CanvasOverlay>
        )}

        {/* Timeline Scrubber */}
        <CanvasOverlay position="bc" className="pb-bar-wrap">
          {!manifest.event && !explored && !selected && !directorMode && <p className="replay-gesture"><MousePointer2 size={14} aria-hidden="true" /> 화면을 끌어 시점 변경 · 사람을 눌러 추적</p>}
          <PlaybackTimeline ref={timelineTime} clockStart={manifest.clock_start} duration={duration}
            scenes={scenes} onScene={showScene}
            playing={playing}
            onToggle={togglePlaying}
            onRestart={() => seek(0)}
            onSeek={(fraction) => seek(fraction * duration)}
            speed={speed}
            speeds={SPEEDS}
            onSpeed={(value) => {
              clock.current.speed = value;
              setSpeed(value);
            }}
            peakAt={peakAt}
          />
        </CanvasOverlay>

        {cursor && (
          <div className={cx("sim-cursor", cursor.clicking && "is-clicking")} style={{ left: cursor.x, top: cursor.y }} aria-hidden="true">
            {cursor.clicking && <span className="sim-cursor__ripple" />}
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
              <path d="M4 3L19.5 11.2L12.6 13.1L9.6 19.8L4 3Z" fill="var(--ui-ink)" stroke="var(--ui-paper)" strokeWidth="1.8" strokeLinejoin="round" />
            </svg>
          </div>
        )}
      </section>

    </div>
  );
}

export default function PlaybackApp({
  joinusFurniture,
  runUrl,
  title = "샘플 시뮬레이션",
  backHref,
  onClose,
  tourObjectIds,
  presetDefaults,
  missingHint = "샘플 실행 파일을 찾을 수 없습니다.",
}: {
  joinusFurniture?:React.ReactNode;
  runUrl: string;
  title?: string;
  backHref?: string;
  onClose?:()=>void;
  tourObjectIds?: string[];
  presetDefaults?: Record<string, string>;
  missingHint?: string;
}) {
  const joinus=!!joinusFurniture;
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setManifest(null);
    setError(null);
    fetch(`${runUrl}/manifest.json`)
      .then((response) => {
        if (!response.ok) throw new Error(response.status === 404 ? missingHint : `데이터를 불러오지 못했습니다 (${response.status})`);
        return response.json() as Promise<Manifest>;
      })
      .then((loaded) => {
        if (!active) return;
        if (joinus) {
          // Only replace the unioned collision proxies. Keep both simulated service stations.
          const objects=loaded.scene.objects.filter(o=>!o.id.startsWith("furniture_"));
          setManifest({...loaded,bundle_slug:"joinus",scene:{...loaded.scene,objects}});
          return;
        }
        if (!presetDefaults) { setManifest(loaded); return; }
        const objects = loaded.scene.objects.map((o) => !o.model_preset && !o.model_asset_id && Object.hasOwn(presetDefaults, o.id)
          ? { ...o, model_preset: presetDefaults[o.id] } : o);
        setManifest({ ...loaded, scene: { ...loaded.scene, objects } });
      })
      .catch((caught: unknown) => active && setError(caught instanceof Error ? caught.message : "재생 파일을 열지 못했습니다."));
    return () => {
      active = false;
    };
  }, [runUrl, missingHint, presetDefaults, joinus]);

  if (error) return <EmptyState action={onClose?<button className="et-btn" onClick={onClose}>편집으로</button>:undefined} tone="error" icon={<CircleAlert className="et-ico" />} title="3D 재생을 열지 못했습니다" text={error} />;
  if (!manifest) return <PageSkeleton />;
  return <Player joinusFurniture={joinusFurniture} onClose={onClose} manifest={manifest} runUrl={runUrl} title={title} backHref={backHref} tourObjectIds={tourObjectIds} />;
}
