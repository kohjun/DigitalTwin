"use client";

import {
  ArrowLeft,
  Box,
  Check,
  ClipboardCheck,
  CircleAlert,
  Copy,
  CopyPlus,
  Eye,
  Footprints,
  Layers,
  Map as MapIcon,
  Magnet,
  Maximize,
  Move,
  Palette,
  Play,
  Redo2,
  RotateCw,
  Ruler,
  Search,
  Shapes,
  SlidersHorizontal,
  Sofa,
  Sparkles,
  Tag,
  Trash2,
  TriangleAlert,
  Undo2,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useProgress } from "@react-three/drei";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import {ActiveWorkspace} from "@/components/workspace/WorkspaceGate";
import {teamPath} from "@/lib/projectScope";
import type { ChangeEvent } from "react";
import AgentPanel from "@/components/event/AgentPanel";
import AppearancePanel, { type Appearance } from "./AppearancePanel";
import RevisionRender from "./RevisionRender";
import PlacementCheck from "./PlacementCheck";
import ReceptionComparison from "./ReceptionComparison";
import DesignIdeas, { type DesignIdea } from "./DesignIdeas";
import type { AgentPreview } from "@/components/event/AgentPanel";
import { CatalogIcon } from "@/components/event/CatalogIcon";
import { ScreenVideoForm } from "./ScreenVideoForm";
import LayoutScene from "@/components/event/LayoutScene";
import LayoutDimensions from "@/components/event/LayoutDimensions";
import TeamPropLibrary from "@/components/event/TeamPropLibrary";
import { FurnitureStock } from "@/components/event/FurnitureStock";
import { BookingStock } from "@/components/event/BookingStock";
import { AislePaths } from "@/components/event/AislePaths";
import { SightlineEditor } from "./SightlineEditor";
import WallAlignment from "@/components/event/WallAlignment";
import RepeatPlacement from "./RepeatPlacement";
import SeatArrayPanel from "@/components/SeatArrayPanel";
import { useSeatPlacement } from "./useSeatPlacement";
import InstallationHeight from "@/components/event/InstallationHeight";
import { DoorPassages } from "@/components/event/DoorPassages";
import { DoorSweepReport } from "@/components/venue/DoorSweepReport";
import { faceName, SeatDetail, seatStatus } from "@/components/venue/SeatAccess";
import { MeasuredPlan } from "@/components/venue/MeasuredPlan";
import type { ViewMode, ZoneRect, ZoomCommand } from "@/components/event/LayoutScene";
import ServiceForm from "@/components/event/ServiceForm";
import ReceptionServiceSetup from "./ReceptionServiceSetup";
import { DemandSection, PrecheckSection, RunFooter, SimulationSection, SimulationSummary, precheckSummary, useSimulation } from "@/components/event/SimulationPanel";
import { useConfirm } from "@/components/feedback/Confirm";
import { useToast } from "@/components/feedback/Toast";
import { Button, IconButton, LinkButton, cx } from "@/components/ui/Button";
import { CanvasOverlay } from "@/components/ui/Canvas";
import { Badge } from "@/components/ui/Data";
import { Checkbox } from "@/components/ui/Form";
import { Banner, EmptyState, PageSkeleton } from "@/components/ui/Notice";
import { Collapsible, Inspector, InspectorRow, SidePanel } from "@/components/ui/Surface";
import { SegmentedToggle } from "@/components/ui/Toggle";
import { NumberField, TextField } from "@/components/venue/Fields";
import { resolveVenueBundle } from "@/components/walkthrough/source";
import type { ResolvedVenueBundle } from "@/components/walkthrough/source";
import { ApiError, api } from "@/lib/api";
import type { AssetOut, DemandPlan, LayoutCommand, LayoutContext, LayoutObject, LayoutOut, Point, StockValue, Zone } from "@/lib/api";
import PlaceEvidence, { UnseenControl } from "../venue/PlaceEvidence";
import {
  CATALOG,
  CATALOG_GROUPS,
  COLOR_SWATCHES,
  DESTINATION_TYPES,
  catalogHeightChange,
  labelOf,
  makeObject,
  matchesCatalog,
  propAssetToCatalogItem,
} from "@/lib/catalog";
import type { CatalogGroupId, CatalogItem } from "@/lib/catalog";
import { fmtTime } from "@/lib/format";
import { newId } from "@/lib/plan-geometry";
import { insideRing } from "@/components/walkthrough/collision";
import { copyOffset, movable, moveSelection, quarterTurn } from "./selectionGeometry";
import "./studio-workbench.css";
import "./studio-actions.css";
import "./selection-tools.css";
import EventWorkflow from "./EventWorkflow";
import LayoutPulse from "./LayoutPulse";

// "현재 배치 그대로 둘러보기"는 누를 때만 불러옵니다. LayoutScene 자리를 대신 차지하고, GLB는 isolate()로 복제해 씁니다.
const Optimizer = dynamic(()=>import("./LayoutOptimizer"),{ssr:false});
const StartRehearsal = dynamic(()=>import("./StartRehearsal"),{ssr:false});
const Replay = dynamic(()=>import("@/components/PlaybackApp"),{ssr:false});
const LayoutWalkthrough = dynamic(() => import("@/components/walkthrough/ApiWalkthrough").then((m) => m.LayoutWalkthrough), {
  ssr: false,
  loading: () => <div className="ed-walk-loading et-caption et-muted">둘러보기를 준비하는 중…</div>,
});

const CinemaTour = dynamic(() => import("@/components/archviz/Tour"), {ssr:false});
type WalkStart = "fp" | "tp" | "building" | "film";
const BuildingWalkthrough = dynamic(() => import("@/components/walkthrough/ApiWalkthrough").then(m => m.BuildingWalkthrough), { ssr: false });
type EditStep = { revision: number; selection: string[] };
type CategoryFilter = "all" | CatalogGroupId | "custom" | "team";

function message(caught: unknown, fallback: string): string {
  return caught instanceof ApiError ? caught.message : fallback;
}

const round = (v: number) => Math.round(v * 100) / 100;
const NUDGE_M = 0.01;
const NUDGE_FAST_M = 0.1;
const ARROWS: Record<string, Point> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };

function rectPolygon([x0, y0, x1, y1]: ZoneRect): Point[] {
  return [
    [round(x0), round(y0)],
    [round(x1), round(y0)],
    [round(x1), round(y1)],
    [round(x0), round(y1)],
  ];
}

function zoneBox(zone: Zone): ZoneRect {
  const points = zone.polygon as Point[];
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function zoneArea(zone: Zone): number {
  const points = zone.polygon as Point[];
  let sum = 0;
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length];
    sum += p[0] * q[1] - q[0] * p[1];
  });
  return Math.abs(sum) / 2;
}

function typing(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement;
}

