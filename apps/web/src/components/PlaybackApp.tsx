"use client";

import {
  Activity,
  AlertTriangle,
  Armchair,
  ArrowLeft,
  Bell,
  Box,
  Camera,
  ChevronDown,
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
  Music,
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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { CanvasOverlay, ControlHint, DensityLegend, PlaybackBar } from "@/components/ui/Canvas";
import { DensityBadge, densityLevel } from "@/components/ui/Data";
import { Disclaimer, EmptyState, PageSkeleton } from "@/components/ui/Notice";
import { SegmentedToggle } from "@/components/ui/Toggle";
import { fmtDuration, fmtNum, fmtPercent } from "@/lib/format";
import { DensityField, STATE_META, Trajectory, formatClock } from "@/lib/playback";
import type { AgentJourney, AgentSample, Manifest, SceneObject } from "@/lib/playback";
import {
  EventBehaviorIndex,
  HOLDING_LABEL,
  type AgentLiveState,
  type StationLiveActivity,
  type TimelineEvent,
} from "@/lib/simEvents";

const SPEEDS = [1, 5, 15, 30, 60, 120];
const LEGEND_ORDER = ["walking", "deciding", "to_service", "queued", "in_service", "lingering", "exiting"];
const SEEK_STEP_S = 60;

// GSAP 단일 컷 자동 투어 순서: 접수대 → 바·케이터링 → 무대·DJ 존 → 파티 테이블 → 홀덤룸 → 포토존
const STORY_TOUR_ORDER = ["reception_1", "food_bar", "stage_main", "table_1", "booth_holdem", "photo_zone_1"];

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

function eventIcon(kind: TimelineEvent["kind"]) {
  switch (kind) {
    case "bottleneck":
    case "peak":
      return <AlertTriangle className="et-ico et-ico--sm" aria-hidden="true" />;
    case "program":
      return <Music className="et-ico et-ico--sm" aria-hidden="true" />;
    case "photo":
      return <Camera className="et-ico et-ico--sm" aria-hidden="true" />;
    case "checkin":
      return <DoorOpen className="et-ico et-ico--sm" aria-hidden="true" />;
    default:
      return <Bell className="et-ico et-ico--sm" aria-hidden="true" />;
  }
}

function Player({ manifest, runUrl, title, backHref }: { manifest: Manifest; runUrl: string; title: string; backHref?: string }) {
  const trajectory = useMemo(() => new Trajectory(manifest, runUrl), [manifest, runUrl]);
  const [eventIndex, setEventIndex] = useState<EventBehaviorIndex>(() => new EventBehaviorIndex(manifest, trajectory));
  const [density, setDensity] = useState<DensityField | null>(null);
  const [densityLoaded, setDensityLoaded] = useState(!manifest.density);
  const [showDensity, setShowDensity] = useState(!manifest.bundle_slug);
  const [showMiniPins, setShowMiniPins] = useState(true);
  const [showCeiling, setShowCeiling] = useState(false);
  const [showRoomProps, setShowRoomProps] = useState(false);
  const [perfStats, setPerfStats] = useState<RenderPerfStats | null>(null);
  const [bakedMeta, setBakedMeta] = useState({ hasBaked: Boolean(manifest.bundle_slug), hasRoomProps: false });

  const [hintOpen, setHintOpen] = useState(false);
  const [feedOpen, setFeedOpen] = useState(true);
  const [fleetOpen, setFleetOpen] = useState(true);
  const [fleetTab, setFleetTab] = useState<"all" | "queue" | "open">("all");
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [activeStopId, setActiveStopId] = useState("home");
  const [selected, setSelected] = useState<SelectionTarget>(null);
  const [hovered, setHovered] = useState<HoverTarget>(null);
  const [followAgent, setFollowAgent] = useState(false);
  const [autoTour, setAutoTour] = useState(false);
  const [directorMode, setDirectorMode] = useState(false);
  const [cursor, setCursor] = useState<CursorOverlay>(null);
  const [dismissedToastId, setDismissedToastId] = useState<string | null>(null);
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
  const homeDist = venueSpan * 0.96;

  const [cameraGoal, setCameraGoal] = useState<CameraGoal | null>(null);
  const cameraSeq = useRef(0);
  const currentDistRef = useRef(homeDist);
  const currentTargetRef = useRef<[number, number]>(venueCenter);

  const glideTo = useCallback((target: [number, number], distance: number, instant = false) => {
    currentTargetRef.current = target;
    currentDistRef.current = distance;
    cameraSeq.current += 1;
    setCameraGoal({ target, distance, instant, seq: cameraSeq.current });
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
  const [seconds, setSeconds] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(30);
  const [liveCounts, setLiveCounts] = useState<number[]>(() => Array.from(counts.current));
  const [liveStations, setLiveStations] = useState<Record<string, StationLiveActivity>>({});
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

  const handleLiveSnapshot = useCallback((snap: LiveHudSnapshot) => {
    setSeconds(snap.seconds);
    setPlaying(snap.playing);
    setLiveCounts(snap.counts);
    setLiveStations(snap.stations);
    setSelectedAgentLive(snap.selectedAgentLive);
    setHoveredAgentLive(snap.hoveredAgentLive);
    setDjActive(snap.djActive);
  }, []);

  useEffect(() => {
    if (selected?.kind !== "agent") {
      setSelectedSample(null);
      setSelectedJourney(null);
      return;
    }
    refreshSelectedAgent(selected, seconds);
  }, [selected, seconds, refreshSelectedAgent]);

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
      setSeconds(next);
      if (!keepCamera) cancelActiveGlide();
      refreshSelectedAgent(selected, next);
    },
    [duration, selected, refreshSelectedAgent, cancelActiveGlide],
  );

  const pickStop = useCallback(
    (stop: SiteStop) => {
      setActiveStopId(stop.id);
      setSwitcherOpen(false);
      setFollowAgent(false);
      setHovered(null);
      if (stop.objectId) setSelected({ kind: "object", id: stop.objectId });
      else setSelected(null);
      glideTo(stop.target, stop.distance);
    },
    [glideTo],
  );

  const handleSelect = useCallback(
    (target: SelectionTarget) => {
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
    [stops, glideTo, refreshSelectedAgent, cancelActiveGlide],
  );

  const handleUserOrbitStart = useCallback(() => {
    setFollowAgent(false);
    setAutoTour(false);
  }, []);

  const jumpToEvent = useCallback(
    (ev: TimelineEvent) => {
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
    [seek, stops, glideTo],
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
    for (const id of STORY_TOUR_ORDER) {
      const found = stops.find((s) => s.objectId === id);
      if (found) orderedStops.push(found);
    }
    const tourList = orderedStops.length > 0 ? [stops[0], ...orderedStops] : stops.slice(0, 6);
    let step = 0;
    const runStep = () => {
      pickStop(tourList[step]);
      step = (step + 1) % tourList.length;
    };
    runStep();
    const id = window.setInterval(runStep, 4200);
    return () => window.clearInterval(id);
  }, [autoTour, directorMode, stops, pickStop]);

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
        setSeconds(pose.simSeconds);
        if (pose.showDensity !== undefined) setShowDensity(pose.showDensity);
        if (pose.showLabels !== undefined) setShowMiniPins(pose.showLabels);
        if (pose.showCeiling !== undefined) setShowCeiling(pose.showCeiling);
        if (pose.dropdownOpen !== undefined) setSwitcherOpen(pose.dropdownOpen);
        if (pose.fleetTab !== undefined) setFleetTab(pose.fleetTab);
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
  ]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return;
      if (event.key === " ") {
        event.preventDefault();
        togglePlaying();
      } else if (event.key === "ArrowRight") seek(clock.current.seconds + SEEK_STEP_S);
      else if (event.key === "ArrowLeft") seek(clock.current.seconds - SEEK_STEP_S);
      else if (event.key === "Escape") {
        setSelected(null);
        setFollowAgent(false);
        setSwitcherOpen(false);
      } else if (event.key.toLowerCase() === "h") {
        pickStop(stops[0]);
      } else if (event.key === "?") {
        setHintOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [togglePlaying, seek, pickStop, stops]);

  const summary = manifest.summary;
  const inside = liveCounts.reduce((sum, value, i) => (STATE_META[manifest.state_names[i]]?.visible ? sum + value : sum), 0);
  const entered = manifest.state_names.reduce((sum, name, i) => (name === "outside" ? sum : sum + (liveCounts[i] ?? 0)), 0);
  const queuedNow = liveCounts[manifest.state_names.indexOf("queued")] ?? 0;
  const inServiceNow =
    (liveCounts[manifest.state_names.indexOf("in_service")] ?? 0) +
    (liveCounts[manifest.state_names.indexOf("lingering")] ?? 0);
  const nowPeak = density ? density.frameMax(density.frameIndex(seconds)) : null;
  const peakAt = summary.peak_density_time_s != null && duration > 0 ? Math.min(1, summary.peak_density_time_s / duration) : null;
  const ticks = Array.from({ length: 5 }, (_, i) => hhmm(manifest.clock_start, (duration * i) / 4));
  const maxCount = Math.max(1, ...LEGEND_ORDER.map((name) => liveCounts[manifest.state_names.indexOf(name)] ?? 0));

  const selectedObject: SceneObject | null =
    selected?.kind === "object" ? manifest.scene.objects.find((o) => o.id === selected.id) ?? null : null;
  const selectedStation = selectedObject ? summary.stations[selectedObject.id] ?? null : null;
  const selectedStationLive = selectedObject ? liveStations[selectedObject.id] ?? null : null;

  const activeToast = useMemo(() => {
    const passed = eventIndex.timelineEvents.filter((ev) => ev.timeS <= seconds && seconds - ev.timeS <= 300);
    if (passed.length === 0) return null;
    const latest = passed[passed.length - 1];
    return latest.id === dismissedToastId ? null : latest;
  }, [eventIndex.timelineEvents, seconds, dismissedToastId]);

  const stationRows = useMemo(() => {
    const entries = Object.entries(summary.stations);
    if (fleetTab === "queue") return entries.filter(([, s]) => s.kind !== "open");
    if (fleetTab === "open") return entries.filter(([, s]) => s.kind === "open");
    return entries;
  }, [summary.stations, fleetTab]);

  const activeStop = stops.find((s) => s.id === activeStopId) ?? stops[0];

  const zoomBy = (factor: number) => {
    const nextDist = Math.max(5.5, Math.min(homeDist * 1.6, currentDistRef.current * factor));
    glideTo(currentTargetRef.current, nextDist);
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
    <div className={cx("pb-shell sim-shell sim-paper", directorMode && "is-director")}>
      {/* Top Architectural Tracing-Paper Operations Bar */}
      <header className="sim-topbar">
        <div className="sim-topbar__left">
          {backHref ? (
            <a href={backHref} className="sim-icon-btn" aria-label="결과로">
              <ArrowLeft className="et-ico" aria-hidden="true" />
            </a>
          ) : (
            <button type="button" className="sim-icon-btn" aria-label="뒤로" onClick={() => window.history.back()}>
              <ArrowLeft className="et-ico" aria-hidden="true" />
            </button>
          )}
          <div className="ed-title sim-title-box">
            <span className="sim-topbar__sub">
              <span className="sim-live-dot" />
              INK &amp; WASH · {summary.participants}명
              {(manifest.scene.staff?.length ?? 0) > 0 && ` / 스태프 ${manifest.scene.staff?.length}`}
              {djActive && (
                <span className="sim-dj-pill">
                  <Radio className="et-ico et-ico--sm" aria-hidden="true" /> DJ LIVE
                </span>
              )}
            </span>
            <h1 className="sim-topbar__title">{title}</h1>
          </div>

          {/* Site / Station Switcher Dropdown (GSAP Glide) */}
          <div className="sim-switcher">
            <button
              type="button"
              className="sim-switcher__btn"
              aria-expanded={switcherOpen}
              onClick={() => setSwitcherOpen((v) => !v)}
            >
              <MapPin className="et-ico et-ico--sm sim-accent" aria-hidden="true" />
              <span>{activeStop?.label ?? "전체 공간 보기"}</span>
              <ChevronDown className="et-ico et-ico--sm" aria-hidden="true" />
            </button>
            <AnimatePresence>
              {switcherOpen && (
                <motion.div
                  className="sim-switcher__menu"
                  role="menu"
                  initial={{ opacity: 0, y: -6, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -6, scale: 0.98 }}
                  transition={SPRING_POP}
                >
                  <div className="sim-switcher__cap">GSAP 글라이드 · 구역 / 스테이션 이동</div>
                  {stops.map((stop) => {
                    const stAct = stop.objectId ? liveStations[stop.objectId] : undefined;
                    return (
                      <button
                        key={stop.id}
                        type="button"
                        role="menuitem"
                        className={cx("sim-switcher__item", activeStopId === stop.id && "is-active")}
                        onClick={() => pickStop(stop)}
                      >
                        <span className={cx("sim-switcher__ico", stAct?.alert && "is-alert")}>
                          {stop.kind === "home" ? <Home className="et-ico et-ico--sm" /> : <MapPin className="et-ico et-ico--sm" />}
                        </span>
                        <span className="sim-switcher__txt">
                          <strong>{stop.label}</strong>
                          <small>{stAct?.tag ? stAct.tag : stop.sub}</small>
                        </span>
                      </button>
                    );
                  })}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>

        <div className="sim-topbar__right">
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
            <button type="button" className="sim-chip" aria-pressed={showCeiling} onClick={() => setShowCeiling((v) => !v)}>
              천장
            </button>
          )}
          {bakedMeta.hasRoomProps && (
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
            <Tag className="et-ico et-ico--sm" aria-hidden="true" /> 미니핀
          </button>
          {!directorMode && (
            <button
              type="button"
              className={cx("sim-chip sim-chip--accent", autoTour && "is-on")}
              onClick={() => setAutoTour((v) => !v)}
            >
              <Film className="et-ico et-ico--sm" aria-hidden="true" /> {autoTour ? "투어 중지" : "자동 투어"}
            </button>
          )}
        </div>
      </header>

      <section className="pb-stage et-canvas" aria-label="건축 수채화 3D 라이브 행사 시뮬레이터">
        <VenueCanvas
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
          onLiveSnapshot={handleLiveSnapshot}
          onBakedMeta={setBakedMeta}
          onPerfStats={setPerfStats}
        />

        {/* Top-Left 3 Live KPI Cards (Tracing-Paper Cards) */}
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
              <div className="sim-kpi__sub et-num">누적 입장 {entered}명 · 퇴장 {summary.exited}명</div>
            </div>
          </div>

          <div className="sim-kpi">
            <span className={cx("sim-kpi__ico", nowPeak != null && nowPeak >= 1.6 && "sim-kpi__ico--amber")}>
              <Activity className="et-ico et-ico--sm" aria-hidden="true" />
            </span>
            <div>
              <div className="sim-kpi__label">실시간 최고 밀도</div>
              <div className="sim-kpi__val et-num">
                {nowPeak != null ? fmtNum(nowPeak, 2) : fmtNum(summary.peak_density_pm2 ?? 0, 2)}
                <small> 명/㎡</small>
              </div>
              <div className="sim-kpi__sub">
                {nowPeak != null && nowPeak > 0 ? <DensityBadge level={densityLevel(nowPeak)} /> : "여유로운 흐름"}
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

        {/* Top-Center Live Event Notification Toast Banner (motion spring + AnimatePresence) */}
        <div className="sim-toast-slot">
          <AnimatePresence mode="popLayout">
            {activeToast && (
              <motion.div
                key={activeToast.id}
                className={cx("sim-toast", `is-${activeToast.severity}`)}
                role="status"
                aria-live="polite"
                initial={{ opacity: 0, y: -14, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -10, scale: 0.96 }}
                transition={SPRING_PANEL}
              >
                <span className="sim-toast__ico">{eventIcon(activeToast.kind)}</span>
                <div className="sim-toast__body">
                  <div className="sim-toast__top">
                    <span className="sim-toast__clock et-num">{activeToast.clock}</span>
                    <strong>{activeToast.title}</strong>
                  </div>
                  <p>{activeToast.detail}</p>
                </div>
                {activeToast.stationId && (
                  <button type="button" className="sim-toast__go" onClick={() => jumpToEvent(activeToast)}>
                    현장 이동
                  </button>
                )}
                <button
                  type="button"
                  className="sim-toast__close"
                  aria-label="알림 닫기"
                  onClick={() => setDismissedToastId(activeToast.id)}
                >
                  <X className="et-ico et-ico--sm" />
                </button>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Unified Left Dock: Live Event Feed + Station Status Table */}
        <div className="sim-left-dock">
          {eventIndex.timelineEvents.length > 0 && (
            <div className={cx("sim-panel sim-feed", !feedOpen && "is-collapsed")}>
              <div className="sim-panel__head">
                <button type="button" className="sim-panel__toggle" onClick={() => setFeedOpen((v) => !v)}>
                  <Bell className="et-ico et-ico--sm sim-accent" aria-hidden="true" />
                  <strong>실시간 이벤트 피드</strong>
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
                    {eventIndex.timelineEvents.map((ev) => {
                      const reached = ev.timeS <= seconds;
                      const isCurrent = activeToast?.id === ev.id;
                      return (
                        <motion.button
                          key={ev.id}
                          layout
                          type="button"
                          className={cx("sim-ev", `is-${ev.severity}`, reached && "is-reached", isCurrent && "is-current")}
                          whileHover={{ x: 2 }}
                          transition={SPRING_POP}
                          onClick={() => jumpToEvent(ev)}
                        >
                          <span className="sim-ev__clock et-num">{ev.clock}</span>
                          <span className="sim-ev__body">
                            <strong>{ev.title}</strong>
                            <small>{ev.detail}</small>
                          </span>
                        </motion.button>
                      );
                    })}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          )}

          {Object.keys(summary.stations).length > 0 && (
            <div className={cx("sim-panel sim-fleet", !fleetOpen && "is-collapsed")}>
              <div className="sim-panel__head">
                <button type="button" className="sim-panel__toggle" onClick={() => setFleetOpen((v) => !v)}>
                  <strong>시설 운영 현황</strong>
                  <span className="sim-count-pill et-num">{Object.keys(summary.stations).length}</span>
                </button>
                {fleetOpen && (
                  <div className="sim-seg" role="tablist" aria-label="시설 필터">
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
                        role="tab"
                        aria-selected={fleetTab === id}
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
                        const isSel = selected?.kind === "object" && selected.id === id;
                        const act = liveStations[id];
                        const liveNow = (act?.activeCount ?? 0) + (act?.queuedCount ?? 0);
                        const busy = Boolean(act?.alert) || st.queue_peak >= 5;
                        return (
                          <tr
                            key={id}
                            className={cx("sim-fleet__row", isSel && "is-selected")}
                            onClick={() => handleSelect({ kind: "object", id })}
                          >
                            <td>
                              <span className={cx("sim-dot", act?.alert ? "is-amber" : liveNow > 0 ? "is-blue" : busy ? "is-ochre" : "is-muted")} aria-hidden="true" />
                              {st.label}
                            </td>
                            <td className="n et-num">
                              {act?.queuedCount ? (
                                <span className="sim-amber-txt">{act.activeCount}+{act.queuedCount}</span>
                              ) : (
                                `${act?.activeCount ?? 0}명`
                              )}
                            </td>
                            <td className="n et-num">{st.served}명</td>
                            <td className="n et-num">{st.wait_mean_s == null ? "–" : fmtDuration(st.wait_mean_s)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right Detail Card + Live Action & Journey Tracker (motion spring transitions) */}
        <aside className="sim-detail" aria-label="선택 상세 및 상태">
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
                        <span>현재 작업 진행률</span>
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
                    {JOURNEY_STEPS.map((st) => {
                      const Icon = st.icon;
                      const mode = stepStateOf(
                        st.id,
                        selectedSample?.stateName ?? "outside",
                        selectedJourney?.visitedStates ?? new Set(),
                      );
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
                      건축 수채화 공간에 배치된 인터랙티브 가구·소품입니다(높이 {selectedObject.height_m.toFixed(2)}m).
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
              ) : (
                <>
                  <div className="sim-card__head">
                    <span className="sim-badge-ico">
                      <Activity className="et-ico et-ico--sm" aria-hidden="true" />
                    </span>
                    <div className="sim-card__title">
                      <strong>실시간 참가자 행동 분포</strong>
                      <small>아바타·시설에 마우스를 올리면 상세 표시</small>
                    </div>
                  </div>
                  <ul className="sim-states__list">
                    {LEGEND_ORDER.map((name) => {
                      const value = liveCounts[manifest.state_names.indexOf(name)] ?? 0;
                      return (
                        <li key={name}>
                          <span className="pb-dot" style={{ background: STATE_META[name].hex }} aria-hidden="true" />
                          <span>{STATE_META[name].label}</span>
                          <strong className="et-num">{value}명</strong>
                          <span className="sim-bar" aria-hidden="true">
                            <i style={{ width: `${(value / maxCount) * 100}%`, background: STATE_META[name].hex }} />
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                  <div className="sim-card__acts">
                    <Button size="sm" variant="primary" icon={<Crosshair className="et-ico et-ico--sm" />} onClick={() => focusNextActiveAgent()}>
                      참가자 1명 추적
                    </Button>
                  </div>
                </>
              )}
            </motion.div>
          </AnimatePresence>
        </aside>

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
                  <div className="sim-tooltip__hint">클릭해 이동 동선과 카메라 추적 고정</div>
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
                  <div className="sim-tooltip__hint">클릭해 GSAP 카메라 글라이드 및 상세 보기</div>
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

        {/* 실시간 FPS · 드로우콜 미니 텔레메트리 */}
        {!directorMode && perfStats && (
          <div className="sim-perf-pill et-num" title="실시간 WebGL 렌더 텔레메트리 (60 FPS 건축 수채화)">
            <span className={cx("sim-perf-dot", perfStats.fps >= 45 ? "is-good" : "is-warn")} />
            {perfStats.fps} FPS · {perfStats.drawCalls} calls · Ink &amp; Wash
          </div>
        )}

        {density && showDensity && (
          <CanvasOverlay position="br" className="pb-legend sim-legend">
            <DensityLegend note="0.5m 격자 · 30초 평균" />
          </CanvasOverlay>
        )}

        {hintOpen && (
          <CanvasOverlay position="bl" className="pb-hint">
            <ControlHint
              items={[
                { keys: ["호버"], label: "참가자·시설 실시간 툴팁" },
                { keys: ["클릭"], label: "GSAP 글라이드 · 동선 추적" },
                { keys: ["Space"], label: "재생/일시정지" },
                { keys: ["H"], label: "전체 보기" },
              ]}
              onClose={() => setHintOpen(false)}
            />
          </CanvasOverlay>
        )}

        {/* Timeline Scrubber */}
        <CanvasOverlay position="bc" className="pb-bar-wrap">
          <PlaybackBar
            time={hhmm(manifest.clock_start, seconds)}
            end={hhmm(manifest.clock_start, duration)}
            progress={duration > 0 ? seconds / duration : 0}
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
            ticks={ticks}
          />
        </CanvasOverlay>

        {cursor && (
          <div className={cx("sim-cursor", cursor.clicking && "is-clicking")} style={{ left: cursor.x, top: cursor.y }} aria-hidden="true">
            {cursor.clicking && <span className="sim-cursor__ripple" />}
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
              <path d="M4 3L19.5 11.2L12.6 13.1L9.6 19.8L4 3Z" fill="#242933" stroke="#faf6ee" strokeWidth="1.8" strokeLinejoin="round" />
            </svg>
          </div>
        )}
      </section>

      {!directorMode && (
        <div className="pb-foot sim-foot">
          <Disclaimer inline extra="건축 수채화(Ink & Wash) 3D 씬 위에 5대 구역 상호작용, GSAP 글라이드, Motion 트레이싱지 HUD를 통합한 60 FPS 시뮬레이터입니다." />
        </div>
      )}
    </div>
  );
}

export default function PlaybackApp({
  runUrl,
  title = "샘플 시뮬레이션",
  backHref,
  missingHint = "샘플 실행 파일을 찾을 수 없습니다.",
}: {
  runUrl: string;
  title?: string;
  backHref?: string;
  missingHint?: string;
}) {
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
      .then((loaded) => active && setManifest(loaded))
      .catch((caught: unknown) => active && setError(caught instanceof Error ? caught.message : "재생 파일을 열지 못했습니다."));
    return () => {
      active = false;
    };
  }, [runUrl, missingHint]);

  if (error) return <EmptyState tone="error" icon={<CircleAlert className="et-ico" />} title="3D 재생을 열지 못했습니다" text={error} />;
  if (!manifest) return <PageSkeleton />;
  return <Player manifest={manifest} runUrl={runUrl} title={title} backHref={backHref} />;
}