export default function LayoutEditor({ layoutId }: { layoutId: string }) {
  const team = useContext(ActiveWorkspace);
  const [openPaths, setOpenPaths] = useState(false);
  const modelSelectId = useId();
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [context, setContext] = useState<LayoutContext | null>(null);
  const [layout, setLayout] = useState<LayoutOut | null>(null);
  const [propAssets, setPropAssets] = useState<AssetOut[]>([]);
  const [bundle, setBundle] = useState<ResolvedVenueBundle | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savedDemand, setSavedDemand] = useState<DemandPlan | null>(null);
  const [draftDemand, setDraftDemand] = useState<DemandPlan | null>(null);
  const demand = draftDemand ?? savedDemand;
  const demandWrites = useRef(Promise.resolve());
  const demandRevision = useRef("");
  const demandGeneration = useRef(0);
  const [demandIsDefault, setDemandIsDefault] = useState(true);
  const [playingScreenId, setPlayingScreenId] = useState<string | null>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const [multi, setMulti] = useState(false);
  const selectedId = selection[0] ?? null;
  const setSelectedId = useCallback((id: string | null) => {
    setSelection(id ? [id] : []);
    setMulti(false);
  }, []);
  const picked = useMemo(() => {
    const ids = new Set(selection);
    return (layout?.doc.objects ?? []).filter(movable).filter(item => ids.has(item.id));
  }, [layout, selection]);
  const grouped = picked.length > 1;
  const [activity,setActivity]=useState<"setup"|"optimize"|"replay"|null>(null);
  const [runId,setRunId]=useState("");
  const [applying,setApplying]=useState(false);
  const overlay=useRef<HTMLDialogElement>(null);
  const closeActivity=()=>overlay.current?.close();
  const replay=(id:string)=>{setRunId(id);setActivity("replay");};
  useEffect(()=>{if(activity && !overlay.current?.open)overlay.current?.showModal();},[activity]);
  useEffect(()=>{
    if(!context || context.layout.id!==layoutId)return;
    const url=new URL(location.href);
    const mode=url.searchParams.get("mode");
    if(context.event && mode==="event")setActivity("optimize");
    else if(!context.event && mode==="setup")setActivity("setup");
    else return;
    url.searchParams.delete("mode");
    window.history.replaceState(window.history.state,"",url);
  },[context,layoutId]);
  const checkDialog = useRef<HTMLDialogElement>(null);
  const [placing, setPlacing] = useState<CatalogItem | null>(null);
  const [placingRotation, setPlacingRotation] = useState(0);
  const [repeatPlacement, setRepeatPlacement] = useState(false);
  const [drawingZone, setDrawingZone] = useState(false);
  const [selectedZoneId, setSelectedZoneId] = useState<string | null>(null);
  const [view, setView] = useState<ViewMode>("render");
  const [busy, setBusy] = useState(false);
  const [uploadingGlb, setUploadingGlb] = useState(false);
  const [pending, setPending] = useState(0);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [panel, setPanel] = useState<"left" | "right" | "event" | null>(null);
  const [editingReception, setEditingReception] = useState(false);
  const eventHeading = useRef<HTMLHeadingElement>(null);
  const canvasRef = useRef<HTMLElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const toolsButton = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const toolsHeading = useRef<HTMLHeadingElement>(null);
  const [showZones, setShowZones] = useState(false);
  const [showNarrow, setShowNarrow] = useState(false);
  const [showUnseen, setShowUnseen] = useState(false);
  const [magnetic, setMagnetic] = useState(true);
  const [showGap, setShowGap] = useState(true);
  const [showLabels, setShowLabels] = useState(false);
  const [showCeiling, setShowCeiling] = useState(false);
  const [showRoomProps, setShowRoomProps] = useState(false);
  const [zoom, setZoom] = useState<ZoomCommand | null>(null);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<CategoryFilter>("all");
  const [webgl, setWebgl] = useState(true);
  const [agentPreview, setPreview] = useState<AgentPreview | null>(null);
  const [ideas, setIdeas] = useState<DesignIdea[]>([]);
  const [ideaIndex, setIdeaIndex] = useState(0);
  const idea = ideas[ideaIndex]?.revision === layout?.revision ? ideas[ideaIndex] : undefined;
  const preview = idea ?? agentPreview;
  // Undefined closes the panel, null previews the original materials.
  const [appearance, setAppearance] = useState<Appearance | null>();
  const [compareFinish,setCompareFinish]=useState(false);
  const styling = appearance !== undefined;
  const styleButton = useRef<HTMLButtonElement>(null);
  const closeAppearance = useCallback(() => {
    setCompareFinish(false);
    setAppearance(undefined);
    window.requestAnimationFrame(() => styleButton.current?.focus({ preventScroll: true }));
  }, []);
  const [walk, setWalk] = useState<WalkStart | null>(null);
  const [sightId, setSightId] = useState<string>();
  const [walkStart, setWalkStart] = useState<WalkStart>("fp");
  const loading = useProgress((state) => state.active);

  const revision = useRef(0);
  const objects = useRef<LayoutObject[]>([]);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const undoStack = useRef<EditStep[]>([]);
  const redoStack = useRef<EditStep[]>([]);

  useEffect(() => {
    const hasGl = Boolean(document.createElement("canvas").getContext("webgl2") ?? document.createElement("canvas").getContext("webgl"));
    setWebgl(hasGl);
    const q = new URLSearchParams(window.location.search).get("view");
    if (!hasGl) setView("top");
    else if (q === "top" || q === "perspective" || q === "render") setView(q);
  }, []);

  const togglePanel = useCallback((side: "left" | "right" | "event") => {
    setPanel(current => current === side ? null : side);
    if (side === "event") document.querySelector<HTMLButtonElement>(".event-workflow button:nth-child(2)")?.focus();
    else (side === "left" ? addButton : toolsButton).current?.focus();
  }, []);

  useEffect(() => {
    if (panel === "left" && !window.matchMedia("(pointer: coarse)").matches) searchRef.current?.focus();
    if (panel === "right") toolsHeading.current?.focus();
    if (panel === "event") eventHeading.current?.focus({ preventScroll: true });
  }, [panel]);

  const returnToCanvas = useCallback(() => {
    setPanel(null);
    canvasRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (!context?.event || context.layout.id !== layoutId) return;
    const url = new URL(window.location.href);
    if (panel === "event") url.searchParams.set("panel", "event");
    else if (url.searchParams.get("panel") === "event") url.searchParams.delete("panel");
    url.searchParams.set("view", view);
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, "", url);
  }, [context, layoutId, panel, view]);

  const absorb = useCallback((next: LayoutOut) => {
    toast.dismissActions(layoutId);
    revision.current = next.revision;
    objects.current = next.doc.objects ?? [];
    setLayout(next);
  }, [layoutId, toast]);

  useEffect(() => () => toast.dismissActions(layoutId), [layoutId, toast]);

  useEffect(() => {
    let active = true;
    api
      .getLayout(layoutId)
      .then((loaded) => {
        if (!active) return;
        setContext(loaded);
        if (loaded.event && new URLSearchParams(window.location.search).get("panel") === "event") setPanel("event");
        setPropAssets(loaded.prop_assets ?? []);
        absorb(loaded.layout);
        const url = new URL(window.location.href);
        if (team && url.searchParams.get("teamView") === "walk") {
          const target = {venue:loaded.venue_id, layout:loaded.layout.id, revision:loaded.layout.revision};
          if (url.pathname + url.search === teamPath(target,"walk")) {
            setPanel(null);
            setOpenPaths(true);
            setWalk("film");
          } else toast.info("링크를 만든 뒤 배치가 변경됐어요. 현재 배치에서 경로를 확인해 주세요.");
        }
        // 이 공간 버전에 연결된 고화질 베이크 번들이 있으면 3D 렌더 모드에서 바로 얹습니다.
        setBundle(null);
        if (loaded.venue_geometry.floors[0]?.spaces.length) {
          resolveVenueBundle(loaded.venue_version_id,
            async () => (await api.venueWalkthrough(loaded.venue_version_id, loaded.layout.doc.floor_id ?? undefined)).walkthrough.geometry_sha256)
            .then(resolved => active && setBundle(resolved));
        }
        if (!loaded.event) return;
        return api.getDemand(loaded.event.id).then((out) => {
          if (!active) return;
          demandRevision.current = out.revision;
          setSavedDemand(out.doc);
          setDemandIsDefault(out.is_default);
        });
      })
      .catch((caught) => active && setLoadError(message(caught, "배치안을 불러오지 못했습니다. API 서버를 확인하세요.")));
    return () => {
      active = false;
    };
  }, [layoutId, absorb, team, toast]);

  const layoutRevision = layout?.revision;
  useEffect(() => { setPreview(null); setIdeas([]); }, [layoutRevision]);

  const stepHistoryRef = useRef<(kind: "undo" | "redo") => void>(() => {});

  /** 명령은 순서대로 하나씩 보내 항상 최신 리비전을 기준으로 적용합니다. */
  const send = useCallback(
    (commands: LayoutCommand[], kind: "edit" | "undo" | "redo" = "edit", undoLabel?: string, expectedRevision?: number) => {
      setPending((n) => n + 1);
      const task = queue.current.then(async () => {
        const before = revision.current;
        try {
          if (expectedRevision !== undefined && expectedRevision !== before) throw new Error("배치가 바뀌었습니다. 반복 배치를 다시 확인하세요.");
          const saved = await api.sendCommands(layoutId, before, commands);
          absorb(saved);
          for (const cmd of commands) {
            if (cmd.op !== "add_object" && cmd.op !== "update_object") continue;
            const input = cmd.op === "add_object" ? cmd.object : cmd;
            if (!input.model_asset_id) continue;
            const bound = saved.doc.objects.find(o => o.id === input.id)?.model_asset_id;
            if (!bound || bound === input.model_asset_id) continue;
            setPlacing(prev => prev?.modelAssetId === input.model_asset_id && prev
              ? { ...prev, id: `glb_${bound}`, modelAssetId: bound } : prev);
          }
          setSavedAt(new Date());
          if (kind === "edit") {
            undoStack.current.push({ revision: before, selection });
            redoStack.current = [];
          }
          if (undoLabel) toast.success(undoLabel, { action: { scope: layoutId, label: "실행 취소", onClick: () => {
            if (revision.current === saved.revision) stepHistoryRef.current("undo");
          } } });
          return true;
        } catch (caught) {
          toast.error(message(caught, "변경을 적용하지 못했습니다."), kind === "edit" && expectedRevision === undefined ? { action: { label: "다시 시도", onClick: () => void send(commands, kind, undoLabel) } } : undefined);
          return false;
        } finally {
          setPending((n) => n - 1);
        }
      });
      queue.current = task;
      return task;
    },
    [absorb, layoutId, toast, selection],
  );

  const eventId = context?.event?.id;
  const saveDemand = useCallback(
    async (next: DemandPlan) => {
      if (!eventId) return;
      const generation = demandGeneration.current;
      setDraftDemand(next);
      // Each PUT replaces the whole document. Keep successive edits in the order shown.
      const write = demandWrites.current.catch(() => {}).then(async () => {
        if (generation !== demandGeneration.current || !demandRevision.current) {
          throw new ApiError(409, "최신 참가자 계획을 확인한 뒤 다시 입력하세요.");
        }
        try {
          const saved = await api.putDemand(eventId, next, demandRevision.current);
          demandRevision.current = saved.revision;
          setSavedDemand(saved.doc);
          setDemandIsDefault(false);
          setSavedAt(new Date());
        } catch (error) {
          if (!(error instanceof ApiError) || error.status !== 409) throw error;
          try {
            const latest = await api.getDemand(eventId);
            demandRevision.current = latest.revision;
            setSavedDemand(latest.doc);
            setDemandIsDefault(latest.is_default);
          } catch {
            throw new ApiError(409, "다른 담당자가 저장했습니다. 연결을 확인하고 행사를 다시 열어 주세요.");
          } finally {
            // Edits queued while fetching also used the outdated document.
            demandGeneration.current++;
            setDraftDemand(null);
          }
          throw new ApiError(409, "다른 담당자가 먼저 저장해 최신 참가자 계획을 불러왔습니다. 변경할 항목을 다시 입력하세요.");
        }
      });
      demandWrites.current = write;
      try {
        await write;
      } finally {
        if (write === demandWrites.current) setDraftDemand(null);
      }
    },
    [eventId],
  );

  const restoring = useRef(false);
  const stepHistory = useCallback(
    (kind: "undo" | "redo") => {
      const [from, to] = kind === "undo" ? [undoStack, redoStack] : [redoStack, undoStack];
      if (pending || restoring.current || preview || styling || busy) return;
      const step = from.current.at(-1);
      if (!step) return;
      const previous = revision.current;
      restoring.current = true;
      void send([{ op: "restore_revision", number: step.revision }], kind, undefined, previous).then(ok => {
        if (ok) {
          from.current.pop();
          to.current.push({ revision: previous, selection });
          const existing = new Set(objects.current.map(o => o.id));
          setSelection(step.selection.filter(id => existing.has(id)));
          setSelectedZoneId(null);
          setMulti(false);
          setPlacing(null);
          setDrawingZone(false);
        }
        restoring.current = false;
      });
    },
    [send, pending, preview, styling, busy, selection],
  );
  stepHistoryRef.current = stepHistory;

  const selected = useMemo(() => layout?.doc.objects?.find((o) => o.id === selectedId) ?? null, [layout, selectedId]);
  const screenSelected = selected?.footprint.shape === "rect" && (selected.type === "screen" || selected.model_preset === "screen");
  const projecting = screenSelected && selected?.video_url && selected.id === playingScreenId &&
    view === "render" && !walk && !styling && !preview && !idea;
  useEffect(() => {
    if (!projecting) setPlayingScreenId(null);
  }, [projecting]);
  const offerArray = !panel && !preview && webgl && !styling && !drawingZone && !placing &&
    !projecting && !walk && !activity && view === "top" && (picked.length === 1 || picked.length >= 3);
  const array = useSeatPlacement(layout, picked, offerArray);
  const zones = useMemo(() => (layout?.doc.zones ?? []) as Zone[], [layout]);
  const selectedZone = zones.find((z) => z.id === selectedZoneId) ?? null;

  const deleteObject = useCallback((item: LayoutObject) => {
    if (pending || busy || preview || restoring.current) return;
    const targets = grouped ? picked : [item];
    void send(targets.map(o => ({ op: "delete_object", id: o.id })), "edit",
      grouped ? `가구 ${targets.length}개 삭제` : `삭제 완료 · ${item.label}`).then(ok => {
      if (ok) setSelection(ids => ids.filter(id => !targets.some(o => o.id === id)));
    });
  }, [picked, grouped, pending, busy, preview, send]);

  const duplicateObject = useCallback((item: LayoutObject) => {
    if (pending || busy || preview || restoring.current || !movable(item)) return;
    const targets = grouped ? picked : [item];
    const spaces = context?.venue_geometry.floors[0]?.spaces ?? [];
    const offset = copyOffset(targets, objects.current, ([x, y]) =>
      !spaces.length || spaces.some(space => insideRing(space.boundary, { x, y }, true)));
    if (!offset) {
      toast.info("주변에 복제할 빈자리가 없습니다. 가구를 옮긴 뒤 다시 시도하세요.");
      return;
    }
    const copies = targets.map(source => ({
      ...source,
      id: newId(source.model_preset || source.type),
      label: `${source.label} 복사`,
      repeat_position: null,
    }));
    // The server moves all operating points with each copy in the same saved revision.
    const changes: LayoutCommand[] = copies.map(object => ({ op: "add_object", object }));
    void send([...changes, ...moveSelection(copies, offset)], "edit",
      grouped ? `가구 ${copies.length}개 복제` : `복제 완료 · ${item.label}`).then(ok => {
      if (ok) setSelection(current => current === selection ? copies.map(o => o.id) : current);
    });
  }, [grouped, picked, selection, pending, busy, context, preview, send, toast]);

  const rotateSelection = useCallback((clockwise = true) => {
    if (pending || busy || preview || restoring.current) return;
    const changes = quarterTurn(picked, clockwise);
    if (changes.length) void send(changes);
  }, [picked, pending, busy, preview, send]);

  const deleteZone = useCallback(
    async (zone: Zone) => {
      const result = await confirm({
        title: `구역 ${zone.label}을(를) 삭제할까요?`,
        body: (
          <>
            면적 {zoneArea(zone).toFixed(1)}㎡ 구역이 배치안에서 빠집니다. 이미 실행한 결과와 현장 측정값은 그대로 남지만, 이 구역의 측정값은 다음 비교에서 제외됩니다.
          </>
        ),
        confirmLabel: "구역 삭제",
      });
      if (!result.confirmed) return;
      setSelectedZoneId(null);
      await send([{ op: "delete_zone", id: zone.id }]);
      toast.success(`구역 ${zone.label}을(를) 삭제했습니다`);
    },
    [confirm, send, toast],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (walk || activity || event.isComposing || event.defaultPrevented || (event.target instanceof Element && event.target.closest("dialog[open]"))) return;
      if (array.active) {
        if (event.key === "Escape" && !pending) setSelectedId(null);
        return;
      }
      if (idea) {
        if (event.key === "Escape" && pending === 0) setIdeas([]);
        return;
      }
      if (styling) {
        if (event.key === "Escape" && pending === 0) closeAppearance();
        return;
      }
      if (preview) {
        if (event.key === "Escape") setPreview(null);
        return;
      }
      if (event.key === "Escape" && panel) {
        togglePanel(panel);
        return;
      }
      if (typing(event.target) || (event.target instanceof HTMLElement && event.target.isContentEditable)) return;
      const modifier = event.ctrlKey || event.metaKey;
      if (modifier && (event.code === "KeyZ" || event.code === "KeyY")) {
        event.preventDefault();
        stepHistory(event.shiftKey || event.code === "KeyY" ? "redo" : "undo");
      } else if (modifier && event.code === "KeyD" && selected) {
        event.preventDefault();
        if (!event.repeat) duplicateObject(selected);
      } else if (event.key === "Escape") {
        setPlacing(null);
        setPlacingRotation(0);
        setDrawingZone(false);
        setSelectedId(null);
        setSelectedZoneId(null);
      } else if (modifier || event.altKey || busy || pending || restoring.current) return;
      else if (event.key === "[") {
        togglePanel("left");
      } else if (event.key === "]") {
        togglePanel("right");
      } else if (event.key === "?") {
        setPanel("right");
        window.requestAnimationFrame(() => {
          const guide = document.getElementById("studio-view-options");
          if (guide instanceof HTMLDetailsElement) {
            guide.open = true;
            guide.querySelector("summary")?.focus();
          }
        });
      } else if (placing && placing.shape !== "circle" && event.code === "KeyR") {
        event.preventDefault();
        if (!event.repeat) setPlacingRotation((deg) => (deg + (event.shiftKey ? 90 : 270)) % 360);
      } else if (!selected && selectedZone && (event.key === "Delete" || event.key === "Backspace")) {
        void deleteZone(selectedZone);
      } else if (selected && (event.key === "Delete" || event.key === "Backspace")) {
        deleteObject(selected);
      } else if (selected && selected.footprint.shape !== "polygon" && ARROWS[event.key]) {
        event.preventDefault();
        const [dx, dy] = ARROWS[event.key];
        const step = event.shiftKey ? NUDGE_FAST_M : NUDGE_M;
        void send(moveSelection(picked, [dx * step, dy * step]));
      } else if (selected && event.code === "KeyR" && !event.repeat) {
        rotateSelection(!event.shiftKey);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [walk, panel, placing, selected, selectedZone, send, stepHistory, deleteObject, duplicateObject, deleteZone, togglePanel, styling, pending, closeAppearance, idea, picked, busy, preview, rotateSelection, setSelectedId, activity, array.active]);

  async function duplicateLayout() {
    if (!context || !layout) return;
    setBusy(true);
    try {
      const siblings = context.layouts.filter(item => (item.floor_id ?? null) === (layout.doc.floor_id ?? null));
      const letter = String.fromCharCode(65 + siblings.length);
      const name = (context.floors.length > 1 ? context.venue_geometry.floors[0].name + " " : "") + `배치안 ${letter}`;
      const created = context.event
        ? await api.createLayout(context.event.id, name, layout.id)
        : await api.createDesignLayout(context.venue_version_id, name, layout.id);
      toast.success(`${layout.name}을(를) 복제해 배치안 ${letter}를 만들었습니다`);
      router.push(`/layouts/${created.id}`);
    } catch (caught) {
      toast.error(message(caught, "배치안을 복제하지 못했습니다."));
      setBusy(false);
    }
  }

  async function uploadPropGlb(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !context) return;
    setUploadingGlb(true);
    try {
      const asset = await api.uploadAsset(context.venue_id, "prop_glb", file);
      setPropAssets((prev) => [asset, ...prev]);
      const item = propAssetToCatalogItem(asset);
      setCategory("all");
      setSearch("");
      setPlacing(item);
      setPlacingRotation(0);
      setDrawingZone(false);
      setSelectedId(null);
      returnToCanvas();
      toast.success(`3D 모델 '${item.label}'을(를) 불러왔습니다`, { sub: "캔버스에서 원하는 위치를 클릭해 바로 배치하세요." });
    } catch (caught) {
      toast.error(message(caught, ".glb 3D 모델을 올리지 못했습니다."));
    } finally {
      setUploadingGlb(false);
    }
  }

  const floor = context?.venue_geometry.floors[0];
  const sim = useSimulation({
    enabled: Boolean(context?.event),
    layoutId,
    revision: layout?.revision ?? 0,
    doc: layout?.doc ?? null,
    floor: floor ?? null,
    demand: savedDemand,
    savingDemand: draftDemand !== null,
    onDemand: saveDemand,
  });

  const [matched,setMatched]=useState<{revision:number;run:string;guests:number}|null>(null);
  const restoredBatch=useRef("");
  useEffect(()=>{
    if(!context?.event || !layout || !layout.revision)return;
    let active=true;
    const source=layout;
    async function restoreSelection(){
      // Only offer a recording for the exact furniture and finishes that were simulated.
      const batch=sim.baseline;
      if(!batch){
        if(new URLSearchParams(location.search).has("baseline"))return;
        const study=await api.designStudy(layoutId);
        if(!active || !study || study.spec.revision+1!==source.revision)return;
        const match=study.options.find(o=>o.batch_id && JSON.stringify(o.layout)===JSON.stringify(source.doc));
        if(match?.batch_id){
          const row=await api.getBatch(match.batch_id);
          if(active)sim.setBaseline(row);
        }
        return;
      }
      const info=(batch.trust as {optimization?:{source:string;spec:import("@/lib/api").OptimizationSpec}}|null)?.optimization;
      if(info?.source!==layoutId || info.spec.revision+1!==source.revision || !batch.representative_run_id)return;
      const candidate=await api.layoutRevision(batch.layout_id,batch.layout_revision);
      if(!active || JSON.stringify(candidate.doc)!==JSON.stringify(source.doc))return;
      setMatched({revision:source.revision,run:batch.representative_run_id,guests:info.spec.plan.participants});
      if(restoredBatch.current!==batch.id && !sim.rehearsal.plan){
        sim.rehearsal.change(info.spec.plan);
        sim.setRunCount(String(batch.run_count));
      }
      restoredBatch.current=batch.id;
    }
    restoreSelection().catch(()=>{if(active)toast.error("선택안의 재생 정보를 확인하지 못했습니다.");});
    return ()=>{active=false;};
  },[layoutId,layout?.revision,context?.event?.id,sim.baseline]);
  const chosen=matched && matched.revision===layout?.revision?matched.run:null;
  const applyAgent = (next: LayoutOut, label: string) => {
    undoStack.current.push({ revision: revision.current, selection });
    redoStack.current = [];
    absorb(next);
    setSavedAt(new Date());
    setSelectedId(null);
    toast.success(`AI 제안 ‘${label}’ 적용 완료`, { action: { scope: layoutId, label: "실행 취소", onClick: () => {
      if (revision.current === next.revision) stepHistoryRef.current("undo");
    } } });
  };

  const followBatch = (batchId: string) => {
    api
      .getBatch(batchId)
      .then((created) => {
        sim.adopt(created);
        toast.info(`시뮬레이션을 시작했습니다 (최대 ${created.run_count}회)`, { sub: "결과가 안정되면 8회 이후 일찍 끝납니다. 다른 작업을 계속해도 됩니다." });
      })
      .catch((caught) => toast.error(message(caught, "실행 상태를 확인하지 못했습니다.")));
  };

  const customCatalog = useMemo(() => propAssets.map(propAssetToCatalogItem), [propAssets]);

  if (loadError) return <EmptyState tone="error" icon={<CircleAlert className="et-ico" />} title="배치안을 열지 못했습니다" text={loadError} action={<Button onClick={() => window.location.reload()}>다시 불러오기</Button>} />;
  if (!context || !layout || !floor) return <PageSkeleton />;

  const inventory = {
    rows: layout.stock ?? [],
    bookedEvent: Boolean(context.event),
    onSave(key: string, value: StockValue) {
      setLayout(current => current && { ...current, stock: current.stock?.map(row =>
        row.model_key === key && value.revision >= row.revision ? { ...row, ...value } : row) });
    },
    async onConflict() {
      const number = revision.current;
      const fresh = await api.layoutRevision(layoutId, number);
      setLayout(current => current && current.revision === number ? { ...current, stock: fresh.stock } : current);
    },
  };
  const report = layout.report;
  const sightResult = report.sightlines?.find(r => r.id === sightId && r.observer && r.target);
  const sightLine = layout.doc.sightlines?.find(s => s.id === sightId);
  const selectedSeats = report.seat_access?.rows.find(row => row.object_id === selectedId);
  const issues = [...report.issues, ...(layout.stock ?? []).flatMap(row =>
    row.quantity != null && row.required > row.quantity ? [{
      severity: "warning", code: context.event ? "팀 보유량" : "집기 조달", ref: null,
      message: `${row.label} ${row.required - row.quantity}개 추가 필요 · 배치 ${row.required}개 / 팀 보유 ${row.quantity}개`,
    }] : [])];
  const errors = issues.filter((i) => i.severity === "error");
  const warnings = issues.filter((i) => i.severity === "warning");
  const footprint = selected?.footprint.shape === "rect" ? selected.footprint : undefined;
  const circle = selected?.footprint.shape === "circle" ? selected.footprint : undefined;
  const size = footprint?.size as Point | undefined;
  const center = (footprint?.center ?? circle?.center) as Point | undefined;
  const glbUrl = context.glb_artifact_id ? api.artifactUrl(context.glb_artifact_id)
    : floor?.spaces.length && !layout.report.issues.some(i => i.severity === "error" && i.code.startsWith("G-"))
      ? api.revisionRoomUrl(layoutId, context.layout.revision) : null;
  const locked = context.venue_tier !== "standard";
  const bookingFloorIds = new Set(context.layouts.map(item => item.floor_id ?? context.floors[0].id));
  const editableFloors = context.event ? context.floors.filter(item => bookingFloorIds.has(item.id)) : context.floors;
  const sameFloorLayouts = context.layouts.filter(item => (item.floor_id ?? null) === (layout.doc.floor_id ?? null));
  const copySource = context.approved_copy_source;

  const visibleBuiltin = CATALOG.filter(
    (item) => (category === "all" || category === item.group) && matchesCatalog(item, search),
  );
  const visibleCustom = customCatalog.filter(
    (item) => (category === "all" || category === "custom" || (item.edition && item.group === category)) && matchesCatalog(item, search),
  );

  const validationSummary = errors.length ? (
    <Badge tone="danger" icon={<CircleAlert className="et-ico" />}>오류 {errors.length}</Badge>
  ) : warnings.length ? (
    <Badge tone="warning" icon={<TriangleAlert className="et-ico" />}>경고 {warnings.length}</Badge>
  ) : (
    <Badge tone="success" icon={<Check className="et-ico" />}>통과</Badge>
  );

  const openSection = (id: string) => {
    setPanel("right");
    window.requestAnimationFrame(() => {
      const button = document.querySelector<HTMLButtonElement>(`#sec-${id} > button`);
      if (button?.getAttribute("aria-expanded") === "false") button.click();
      button?.focus();
      button?.scrollIntoView({ block: "start" });
    });
  };

  const playScreen = () => {
    if (!selected || !webgl) return;
    setView("render");
    setPlayingScreenId(selected.id);
    returnToCanvas();
  };

  const startWalk = () => {
    setPlacing(null);
    setDrawingZone(false);
    setPanel(null);
    setWalk(walkStart);
  };

  const finishWalk = () => {
    if (openPaths) {
      setOpenPaths(false);
      window.history.replaceState(window.history.state, "", window.location.pathname);
    }
    setSightId(undefined);
    setWalk(null);
    // The canvas container survives the switch. Resume keyboard editing on the same selection.
    canvasRef.current?.focus({ preventScroll: true });
  };

  function chooseCatalogItem(item: CatalogItem) {
    setPlacing(placing?.id === item.id ? null : item);
    setPlacingRotation(0);
    setDrawingZone(false);
    setSelectedId(null);
    returnToCanvas();
  }

  return (
    <div className="ed-shell studio-workbench" data-walking={Boolean(walk)} data-panel={panel ?? undefined}>
      <dialog ref={overlay} className="studio-activity" data-mode={activity}
        aria-label={activity==="setup"?"행사 만들기":activity==="replay"?"3D 시뮬레이션":"자동 배치"}
        onCancel={e=>{if(applying)e.preventDefault();}} onClose={()=>setActivity(null)}>
        {activity==="setup" && <StartRehearsal context={context} layout={layout} view={view} close={closeActivity}/>}
        {activity==="optimize" && <Optimizer layoutId={layoutId} close={closeActivity} onApplying={setApplying}
          applied={async (id,spec)=>{
            const fresh=await api.getLayout(layoutId);
            setContext(fresh);
            applyAgent(fresh.layout,"자동 배치");
            sim.rehearsal.change(spec.plan);
            sim.setScenarioId("base");
            sim.setRunCount("3");
            const url=new URL(location.href);
            url.searchParams.set("baseline",id);
            window.history.replaceState(null,"",url);
            api.getBatch(id).then(sim.setBaseline).catch(()=>toast.error("비교 기준을 불러오지 못했습니다."));
            closeActivity();
            setPanel(null);
          }}/>}
        {activity==="replay" && <Replay runUrl={"/api/v1/simulation-runs/"+runId+"/playback"} title={context.event?.name??layout.name} onClose={closeActivity}/>}
      </dialog>
      {!walk && !styling && !idea && <header className="studio-header">
        <Link href={`/venue-versions/${context.venue_version_id}${context.floors.length > 1 ? "?floor=" + encodeURIComponent(floor.id) : ""}`} className="et-btn et-btn--icon" aria-label="공간 페이지로" title="공간 등록·검수 화면으로">
          <ArrowLeft className="et-ico" aria-hidden="true" />
        </Link>
        <div className="ed-title">
          <span className="et-topbar__sub">
            {context.event ? `${context.event.event_date} · ${chosen ? "리허설 " + matched?.guests : savedDemand?.total_participants ?? context.event.expected_participants}명` : context.venue_name}
            {context.floors.length > 1 && ` · ${floor.name}`}
          </span>
          <h1>{context.event?.name ?? layout.name}</h1>
        </div>
        {context.event && <EventWorkflow editor={`/layouts/${layout.id}?view=${view}`}
          operations={`/layouts/${layout.id}?view=${view}&panel=event`}
          active={panel === "event" ? "event" : "layout"} running={sim.running} stale={sim.stale}
          result={sim.batch && ["succeeded", "degraded"].includes(sim.batch.status) && !pending && !preview && !array.active
            ? `/simulation-batches/${sim.batch.id}?editorView=${view}` : undefined}
          openLayout={returnToCanvas} openEvent={() => setPanel("event")} />}
        <div className="studio-history">
          <span className="et-caption et-muted ed-saved" aria-live="polite">
            {pending > 0 || draftDemand ? (
              "저장 중…"
            ) : savedAt ? (
              <>
                <Check className="et-ico et-ico--sm ed-ok" aria-hidden="true" /><span title={fmtTime(savedAt)}>저장됨 · r{layout.revision}</span>
              </>
            ) : (
              <>
                <Check className="et-ico et-ico--sm ed-ok" aria-hidden="true" /> 저장됨 · r{layout.revision}
              </>
            )}
          </span>
          <IconButton icon={<Undo2 className="et-ico" />} label="되돌리기" shortcut="Ctrl Z" disabled={!!pending || !!preview || styling || busy || array.active || undoStack.current.length === 0} onClick={() => stepHistory("undo")} />
          <IconButton icon={<Redo2 className="et-ico" />} label="다시 실행" shortcut="Ctrl Shift Z" disabled={!!pending || !!preview || styling || busy || array.active || redoStack.current.length === 0} onClick={() => stepHistory("redo")} />
        </div>
      </header>}

      <div className="ed-body">
        <SidePanel
          side="left"
          title="3D 가구 · 소품"
          shortcut="["
          collapsed={panel !== "left"}
          onToggle={() => togglePanel("left")}
          footer={
            <div className="et-stack" style={{ gap: 6 }}>
              <label className={cx("et-btn et-btn--secondary et-btn--sm et-btn--block tr-file", uploadingGlb && "is-busy")} title="Sketchfab, Blender 등에서 만든 .glb 3D 가구·소품 파일을 올려 배치합니다">
                {uploadingGlb ? <span className="et-spinner" aria-hidden="true" /> : <Upload className="et-ico et-ico--sm" aria-hidden="true" />}
                {uploadingGlb ? "모델 업로드 중…" : "내 3D 모델(.glb) 올리기"}
                <input type="file" accept=".glb" onChange={(e) => void uploadPropGlb(e)} disabled={uploadingGlb} />
              </label>
              <Button
                size="sm"
                className="et-btn--block"
                icon={<Shapes className="et-ico et-ico--sm" />}
                aria-pressed={drawingZone}
                variant={drawingZone ? "primary" : "secondary"}
                onClick={() => {
                  setDrawingZone(!drawingZone);
                  setPlacing(null);
                  setSelectedId(null);
                  returnToCanvas();
                }}
              >
                {drawingZone ? "구역 그리기 끝내기" : `혼잡 구역 그리기 (${zones.length})`}
              </Button>
            </div>
          }
        >
          {context.place_evidence?.coverage && <UnseenControl coverage={context.place_evidence.coverage}
            shown={showUnseen} onToggle={setShowUnseen}/>}
          {context.place_evidence && <PlaceEvidence evidence={context.place_evidence} saved/>}
          <DesignIdeas key={layout.revision} layout={layout} floor={floor} baked={Boolean(bundle) || !webgl}
            disabled={busy || pending > 0 || Boolean(preview)} show={choices => {
              if (revision.current !== choices[0].revision) return;
              setPlacing(null); setDrawingZone(false); setSelectedId(null); setSelectedZoneId(null);
              setIdeas(choices); setIdeaIndex(0); returnToCanvas();
            }}/>
          <div className="ed-catalog">
            <div className="ed-search">
              <Search className="et-ico et-ico--sm" aria-hidden="true" />
              <input
                className="et-input et-input--sm"
                ref={searchRef}
                placeholder="의자, 테이블, 소파, 조명 검색…"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                aria-label="3D 가구·소품 검색"
              />
              {search && (
                <button type="button" className="ed-search__clear" onClick={() => setSearch("")} aria-label="검색어 지우기">
                  <X className="et-ico et-ico--sm" aria-hidden="true" />
                </button>
              )}
            </div>

            {context.team_catalog_enabled && context.event && <BookingStock key={`${layout.id}-${layout.revision}`}
              event={context.event} layout={layout} floorName={floor.name} inventory={inventory}
              disabled={busy || pending > 0 || Boolean(preview)} />}
            <div className="ed-cat-pills" role="tablist" aria-label="가구 카테고리">
              {(
                [
                  ["all", "전체"],
                  ...(context.team_catalog_enabled ? ([["team", "팀 카탈로그"]] as const) : []),
                  ["seating", "의자·좌석"],
                  ["tables", "테이블"],
                  ["program", "무대·파티"],
                  ["entry", "접수·운영"],
                  ["decor", "소품·조명"],
                  ...(customCatalog.length > 0 ? ([["custom", `내 모델(${customCatalog.length})`]] as const) : []),
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={category === id}
                  className={cx("ed-cat-pill", category === id && "is-active")}
                  onClick={() => setCategory(id)}
                >
                  {label}
                </button>
              ))}
            </div>

            {placing && (
              <div className="ed-placing-bar">
                <span>
                  <b>{placing.label}</b> 배치 중 {placing.shape !== "circle" && `(${placingRotation}°)`}
                </span>
                <div className="ed-placing-bar__acts">
                  {placing.shape !== "circle" && <button type="button" className="et-link" onClick={() => setPlacingRotation((d) => (d + 270) % 360)}>
                    회전
                  </button>}
                  <button
                    type="button"
                    className="et-link"
                    onClick={() => {
                      setPlacing(null);
                      setPlacingRotation(0);
                    }}
                  >
                    종료
                  </button>
                </div>
              </div>
            )}

            {category === "team" && <TeamPropLibrary key={context.venue_id}
              venueId={context.venue_id} assets={propAssets} search={search} onRefresh={setPropAssets}
              onPlace={asset => {
                setPropAssets(prev => [asset, ...prev.filter(row => row.id !== asset.id)]);
                chooseCatalogItem(propAssetToCatalogItem(asset));
              }} />}
            {category === "team" && <FurnitureStock {...inventory} />}
            {visibleCustom.length > 0 && (
              <div>
                <div className="ed-cat-h">내 3D 모델 (.glb)</div>
                {visibleCustom.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="et-catalog-item"
                    aria-pressed={placing?.id === item.id}
                    onClick={() => chooseCatalogItem(item)}
                  >
                    <span className="et-catalog-item__sw">
                      <Box className="et-ico et-ico--sm" aria-hidden="true" />
                    </span>
                    <span className="ed-cat-label">{item.label}</span>
                    <small>{item.edition ? `v${item.edition}` : "GLB"}</small>
                  </button>
                ))}
              </div>
            )}

            {CATALOG_GROUPS.map((group) => {
              const items = visibleBuiltin.filter((item) => item.group === group.id);
              if (items.length === 0) return null;
              return (
                <div key={group.id}>
                  <div className="ed-cat-h">{group.label}</div>
                  {items.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="et-catalog-item"
                      aria-pressed={placing?.id === item.id}
                      onClick={() => chooseCatalogItem(item)}
                    >
                      <span className="et-catalog-item__sw" style={{ borderColor: item.color }}>
                        <CatalogIcon type={item.modelPreset} small />
                        <span className="ed-cat-dot" style={{ background: item.color }} aria-hidden="true" />
                      </span>
                      <span className="ed-cat-label">{item.label}</span>
                      <small>
                        {item.size[0]}×{item.size[1]}
                      </small>
                    </button>
                  ))}
                </div>
              );
            })}
            {category !== "team" && visibleBuiltin.length === 0 && visibleCustom.length === 0 && (
              <p className="et-caption et-muted ed-pad">
                &ldquo;{search}&rdquo;에 맞는 3D 가구·소품이 없습니다. 아래 버튼으로 직접 .glb 모델을 올릴 수도 있습니다.
              </p>
            )}
          </div>
        </SidePanel>

        <section ref={canvasRef} className="ed-canvas et-canvas" aria-label="3D 공간 꾸미기 및 배치 캔버스" tabIndex={0}>
          {walk === "film" ? <CinemaTour source={{floor, doc:layout.doc, title:layout.name,
            sync:team ? {venue:context.venue_id,layout:layout.id,revision:layout.revision} : undefined,openPaths,
            basis:context.venue_name+" · "+floor.name+" · r"+layout.revision}} onClose={finishWalk}/> :
            walk === "building" ? <BuildingWalkthrough layoutId={layout.id} revision={layout.revision} floorId={layout.doc.floor_id} onClose={finishWalk} /> : walk && glbUrl ? (
            <LayoutWalkthrough
              layoutId={layout.id}
              venueVersionId={context.venue_version_id}
              revision={layout.revision}
              doc={layout.doc}
              floor={floor}
              glbUrl={glbUrl}
              initialMode={walk}
              onSaveTour={(stops) => send([{ op: "set_tour", stops }], "edit", "투어 경로를 저장했습니다")}
              sight={sightLine && sightResult ? {label:sightLine.label,result:sightResult} : undefined}
              onClose={finishWalk}
            />
          ) : (
            <>
              <LayoutScene
                playingScreenId={projecting ? playingScreenId : null}
                onStopScreen={() => setPlayingScreenId(null)}
                floor={floor}
                glbUrl={glbUrl}
                bundle={bundle}
                doc={styling ? compareFinish ? layout.doc : { ...layout.doc, appearance } : preview?.doc ?? array.plan?.doc ?? layout.doc}
                report={preview?.report ?? array.checked?.report ?? report}
                selectedId={preview || styling || projecting || array.active ? null : selectedId}
                selection={preview || styling || projecting ? [] : array.plan?.ids ?? selection}
                multi={multi}
                locked={busy || !!pending || !!preview || styling || !!projecting || array.active}
                selectedZoneId={preview || styling ? null : selectedZoneId}
                placing={preview || styling ? null : placing}
                placingRotation={placingRotation}
                drawingZone={preview || styling ? false : drawingZone}
                view={styling || (idea && webgl) ? "render" : view}
                magnetic={magnetic}
                showGap={showGap && !array.active}
                showZones={showZones}
                showNarrow={showNarrow}
                placeStructure={!!context.place_evidence?.coverage}
                unseen={showUnseen && !styling && !projecting && !preview ? context.place_evidence?.coverage?.unseen : undefined}
                showLabels={!projecting && !array.active && showLabels}
                showCeiling={showCeiling}
                showRoomProps={showRoomProps}
                zoom={zoom}
                onSelect={(id, toggle) => {
                  if (styling || preview || pending || busy || array.active) return;
                  if (toggle && id && layout.doc.objects.some(o => o.id === id && movable(o))) {
                    setSelection(ids => ids.includes(id) ? ids.filter(key => key !== id) : [...picked.map(o => o.id), id]);
                  } else setSelectedId(id);
                  if (id) setSelectedZoneId(null);
                }}
                onMove={async (id, target) => {
                  if (preview || styling || busy || pending) return false;
                  const anchor = picked.find(o => o.id === id);
                  if (!anchor) return false;
                  const [x, y] = anchor.footprint.center;
                  const changes = moveSelection(picked, [target[0] - x, target[1] - y]);
                  return changes.length ? send(changes) : false;
                }}
                onRotate={async (id, rotation_deg) => {
                  if (view !== "perspective" || preview || styling || busy || pending ||
                      picked.length !== 1 || picked[0].id !== id || picked[0].footprint.shape !== "rect") return false;
                  return send([{ op: "rotate_object", id, rotation_deg }]);
                }}
                onResize={(id, center, size) =>
                  !styling && !preview && void send([
                    { op: "resize_object", id, size },
                    { op: "move_object", id, center },
                  ])
                }
                onPlace={(point) => {
                  if (!placing) return;
                  const count = objects.current.filter(o => placing.modelAssetId
                    ? o.model_asset_id === placing.modelAssetId : (o.model_preset ?? o.type) === placing.modelPreset).length;
                  const object = makeObject(placing, point, count, placingRotation, floor);
                  void send([{ op: "add_object", object }]);
                  if (!repeatPlacement) {
                    setPlacing(null);
                    setPlacingRotation(0);
                  }
                  setSelectedId(object.id);
                }}
                onDrawZone={(rect) => {
                  const zone = { id: `zone_${Math.random().toString(36).slice(2, 10)}`, label: `구역 ${zones.length + 1}`, polygon: rectPolygon(rect) };
                  void send([{ op: "add_zone", zone }]);
                  setDrawingZone(false);
                  setSelectedZoneId(zone.id);
                }}
              />
              {idea && <div className="studio-context idea-controls">
                <strong aria-live="polite">미리보기 {ideaIndex + 1}/{ideas.length} · {idea.label}</strong>
                <small>{idea.note}</small>
                <button type="button" disabled={pending > 0} onClick={() => setIdeas([])}>취소</button>
                {ideas.length > 1 && <button type="button" disabled={pending > 0}
                  onClick={() => setIdeaIndex(i => (i + 1) % ideas.length)}>다른 위치</button>}
                <button type="button" className="idea-apply" disabled={pending > 0}
                  onClick={() => void send(idea.commands, "edit", "추천안을 적용했습니다", idea.revision)}>이대로 적용</button>
              </div>}
              {preview && !idea && (
                <CanvasOverlay position="tc">
                  <div className="ed-preview" role="status">
                    <Sparkles className="et-ico et-ico--sm" aria-hidden="true" />
                    미리보기 · {preview.label} · 승인 전에는 저장되지 않습니다
                    <Button size="sm" variant="ghost" onClick={() => setPreview(null)}>
                      끄기
                    </Button>
                  </div>
                </CanvasOverlay>
              )}
              {!panel && !preview && webgl && !styling && (
                <div className="studio-zoom" role="group" aria-label="화면 배율">
                  <button type="button" aria-label="확대" title="확대" onClick={() => setZoom({ kind: "in", n: Date.now() })}><ZoomIn size={18} aria-hidden="true" /></button>
                  <button type="button" aria-label="축소" title="축소" onClick={() => setZoom({ kind: "out", n: Date.now() })}><ZoomOut size={18} aria-hidden="true" /></button>
                  <button type="button" aria-label="전체 맞춤" title="전체 맞춤" onClick={() => setZoom({ kind: "fit", n: Date.now() })}><Maximize size={17} aria-hidden="true" /></button>
                </div>
              )}
              {webgl && view !== "top" && !projecting && !panel && !preview && !styling && !placing && !drawingZone &&
                <div className="studio-array-tools">
                  <button type="button" className="seat-open" disabled={!!pending || busy}
                    onClick={() => setView(view === "perspective" ? "render" : "perspective")}>
                    <Box size={16} aria-hidden="true" />{view === "perspective" ? "실사 보기" : "3D 편집"}
                  </button>
                </div>}
              {offerArray && <div className="studio-array-tools" key={array.key}>
                <SeatArrayPanel count={picked.length} busy={busy || !!pending} error={array.error}
                  onOpenChange={array.setOpen} onPreview={array.setRequest}
                  onApply={async () => {
                    const plan = array.plan;
                    if (!plan || !array.canApply || pending || busy) return false;
                    const ok = await send(plan.commands, "edit", grouped ? "가구 간격을 맞췄습니다." :
                      `가구 ${plan.ids.length}개를 추가했습니다.`, plan.revision);
                    if (ok) { setSelection(plan.ids); setMulti(false); }
                    return ok;
                  }} />
                {array.retry && <button type="button" className="seat-open" onClick={array.retry}>다시 검사</button>}
              </div>}
              {!array.active && !panel && !preview && webgl && !styling && !drawingZone && !projecting && view === "top" && (
                <div className="studio-guides" role="group" aria-label="정렬과 측정">
                  <button type="button" aria-pressed={magnetic} onClick={() => setMagnetic(v => !v)}
                    title="중심과 가장자리에 맞추기 · Alt를 누른 채 끌면 일시 해제">
                    <Magnet size={16} aria-hidden="true" />자석 정렬
                  </button>
                  <button type="button" aria-pressed={showGap} onClick={() => setShowGap(v => !v)}
                    title="선택한 가구에서 가장 가까운 가구까지의 외곽 간격">
                    <Ruler size={16} aria-hidden="true" />간격 표시
                  </button>
                </div>
              )}
              {!array.active && !panel && !preview && !styling && !placing && !drawingZone && (
                <div className="studio-look">
                  {webgl && <button type="button" className="appearance-open" ref={styleButton} disabled={pending > 0}
                    onClick={() => setAppearance(layout.doc.appearance ?? null)}>
                    <Palette size={17} aria-hidden="true" /> 마감·조명
                  </button>}
                  <RevisionRender key={layout.revision} layoutId={layout.id} revision={layout.revision}
                    stops={(layout.doc.tour??[]).map(stop=>stop.label)} disabled={pending > 0} />
                </div>
              )}
              {!array.active && !preview && !panel && !styling && (
                <div className="studio-context" data-group={grouped || undefined}>
                  {placing ? <>
                    <span role="status">
                      {placing.mount === "ceiling" ? "위치를 눌러" : placing.mount != null ? "벽 가까이를 눌러" : "바닥을 눌러"}{" "}
                      <strong>{placing.label}</strong> {placing.mount != null ? "달기" : "놓기"}
                    </span>
                    <button type="button" aria-pressed={repeatPlacement} onClick={() => setRepeatPlacement(value => !value)}>연속 놓기</button>
                    {placing.shape !== "circle" && <button type="button" onClick={() => setPlacingRotation(deg => (deg + 270) % 360)}>
                      <RotateCw size={16} aria-hidden="true" /> 회전 · {placingRotation}°</button>}
                    <button type="button" aria-label="배치 취소" onClick={() => setPlacing(null)}><X size={16} aria-hidden="true" /></button>
                  </> : drawingZone ? <>
                    <span role="status">바닥에서 끌어 구역 그리기</span>
                    <button type="button" onClick={() => setDrawingZone(false)}>취소</button>
                  </> : projecting ? <>
                    <span className="studio-item-label"><strong>{selected?.label}</strong></span>
                    <button type="button" onClick={() => setPlayingScreenId(null)}><X size={16} aria-hidden="true" /> 영상 종료</button>
                  </> : grouped ? <>
                    <strong role="status" className="selection-count">{picked.length}개 선택</strong>
                    <button type="button" aria-pressed={multi} onClick={() => setMulti(!multi)}>다중 선택</button>
                    <button type="button" title="시계 방향 90° (R)" disabled={!!pending} onClick={() => rotateSelection()}><RotateCw size={16} /> 회전</button>
                    <button type="button" title="복제 (Ctrl+D)" disabled={!!pending} onClick={() => duplicateObject(picked[0])}><Copy size={16} aria-hidden="true" /> 복제</button>
                    <button type="button" className="studio-remove" disabled={!!pending} onClick={() => deleteObject(picked[0])}><Trash2 size={16} /> 삭제</button>
                    <button type="button" aria-label="선택 해제" onClick={() => setSelectedId(null)}><X size={16} /></button>
                  </> : selected ? <>
                    <span className="studio-item-label" role="status"><Move size={16} aria-hidden="true" /><strong>{selected.label}</strong>
                      {footprint && <span>{round((footprint.rotation_deg ?? 0) % 360)}°</span>}
                    </span>
                    {movable(selected) && <button type="button" aria-pressed={multi} title="Shift를 누른 채 가구 선택" onClick={() => setMulti(!multi)}>다중 선택</button>}
                    {screenSelected && <button type="button" onClick={() => openSection("selection")}>
                      <Play size={16} aria-hidden="true" /> 영상 링크</button>}
                    {screenSelected && selected.video_url && webgl && <button type="button"
                      onClick={playScreen}>
                      재생</button>}
                    {footprint && <button type="button" title="90° 회전 (R)" disabled={pending > 0} onClick={() => rotateSelection()}>
                      <RotateCw size={16} aria-hidden="true" /> 회전</button>}
                    {(footprint || circle) && <button type="button" disabled={pending > 0} onClick={() => duplicateObject(selected)}><Copy size={16} aria-hidden="true" /> 복제</button>}
                    <button type="button" onClick={() => openSection("selection")}><SlidersHorizontal size={16} aria-hidden="true" /> 속성</button>
                    <button type="button" className="studio-remove" disabled={pending > 0} onClick={() => deleteObject(selected)}><Trash2 size={16} aria-hidden="true" /> 삭제</button>
                  </> : multi ? <>
                    <strong>함께 움직일 가구를 누르세요</strong>
                    <button type="button" onClick={() => setMulti(false)}>다중 선택 종료</button>
                  </> : selectedZone ? <>
                    <strong>{selectedZone.label}</strong><button type="button" onClick={() => openSection("zones")}>구역 편집</button>
                  </> : chosen ? <button type="button" onClick={()=>replay(chosen)}><Play size={16} aria-hidden="true"/>선택안 3D 재생</button> : layout.doc.objects.length === 0
                    ? <span className="studio-cue"><Sofa size={16} aria-hidden="true" /> ‘가구 놓기’에서 첫 가구를 골라보세요</span>
                    : <>
                      <button type="button" aria-pressed={false} onClick={() => setMulti(true)}>다중 선택 <kbd>Shift</kbd></button>
                    </>}
                </div>
              )}
            </>
          )}
        </section>

        {styling && <AppearancePanel value={appearance} baked={Boolean(bundle)} saving={pending > 0}
          comparing={compareFinish} compare={setCompareFinish}
          onChange={next=>{setCompareFinish(false);setAppearance(next);}} onCancel={closeAppearance}
          onSave={async () => {
            if (appearance === (layout.doc.appearance ?? null) ||
              await send([{ op: "set_appearance", appearance }], "edit", appearance ? "마감과 조명을 저장했습니다" : "원래 마감과 조명으로 되돌렸습니다", layout.revision)) {
              closeAppearance();
            }
          }} />}

        {context.event && panel === "event" && <SidePanel side="right" title="행사 운영" collapsed={false}
          onToggle={() => togglePanel("event")}
          footer={<RunFooter sim={sim} blocked={report.blocked} locked={locked} editing={!!pending || !!preview} editingReception={editingReception}
            onReviewIssues={() => openSection("issues")}
            onAddVisit={() => {
              setCategory("program");
              setSearch("");
              setPanel("left");
            }} />}>
          <h2 ref={eventHeading} tabIndex={-1} className="studio-event-title">
            {layout.name}
          </h2>
          <Collapsible id="simulation" forceOpen title="시뮬레이션" summary={<SimulationSummary sim={sim} />} pinned>
            <ReceptionServiceSetup doc={layout.doc} demand={demand} onEditingChange={setEditingReception}
              disabled={Boolean(locked || pending || preview || sim.running || sim.busy)}
              save={(commands, label) => send(commands, "edit", label, layout.revision)} />
            <SimulationSection replay={replay} sim={sim} eventId={context.event.id} editorView={view}
              onAddReception={layout.doc.objects.some(o => o.type === "reception") || locked || pending || preview ? undefined : () => {
                const desk = CATALOG.find(item => item.id === "reception");
                if (desk) chooseCatalogItem(desk);
              }} />
          </Collapsible>
          <Collapsible id="demand" defaultOpen={false} title="운영 설정" summary={demand ? `${demand.total_participants}명 · ${demand.arrival.gate_open}부터` : undefined}>
            <DemandSection sim={sim} demand={demand} isDefault={demandIsDefault} doc={layout.doc} event={context.event} />
          </Collapsible>
          <Collapsible id="precheck" defaultOpen={false} title="사전 처리량" summary={precheckSummary(sim.precheck)}>
            <PrecheckSection precheck={sim.precheck} />
          </Collapsible>
        </SidePanel>}
        <SidePanel
          side="right"
          title="배치 도구"
          shortcut="]"
          collapsed={panel !== "right"}
          onToggle={() => togglePanel("right")}
        >
          <h2 ref={toolsHeading} tabIndex={-1} className="studio-tools-title">{layout.name}</h2>
          <details className="studio-options">
            <summary>접수 대기 비교</summary>
            <ReceptionComparison key={layout.id} guests={demand?.total_participants ?? context.event?.expected_participants}/>
          </details>
          <details id="studio-view-options" className="studio-options">
            <summary>화면과 조작</summary>
            <div className="studio-options__body">
              <SegmentedToggle<ViewMode> label="시점" value={view} onChange={setView} options={[
                { value: "top", label: "평면", icon: <MapIcon size={16} /> },
                { value: "perspective", label: "3D 도면", icon: <Box size={16} />, disabled: !webgl },
                { value: "render", label: bundle ? "고화질 3D" : "3D 렌더", icon: <Sparkles size={16} />, disabled: !webgl, loading: view === "render" && loading },
              ]} />
              <label>둘러보기 시작 시점
                <select className="et-select" value={walkStart} onChange={event => setWalkStart(event.target.value as WalkStart)}>
                  <option value="fp">1인칭</option><option value="tp">3인칭</option>
                  <option value="film">40초 공간 투어</option>
                  {context.has_building_tour && <option value="building">층간 보행</option>}
                </select>
              </label>
              <div className="studio-chips" role="group" aria-label="도면 표시">
                {view === "render" && <button type="button" aria-pressed={showCeiling} onClick={() => setShowCeiling(!showCeiling)}><Layers size={15} /> 천장</button>}
                {view === "render" && bundle?.glb.props && <button type="button" aria-pressed={showRoomProps} onClick={() => setShowRoomProps(!showRoomProps)}><Sofa size={15} /> 기존 가구</button>}
                <button type="button" aria-pressed={showLabels} onClick={() => setShowLabels(!showLabels)}><Tag size={15} /> 라벨</button>
                <button type="button" aria-pressed={showZones} onClick={() => setShowZones(!showZones)}><Shapes size={15} /> 구역</button>
                <button type="button" aria-pressed={showNarrow} onClick={() => setShowNarrow(!showNarrow)}><Ruler size={15} /> 통로 기준</button>
              </div>
              <p>Shift+클릭 또는 다중 선택으로 묶어 이동하세요. 방향키 1cm · Shift+방향키 10cm · R 회전 · Shift+R 반대 회전 · Ctrl+D 복제 · Delete 삭제 · Ctrl+Z 되돌리기</p>
            </div>
          </details>
          <div className="studio-project-actions">
            <Button icon={<Play size={16}/>} disabled={pending>0 || !webgl || !!preview}
              onClick={()=>{setPanel(null);setWalk("film");}}>40초 공간 투어</Button>
            {sameFloorLayouts.length > 1 && <label>
              배치안 전환 <select className="et-select" value={layout.id} onChange={event => router.push(`/layouts/${event.target.value}?view=${view}`)}>
                {sameFloorLayouts.map(item =>
                  <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </label>}
            {chosen && <button type="button" className="et-btn et-btn--secondary" onClick={()=>replay(chosen)}>선택안 3D 재생</button>}
            <Link className="et-btn et-btn--secondary" href={`/layouts/${layout.id}/compare`}>비교·공유</Link>
            <Button icon={<Copy size={16} />} onClick={() => void duplicateLayout()} loading={busy}>배치안 복제</Button>
          </div>
          {(editableFloors.length > 1 || copySource) && <div className="et-insp ed-floor-context">
            {editableFloors.length > 1 && <InspectorRow label={<label htmlFor="editor-floor">배치할 층</label>}>
              <select id="editor-floor" className="et-select et-select--sm" value={floor.id} disabled={busy || pending > 0}
                onChange={event => {
                  const id = event.target.value;
                  const existing = context.layouts.find(item => (item.floor_id ?? context.floors[0].id) === id);
                  if (existing) router.push(`/layouts/${existing.id}?view=${view}`);
                  else if (!context.event) router.push(`/venue-versions/${context.venue_version_id}?floor=${encodeURIComponent(id)}`);
                }}>
                {editableFloors.map(f => <option key={f.id} value={f.id}>{f.name} · 표고 {f.elevation_m}m</option>)}
              </select>
            </InspectorRow>}
            {copySource && <InspectorRow label="복제 원본">
              <Link className="et-link" prefetch={false}
                href={`/layouts/${copySource.layout_id}/compare?revision=${copySource.revision}#installation-sheet`}>
                {copySource.floor_name} · {copySource.layout_name} r{copySource.revision} 설치표
              </Link>
            </InspectorRow>}
          </div>}
          <Collapsible id="selection" title={grouped ? `가구 ${picked.length}개 선택` : selected ? selected.label : "가구 선택"} forceOpen={Boolean(selected)}>
            {Boolean(layout.doc.objects?.length) && (
              <select className="et-select et-select--sm" aria-label="배치된 물품 선택" value={grouped ? "" : selectedId ?? ""} onChange={(event) => {
                setSelectedId(event.target.value || null);
                setSelectedZoneId(null);
              }}>
                <option value="">배치된 물품 선택</option>
                {layout.doc.objects?.map((item) => <option value={item.id} key={item.id}>{item.label}{item.repeat_position && ` · ${item.repeat_position.row}행 ${item.repeat_position.column}열`}</option>)}
              </select>
            )}
            {grouped ? <p className="et-caption">가구 {picked.length}개를 선택했습니다. 개별 속성은 위 목록에서 한 개를 선택해 편집하세요.</p> : selected && center ? (
              <div className="et-stack" key={selected.id}>
                {screenSelected && <ScreenVideoForm key={selected.video_url ?? ""} saved={selected.video_url}
                  busy={pending > 0} webgl={webgl} play={playScreen}
                  save={async link => {
                    const ok = await send([{ op: "update_object", id: selected.id, video_url: link }], "edit",
                      link ? "스크린에 영상을 연결했습니다" : "영상 연결을 해제했습니다");
                    if (ok) setPlayingScreenId(null);
                    return ok;
                  }} />}
                <Inspector>
                  <InspectorRow label="이름">
                    <TextField inline label="오브젝트 이름" value={selected.label} onCommit={(label) => void send([{ op: "update_object", id: selected.id, label }])} />
                  </InspectorRow>
                  {circle && <InspectorRow label="지름">
                    <NumberField inline label="지름" unit="m" value={circle.radius_m * 2} onCommit={v => v && void send([{ op: "resize_object", id: selected.id, size: [v, v] }])} />
                  </InspectorRow>}
                  {size && <InspectorRow label="크기">
                    <div className="et-insp__pair">
                      <NumberField inline label="너비" unit="m" value={size[0]} onCommit={(v) => v && void send([{ op: "resize_object", id: selected.id, size: [v, size[1]] }])} />
                      <NumberField inline label="깊이" unit="m" value={size[1]} onCommit={(v) => v && void send([{ op: "resize_object", id: selected.id, size: [size[0], v] }])} />
                    </div>
                  </InspectorRow>}
                  <InspectorRow label="위치">
                    <div className="et-insp__pair">
                      <NumberField inline label="X" unit="m" min={-1000} value={center[0]} onCommit={(v) => v != null && void send([{ op: "move_object", id: selected.id, center: [v, center[1]] }])} />
                      <NumberField inline label="Y" unit="m" min={-1000} value={center[1]} onCommit={(v) => v != null && void send([{ op: "move_object", id: selected.id, center: [center[0], v] }])} />
                    </div>
                  </InspectorRow>
                  <InspectorRow label={footprint ? "높이 · 회전" : "높이"}>
                    <div className="et-insp__pair">
                      <NumberField inline label="높이" unit="m" value={selected.height_m} onCommit={(v) => v && void send([
                        { op: "update_object", id: selected.id, ...catalogHeightChange(selected, v, floor) },
                      ])} />
                      {footprint && <NumberField inline label="회전" unit="°" step={15} min={-360} value={footprint.rotation_deg ?? 0} onCommit={(v) => void send([{ op: "rotate_object", id: selected.id, rotation_deg: v ?? 0 }])} />}
                    </div>
                  </InspectorRow>
                </Inspector>
                <div className="et-row">
                  {footprint && <Button
                    size="sm"
                    icon={<RotateCw className="et-ico et-ico--sm" />}
                    onClick={() => rotateSelection()}
                  >
                    90° 회전
                  </Button>}
                  <Button size="sm" icon={<CopyPlus className="et-ico et-ico--sm" />} onClick={() => duplicateObject(selected)}>
                    복제
                  </Button>
                  <Button size="sm" variant="danger" icon={<Trash2 className="et-ico et-ico--sm" />} onClick={() => deleteObject(selected)}>
                    삭제
                  </Button>
                </div>
                <details className="studio-advanced">
                  <summary>모델과 색상</summary>
                  <Inspector>
                    <InspectorRow label={<label htmlFor={modelSelectId}>3D 모델 프리셋</label>}>
                      <select
                        id={modelSelectId}
                        className="et-select et-select--sm"
                        value={selected.model_asset_id ? `asset:${selected.model_asset_id}` : selected.model_preset || selected.type}
                        onChange={(event) => {
                          const val = event.target.value;
                          if (val.startsWith("asset:")) {
                            void send([{ op: "update_object", id: selected.id, model_asset_id: val.slice(6), model_preset: "" }]);
                          } else {
                            void send([{ op: "update_object", id: selected.id, model_preset: val, model_asset_id: "" }]);
                          }
                        }}
                      >
                        {circle && !selected.model_preset && !selected.model_asset_id && <option value={selected.type}>기본 원형</option>}
                        {CATALOG_GROUPS.map((g) => {
                          const choices = CATALOG.filter(c => c.group === g.id && (!circle || c.shape === "circle" || c.modelPreset === selected.model_preset));
                          return choices.length > 0 && <optgroup key={g.id} label={g.label}>
                            {choices.map((c) => (
                              <option key={c.id} value={c.modelPreset}>
                                {c.label}
                              </option>
                            ))}
                          </optgroup>;
                        })}
                        {selected.model_asset_id && !customCatalog.some(c => c.modelAssetId === selected.model_asset_id) &&
                          <option value={`asset:${selected.model_asset_id}`}>{layout.prop_specs?.[selected.id]?.name ?? selected.label}
                            {layout.prop_specs?.[selected.id] && ` · v${layout.prop_specs[selected.id].revision}`}</option>}
                        {customCatalog.length > 0 && (
                          <optgroup label="내 3D 모델 (.glb)">
                            {customCatalog.map((c) => (
                              <option key={c.id} value={`asset:${c.modelAssetId}`}>
                                {c.label}{c.edition ? ` · v${c.edition}` : ""}
                              </option>
                            ))}
                          </optgroup>
                        )}
                      </select>
                    </InspectorRow>
                    <InspectorRow label="색상">
                      <div className="ed-swatches">
                        {COLOR_SWATCHES.map((sw) => (
                          <button
                            key={sw.hex}
                            type="button"
                            title={sw.name}
                            aria-label={sw.name}
                            aria-pressed={selected.color?.toLowerCase() === sw.hex.toLowerCase()}
                            className="ed-swatch"
                            style={{ background: sw.hex }}
                            onClick={() => void send([{ op: "update_object", id: selected.id, color: sw.hex }])}
                          />
                        ))}
                        <label className="ed-swatch ed-swatch--pick" title="직접 색상 고르기">
                          <Palette className="et-ico et-ico--sm" aria-hidden="true" />
                          <input
                            type="color"
                            value={selected.color || "#9b6b43"}
                            onChange={(event) => void send([{ op: "update_object", id: selected.id, color: event.target.value }])}
                          />
                        </label>
                        {selected.color && (
                          <button
                            type="button"
                            className="et-link et-caption"
                            onClick={() => void send([{ op: "update_object", id: selected.id, color: "" }])}
                          >
                            초기화
                          </button>
                        )}
                      </div>
                    </InspectorRow>
                  </Inspector>
                </details>
                <details className="studio-advanced">
                  <summary>시뮬레이션 속성</summary>
                  <Inspector>
                    <InspectorRow label="시뮬레이션">
                      <span className="et-row">
                        <CatalogIcon type={selected.model_preset || selected.type} small />
                        {DESTINATION_TYPES.has(selected.type) ? `방문 시설 (${labelOf(selected.type)})`
                          : selected.blocks_walking === false ? "가구 · 소품 (통행 가능)" : "가구 · 소품 (보행 장애물)"}
                      </span>
                    </InspectorRow>
                    <InspectorRow label="관심 태그">
                      <TextField
                        inline
                        label="관심 태그(쉼표로 구분, 예: 업계, 체험, 먹거리, 굿즈)"
                        value={(selected.tags ?? []).join(", ")}
                        onCommit={(text) =>
                          void send([
                            {
                              op: "update_object",
                              id: selected.id,
                              tags: text
                                .split(",")
                                .map((tag) => tag.trim())
                                .filter(Boolean),
                            },
                          ])
                        }
                      />
                    </InspectorRow>
                  </Inspector>
                  <Checkbox
                    label="사람이 지나갈 수 없는 가구·시설"
                    checked={selected.blocks_walking ?? true}
                    onChange={(event) => void send([{ op: "update_object", id: selected.id, blocks_walking: event.target.checked }])}
                  />
                  {context.event && DESTINATION_TYPES.has(selected.type) && (
                    <>
                      <div className="ed-sep" />
                      <ServiceForm
                        key={`${selected.id}-${selected.service?.mode ?? "none"}`}
                        item={selected}
                        doc={layout.doc}
                        demand={demand}
                        onCommands={(commands, undoLabel) => void send(commands, "edit", undoLabel)}
                        onVisit={(objectId, value) => {
                          if (!demand) return;
                          const profile = demand.profiles[0];
                          void saveDemand({
                            ...demand,
                            profiles: [{ ...profile, visit_probability: { ...profile.visit_probability, [objectId]: value } }, ...demand.profiles.slice(1)],
                          })
                            .then(() => toast.success("방문 확률을 저장했습니다"))
                            .catch((caught: unknown) => toast.error(message(caught, "방문 확률을 저장하지 못했습니다.")));
                        }}
                      />
                    </>
                  )}
                </details>
              </div>
            ) : (
              <p className="et-caption et-muted">
                가구를 선택해 위치와 크기를 조정하세요.
              </p>
            )}
            {selected && !grouped && <details className="studio-advanced" key={`installation-${selected.id}`}>
              <summary>정렬·반복 배치와 설치 옵션</summary>
              <div className="et-stack">
                {selected && <label className="et-field">설치 좌석 수
                  <input key={selected.id + "-" + selected.seat_count} className="et-input" type="number" min={0} step={1}
                    placeholder="미입력" defaultValue={selected.seat_count ?? ""} disabled={busy} onBlur={(e) => {
                      const value = e.currentTarget.valueAsNumber;
                      if (Number.isSafeInteger(value) && value >= 0 && value !== selected.seat_count) {
                        void send([{ op: "update_object", id: selected.id, seat_count: value }]);
                      } else {
                        e.currentTarget.value = selected.seat_count == null ? "" : String(selected.seat_count);
                      }
                    }} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
                </label>}
                {selected && selectedSeats && <div className="et-stack">
                  <label className="et-field">{selected.footprint.shape === "circle" ? "첫 좌석 방향" : "좌석에 접근할 면"}
                    <select className="et-select" aria-label={selected.footprint.shape === "circle" ? "첫 좌석 방향" : "좌석에 접근할 면"} value={selected.seat_access_edge ?? ""}
                      disabled={busy || pending > 0} onChange={e => void send([{ op: "update_object", id: selected.id,
                        seat_access_edge: e.target.value === "" ? null : Number(e.target.value) }])}>
                      <option value="">모델 기본값{selected.seat_access_edge == null && selectedSeats.edge_index != null
                        ? " · " + faceName(selected, selectedSeats.edge_index) : ""}</option>
                      {Array.from({length: selected.footprint.shape === "polygon" ? selected.footprint.points.length : 4}, (_, edge) =>
                        <option value={edge} key={edge}>{faceName(selected, edge)}</option>)}
                    </select>
                  </label>
                  {selected.footprint.shape === "circle" && <small>첫 자리부터 반시계 방향으로 같은 간격에 놓인 좌석을 검사합니다.</small>}
                  <p className="et-caption">{seatStatus(selectedSeats)}</p>
                  {floor && (selectedSeats.approach_line || selectedSeats.approach_circle) && <details><summary>도면에서 좌석 접근 위치 보기</summary>
                    <SeatDetail floor={floor} layout={layout} item={selected} row={selectedSeats} />
                  </details>}
                </div>}
                {selected && floor && <WallAlignment key={`align-${selected.id}`} floor={floor} item={selected} disabled={busy || pending > 0}
                  onAlign={command => void send([command], "edit", "선택한 기준선에 맞춰 배치했습니다")} />}
                {selected && <RepeatPlacement key={selected.id} item={selected} layout={layout} floor={floor}
                  disabled={busy || pending > 0 || Boolean(preview)}
                  apply={(command, base) => send([command], "edit", "반복 배치를 저장했습니다", base)} />}
                {selected && floor && <InstallationHeight key={`mount-${selected.id}`} floor={floor} item={selected} disabled={busy || pending > 0}
                  base={layout.report.object_bases_m?.[selected.id] ?? (selected.support_zone_id ? undefined : selected.mount_offset_m ?? 0)}
                  onApply={command => void send([command], "edit", "설치 높이를 저장했습니다")} />}
              </div>
            </details>}
          </Collapsible>

          <Collapsible id="validation" defaultOpen={false} title="검증 상태" summary={validationSummary} pinned>
            <ul className="ed-checks">
              <li>
                {locked ? <TriangleAlert className="et-ico et-ico--sm ed-warn" /> : <Check className="et-ico et-ico--sm ed-ok" />}
                {context.venue_tier === "standard" ? "공간 Standard 등급" : context.venue_tier === "basic" ? "공간 Basic 등급" : "공간 등급 미확정"}
                {locked && context.event && " · 혼잡·대기 수치 제공 안 함"}
              </li>
              {bundle && (
                <li>
                  <Sparkles className="et-ico et-ico--sm ed-ok" />
                  고화질 3D 공간 연결됨 ({bundle.slug})
                </li>
              )}
              <li>
                {errors.length ? <CircleAlert className="et-ico et-ico--sm ed-bad" /> : <Check className="et-ico et-ico--sm ed-ok" />}
                {errors.length ? `오류 ${errors.length}건 — 실행할 수 없음` : "겹침·벽 침범 없음"}
              </li>
              {warnings.length > 0 && (
                <li>
                  <TriangleAlert className="et-ico et-ico--sm ed-warn" />
                  경고 {warnings.length}건 — 실행은 가능
                </li>
              )}
              <li className="et-muted">
                배치 오브젝트 {layout.doc.objects?.length ?? 0}개 · 보행 가능 면적 {report.walkable_area_m2 ?? "–"}㎡
              </li>
              {report.seat_access && <li>좌석 접근 {report.seat_access.reachable}석 · 차단 {report.seat_access.blocked}석 · 미판정 {report.seat_access.unassessed}석</li>}
            </ul>
            {locked && context.event && (
              <Banner tone="warning" compact>
                혼잡·대기 수치를 계산하려면 공간 검수에서 Standard 등급을 받아야 합니다.
              </Banner>
            )}
          </Collapsible>

          {context.event && <>
          <Collapsible id="agent" defaultOpen={false} title="AI 지시" summary={preview ? "미리보기 중" : undefined}>
            <AgentPanel layoutId={layoutId} revision={layout.revision} preview={preview} onPreview={setPreview} onApplied={applyAgent} onBatch={followBatch} />
          </Collapsible>

          </>}

          <Collapsible id="zones" defaultOpen={false} title="구역" summary={`${zones.length}개`} forceOpen={Boolean(selectedZone)}>
            {zones.length === 0 ? (
              <p className="et-caption et-muted">구역이 없으면 공간(홀, 로비)별로 혼잡도를 계산합니다. 왼쪽 아래 &quot;혼잡 구역 그리기&quot;로 현장에서 인원을 셀 단위를 나누세요.</p>
            ) : (
              <div className="et-table-wrap">
                <table className="et-table et-table--dense">
                  <thead>
                    <tr>
                      <th>구역</th>
                      <th className="n">면적</th>
                    </tr>
                  </thead>
                  <tbody>
                    {zones.map((zone) => (
                      <tr key={zone.id} className={zone.id === selectedZoneId ? "is-selected" : undefined}>
                        <td>
                          <button
                            type="button"
                            className="et-link"
                            aria-pressed={zone.id === selectedZoneId}
                            onClick={() => {
                              setSelectedZoneId(zone.id === selectedZoneId ? null : zone.id);
                              setSelectedId(null);
                            }}
                          >
                            {zone.label}
                          </button>
                        </td>
                        <td className="n">{zoneArea(zone).toFixed(1)}㎡</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {selectedZone && (
              <div key={selectedZone.id} className="et-stack" style={{ marginTop: 12 }}>
                <Inspector>
                  <InspectorRow label="구역 이름">
                    <TextField inline label="구역 이름" value={selectedZone.label} onCommit={(label) => label && void send([{ op: "update_zone", id: selectedZone.id, label }])} />
                  </InspectorRow>
                  {(() => {
                    const [x0, y0, x1, y1] = zoneBox(selectedZone);
                    const reshape = (next: ZoneRect) => next[2] > next[0] && next[3] > next[1] && void send([{ op: "update_zone", id: selectedZone.id, polygon: rectPolygon(next) }]);
                    return (
                      <>
                        <InspectorRow label="위치 (왼쪽 아래)">
                          <div className="et-insp__pair">
                            <NumberField inline label="왼쪽 X" unit="m" min={-1000} value={x0} onCommit={(v) => v != null && reshape([v, y0, v + (x1 - x0), y1])} />
                            <NumberField inline label="아래 Y" unit="m" min={-1000} value={y0} onCommit={(v) => v != null && reshape([x0, v, x1, v + (y1 - y0)])} />
                          </div>
                        </InspectorRow>
                        <InspectorRow label="크기">
                          <div className="et-insp__pair">
                            <NumberField inline label="가로" unit="m" value={round(x1 - x0)} onCommit={(v) => v && reshape([x0, y0, x0 + v, y1])} />
                            <NumberField inline label="세로" unit="m" value={round(y1 - y0)} onCommit={(v) => v && reshape([x0, y0, x1, y0 + v])} />
                          </div>
                        </InspectorRow>
                      </>
                    );
                  })()}
                </Inspector>
                <div>
                  <Button size="sm" variant="danger" icon={<Trash2 className="et-ico" />} onClick={() => void deleteZone(selectedZone)}>
                    구역 삭제
                  </Button>
                </div>
              </div>
            )}
          </Collapsible>

          <Collapsible id="dimensions" defaultOpen={false} title="설치 치수선" summary={`${layout.doc.dimensions?.length ?? 0}개`}>
            <LayoutDimensions layout={layout} floor={floor} disabled={busy || pending > 0} onCommand={(command) => void send([command])} />
          </Collapsible>
          <Collapsible id="aisle-paths" defaultOpen={false} title="지정 동선 폭" summary={`${layout.doc.aisle_paths?.length ?? 0}개`}>
            <AislePaths floor={floor} layout={layout} disabled={busy || pending > 0}
              apply={command => send([command], "edit", command.op === "delete_aisle_path" ? "동선을 삭제했습니다" : "동선을 저장했습니다")} />
          </Collapsible>
          <Collapsible id="sightlines" defaultOpen={false} title="관람 시야" summary={`${layout.doc.sightlines?.length ?? 0}곳`}>
            <SightlineEditor floor={floor} layout={layout} disabled={busy || pending > 0}
              apply={command => send([command], "edit", command.op === "delete_sightline" ? "관람 시야를 삭제했습니다" : "관람 시야를 저장했습니다")}
              onView={glbUrl ? view => {setSightId(view.result.id);setWalk("fp");} : undefined} />
          </Collapsible>
          {floor.openings?.some(o => o.kind === "door") && <Collapsible id="doors" defaultOpen={false} title="문 통행 설정"
            summary={`닫힘 ${layout.report.closed_doors?.length ?? 0}개${layout.report.door_sweeps?.length ? ` · 문짝 간섭 ${layout.report.door_sweeps.filter(d => d.leaves.some(l => l.contacts.length)).length}개` : ""}`}>
            <DoorPassages floor={floor} doc={layout.doc} disabled={busy || pending > 0}
              onApply={commands => void send(commands, "edit", "문 통행 설정을 저장했습니다")} />
            {Boolean(layout.report.door_sweeps?.length) && <MeasuredPlan floor={floor} layout={layout} showDoorSweeps />}
            <DoorSweepReport floor={floor} doc={layout.doc} report={layout.report} onSelect={id => {
              setSelectedId(id); setSelectedZoneId(null); openSection("selection");
            }} />
          </Collapsible>}
          <Collapsible id="aisle" defaultOpen={false} title="통로 기준" summary={`최소 ${layout.doc.min_aisle_m ?? 1.2}m`}>
            <Inspector>
              <InspectorRow label="최소 통로 폭">
                <NumberField inline label="최소 통로 폭" unit="m" value={layout.doc.min_aisle_m ?? 1.2} onCommit={(v) => v && void send([{ op: "set_min_aisle", min_aisle_m: v }])} />
              </InspectorRow>
            </Inspector>
            <p className="et-caption et-muted" style={{ marginTop: 8 }}>
              제품 초기값이며 법적 기준이 아닙니다.
            </p>
          </Collapsible>

          <Collapsible id="issues" defaultOpen={false} title="확인할 문제" summary={issues.length ? `${issues.length}건` : "없음"}>
            {issues.length === 0 ? (
              <p className="et-caption et-muted">확인할 문제가 없습니다.</p>
            ) : (
              <div>
                {[...errors, ...warnings].map((issue, index) => (
                  <div key={index} className={cx("et-issue", issue.severity === "error" ? "et-issue--danger" : "et-issue--warning")}>
                    {issue.severity === "error" ? <CircleAlert className="et-ico" aria-hidden="true" /> : <TriangleAlert className="et-ico" aria-hidden="true" />}
                    <span>
                      {issue.message}
                      <small>
                        {issue.code} · {issue.severity === "error" ? "오류" : "경고"}
                      </small>
                    </span>
                    {issue.ref && (
                      <LinkButton
                        onClick={() => {
                          if (zones.some((z) => z.id === issue.ref)) setSelectedZoneId(issue.ref ?? null);
                          else setSelectedId(issue.ref ?? null);
                        }}
                      >
                        <Eye className="et-ico et-ico--sm" aria-hidden="true" /> 이동
                      </LinkButton>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Collapsible>
        </SidePanel>
      </div>
      {!walk && !styling && <PlacementCheck dialog={checkDialog} layout={layout} floor={floor} onPick={id => {
        setPlacing(null); setDrawingZone(false); setSelectedZoneId(null); setSelectedId(id);
        setView("top"); returnToCanvas();
      }}/>}
      {!walk && !styling && !projecting && panel !== "event" && <LayoutPulse
        doc={preview?.doc ?? array.plan?.doc ?? layout.doc}
        report={preview?.report ?? (array.plan ? array.checked?.report : pending ? undefined : report)}
        state={preview || array.plan ? "preview" : pending || draftDemand ? "saving" : "saved"}
        checkFailed={!!array.retry}
        target={sim.rehearsal.plan?.participants ?? demand?.total_participants ?? context.event?.expected_participants}
        source={sim.rehearsal.plan ? "리허설 인원" : demand ? "운영 설정" : "예상 참가자"}
        onAisles={() => openSection("aisle-paths")}
        onSelect={id => { setSelectedId(id); setSelectedZoneId(null); setView("top"); returnToCanvas(); }}
      />}
      {!walk && !styling && !idea && <nav className="studio-dock" aria-label="공간 편집 도구">
        <button ref={addButton} type="button" className="studio-add" aria-label="가구 놓기" aria-expanded={panel === "left"} onClick={() => togglePanel("left")}>
          <Sofa size={20} aria-hidden="true" /><span>가구<span className="dock-extra"> 놓기</span></span></button>
        <button type="button" aria-label={view === "top" ? "3D 보기" : "평면 보기"} disabled={!webgl} onClick={() => { setView(view === "top" ? "render" : "top"); returnToCanvas(); }}>
          {view === "top" ? <Box size={20} aria-hidden="true" /> : <MapIcon size={20} aria-hidden="true" />}<span>{view === "top" ? "3D" : "평면"}<span className="dock-extra"> 보기</span></span></button>
        <button type="button" aria-label="둘러보기" disabled={pending > 0 || (!glbUrl && walkStart !== "building" && walkStart !== "film") || !webgl || Boolean(preview)} onClick={startWalk}
          title={pending > 0 ? "배치를 저장하고 있습니다" : !glbUrl ? "공간 3D 모델이 아직 없습니다" : preview ? "미리보기를 끝내면 둘러볼 수 있습니다" : undefined}>
          <Footprints size={20} aria-hidden="true" /><span>둘러보기</span></button>
        <button type="button" aria-label="배치 점검" aria-haspopup="dialog" disabled={pending > 0 || Boolean(preview)} onClick={() => checkDialog.current?.showModal()}>
          <ClipboardCheck size={20} aria-hidden="true" /><span><span className="dock-extra">배치 </span>점검</span></button>
        <button type="button" aria-label={context.event ? "자동 배치" : "행사 만들기"} aria-haspopup="dialog" disabled={busy||pending>0||!!preview||sim.running} onClick={()=>setActivity(context.event?"optimize":"setup")}>
          <Play size={20} aria-hidden="true"/><span>{context.event ? <>자동<span className="dock-extra"> 배치</span></> : "행사 만들기"}</span></button>
        <button ref={toolsButton} type="button" aria-label="배치 도구" aria-expanded={panel === "right"} onClick={() => togglePanel("right")}>
          <SlidersHorizontal size={20} aria-hidden="true" /><span><span className="dock-extra">배치 </span>도구</span></button>
      </nav>}
    </div>
  );
}
