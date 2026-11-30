"use client";

import {
  ArrowLeft,
  Box,
  Check,
  CircleAlert,
  Copy,
  CopyPlus,
  Eye,
  Footprints,
  Gauge,
  Layers,
  Map as MapIcon,
  Maximize,
  MousePointer2,
  Palette,
  Play,
  Redo2,
  RotateCw,
  Ruler,
  Search,
  Shapes,
  ShieldCheck,
  Sofa,
  Sparkles,
  Tag,
  Trash2,
  TriangleAlert,
  Undo2,
  Upload,
  Users,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useProgress } from "@react-three/drei";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import AgentPanel from "@/components/event/AgentPanel";
import type { AgentPreview } from "@/components/event/AgentPanel";
import { CatalogIcon } from "@/components/event/CatalogIcon";
import LayoutScene from "@/components/event/LayoutScene";
import type { ViewMode, ZoneRect, ZoomCommand } from "@/components/event/LayoutScene";
import ServiceForm from "@/components/event/ServiceForm";
import { DemandSection, PrecheckSection, RunFooter, SimulationSection, SimulationSummary, precheckSummary, useSimulation } from "@/components/event/SimulationPanel";
import { useConfirm } from "@/components/feedback/Confirm";
import { useToast } from "@/components/feedback/Toast";
import { Button, IconButton, LinkButton, cx } from "@/components/ui/Button";
import { CanvasOverlay, ControlHint } from "@/components/ui/Canvas";
import type { HintItem } from "@/components/ui/Canvas";
import { Badge } from "@/components/ui/Data";
import { Checkbox } from "@/components/ui/Form";
import { Banner, EmptyState, PageSkeleton } from "@/components/ui/Notice";
import { Collapsible, Inspector, InspectorRow, SidePanel } from "@/components/ui/Surface";
import { SegmentedToggle, Tabs } from "@/components/ui/Toggle";
import { NumberField, TextField } from "@/components/venue/Fields";
import { resolveVenueBundle } from "@/components/walkthrough/source";
import type { ResolvedVenueBundle } from "@/components/walkthrough/source";
import { ApiError, api } from "@/lib/api";
import type { AssetOut, DemandPlan, LayoutCommand, LayoutContext, LayoutObject, LayoutOut, Point, RectFootprint, Zone } from "@/lib/api";
import {
  CATALOG,
  CATALOG_GROUPS,
  COLOR_SWATCHES,
  DESTINATION_TYPES,
  labelOf,
  makeObject,
  matchesCatalog,
  propAssetToCatalogItem,
} from "@/lib/catalog";
import type { CatalogGroupId, CatalogItem } from "@/lib/catalog";
import { fmtTime } from "@/lib/format";
import { newId } from "@/lib/plan-geometry";

// "현재 배치 그대로 둘러보기"는 누를 때만 불러옵니다. LayoutScene 자리를 대신 차지하고, GLB는 isolate()로 복제해 씁니다.
const LayoutWalkthrough = dynamic(() => import("@/components/walkthrough/ApiWalkthrough").then((m) => m.LayoutWalkthrough), {
  ssr: false,
  loading: () => <div className="ed-walk-loading et-caption et-muted">둘러보기를 준비하는 중…</div>,
});

type WalkStart = "fp" | "tp";
type CategoryFilter = "all" | CatalogGroupId | "custom";

function message(caught: unknown, fallback: string): string {
  return caught instanceof ApiError ? caught.message : fallback;
}

const round = (v: number) => Math.round(v * 100) / 100;
const NARROW_SCREEN = 1280;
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
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [context, setContext] = useState<LayoutContext | null>(null);
  const [layout, setLayout] = useState<LayoutOut | null>(null);
  const [propAssets, setPropAssets] = useState<AssetOut[]>([]);
  const [bundle, setBundle] = useState<ResolvedVenueBundle | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [demand, setDemand] = useState<DemandPlan | null>(null);
  const [demandIsDefault, setDemandIsDefault] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [placing, setPlacing] = useState<CatalogItem | null>(null);
  const [placingRotation, setPlacingRotation] = useState(0);
  const [drawingZone, setDrawingZone] = useState(false);
  const [selectedZoneId, setSelectedZoneId] = useState<string | null>(null);
  const [view, setView] = useState<ViewMode>("render");
  const [busy, setBusy] = useState(false);
  const [uploadingGlb, setUploadingGlb] = useState(false);
  const [pending, setPending] = useState(0);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [rightCollapsed, setRightCollapsed] = useState(false);
  const [hintOpen, setHintOpen] = useState(true);
  const [showZones, setShowZones] = useState(false);
  const [showNarrow, setShowNarrow] = useState(true);
  const [showLabels, setShowLabels] = useState(true);
  const [showCeiling, setShowCeiling] = useState(false);
  const [showRoomProps, setShowRoomProps] = useState(false);
  const [zoom, setZoom] = useState<ZoomCommand | null>(null);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<CategoryFilter>("all");
  const [webgl, setWebgl] = useState(true);
  const [preview, setPreview] = useState<AgentPreview | null>(null);
  const [walk, setWalk] = useState<WalkStart | null>(null);
  const [walkStart, setWalkStart] = useState<WalkStart>("fp");
  const loading = useProgress((state) => state.active);

  const revision = useRef(0);
  const objects = useRef<LayoutObject[]>([]);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const undoStack = useRef<number[]>([]);
  const redoStack = useRef<number[]>([]);

  useEffect(() => {
    const hasGl = Boolean(document.createElement("canvas").getContext("webgl2") ?? document.createElement("canvas").getContext("webgl"));
    setWebgl(hasGl);
    const q = new URLSearchParams(window.location.search).get("view");
    if (!hasGl) setView("top");
    else if (q === "top" || q === "perspective" || q === "render") setView(q);
    if (window.innerWidth < NARROW_SCREEN) {
      setLeftCollapsed(true);
      setRightCollapsed(true);
    }
  }, []);

  const absorb = useCallback((next: LayoutOut) => {
    revision.current = next.revision;
    objects.current = next.doc.objects ?? [];
    setLayout(next);
  }, []);

  useEffect(() => {
    let active = true;
    api
      .getLayout(layoutId)
      .then((loaded) => {
        if (!active) return;
        setContext(loaded);
        setPropAssets(loaded.prop_assets ?? []);
        absorb(loaded.layout);
        // 이 공간 버전에 연결된 고화질 베이크 번들이 있으면 3D 렌더 모드에서 바로 얹습니다.
        api
          .venueWalkthrough(loaded.event.venue_version_id)
          .then((w) => resolveVenueBundle(loaded.event.venue_version_id, w.walkthrough.geometry_sha256))
          .then((resolved) => active && setBundle(resolved))
          .catch(() => active && setBundle(null));
        return api.getDemand(loaded.event.id).then((out) => {
          if (!active) return;
          setDemand(out.doc);
          setDemandIsDefault(out.is_default);
        });
      })
      .catch((caught) => active && setLoadError(message(caught, "배치안을 불러오지 못했습니다. API 서버를 확인하세요.")));
    return () => {
      active = false;
    };
  }, [layoutId, absorb]);

  const layoutRevision = layout?.revision;
  useEffect(() => setPreview(null), [layoutRevision]);

  const stepHistoryRef = useRef<(kind: "undo" | "redo") => void>(() => {});

  /** 명령은 순서대로 하나씩 보내 항상 최신 리비전을 기준으로 적용합니다. */
  const send = useCallback(
    (commands: LayoutCommand[], kind: "edit" | "undo" | "redo" = "edit", undoLabel?: string) => {
      setPending((n) => n + 1);
      queue.current = queue.current.then(async () => {
        const before = revision.current;
        try {
          absorb(await api.sendCommands(layoutId, before, commands));
          setSavedAt(new Date());
          if (kind === "edit") {
            undoStack.current.push(before);
            redoStack.current = [];
          }
          if (undoLabel) toast.success(undoLabel, { action: { label: "실행 취소", onClick: () => stepHistoryRef.current("undo") } });
        } catch (caught) {
          toast.error(message(caught, "변경을 적용하지 못했습니다."), kind === "edit" ? { action: { label: "다시 시도", onClick: () => void send(commands, kind, undoLabel) } } : undefined);
        } finally {
          setPending((n) => n - 1);
        }
      });
      return queue.current;
    },
    [absorb, layoutId, toast],
  );

  const eventId = context?.event.id;
  const saveDemand = useCallback(
    async (next: DemandPlan) => {
      if (!eventId) return;
      setDemand(next);
      const saved = await api.putDemand(eventId, next);
      setDemand(saved.doc);
      setDemandIsDefault(false);
      setSavedAt(new Date());
    },
    [eventId],
  );

  const stepHistory = useCallback(
    (kind: "undo" | "redo") => {
      const [from, to] = kind === "undo" ? [undoStack, redoStack] : [redoStack, undoStack];
      const number = from.current.pop();
      if (number === undefined) return;
      to.current.push(revision.current);
      setSelectedId(null);
      void send([{ op: "restore_revision", number }], kind);
    },
    [send],
  );
  stepHistoryRef.current = stepHistory;

  const selected = useMemo(() => layout?.doc.objects?.find((o) => o.id === selectedId) ?? null, [layout, selectedId]);
  const zones = useMemo(() => (layout?.doc.zones ?? []) as Zone[], [layout]);
  const selectedZone = zones.find((z) => z.id === selectedZoneId) ?? null;

  const deleteObject = useCallback(
    (item: LayoutObject) => {
      setSelectedId(null);
      void send([{ op: "delete_object", id: item.id }], "edit", `${item.label}을(를) 삭제했습니다`);
    },
    [send],
  );

  const duplicateObject = useCallback(
    (item: LayoutObject) => {
      if (item.footprint.shape !== "rect") return;
      const fp = item.footprint as RectFootprint;
      const [cx, cy] = fp.center as Point;
      const [w] = fp.size as Point;
      const copy: LayoutObject = {
        ...item,
        id: newId(item.model_preset || item.type),
        label: `${item.label} 복사`,
        footprint: { ...fp, center: [round(cx + Math.min(w + 0.2, 0.9)), round(cy)] },
        service: null,
      };
      void send([{ op: "add_object", object: copy }], "edit", `${item.label}을(를) 복제했습니다`);
      setSelectedId(copy.id);
    },
    [send],
  );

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
      if (walk || typing(event.target)) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        stepHistory(event.shiftKey ? "redo" : "undo");
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "d" && selected) {
        event.preventDefault();
        duplicateObject(selected);
      } else if (event.key === "Escape") {
        setPlacing(null);
        setPlacingRotation(0);
        setDrawingZone(false);
      } else if (event.key === "[") {
        setLeftCollapsed((v) => !v);
      } else if (event.key === "]") {
        setRightCollapsed((v) => !v);
      } else if (event.key === "?") {
        setHintOpen(true);
      } else if (placing && event.key.toLowerCase() === "r") {
        event.preventDefault();
        setPlacingRotation((deg) => (deg + 90) % 360);
      } else if (!selected && selectedZone && (event.key === "Delete" || event.key === "Backspace")) {
        void deleteZone(selectedZone);
      } else if (selected && (event.key === "Delete" || event.key === "Backspace")) {
        deleteObject(selected);
      } else if (selected && ARROWS[event.key]) {
        event.preventDefault();
        const [dx, dy] = ARROWS[event.key];
        const step = event.shiftKey ? NUDGE_FAST_M : NUDGE_M;
        const [cx, cy] = (selected.footprint as RectFootprint).center as Point;
        void send([{ op: "move_object", id: selected.id, center: [round(cx + dx * step), round(cy + dy * step)] }]);
      } else if (selected && event.key.toLowerCase() === "r") {
        const footprint = selected.footprint as RectFootprint;
        void send([{ op: "rotate_object", id: selected.id, rotation_deg: (footprint.rotation_deg ?? 0) + 90 }]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [walk, placing, selected, selectedZone, send, stepHistory, deleteObject, duplicateObject, deleteZone]);

  async function duplicateLayout() {
    if (!context || !layout) return;
    setBusy(true);
    try {
      const letter = String.fromCharCode(65 + context.event.layouts.length);
      const created = await api.createLayout(context.event.id, `배치안 ${letter}`, layout.id);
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
      const asset = await api.uploadAsset(context.event.venue_id, "prop_glb", file);
      setPropAssets((prev) => [asset, ...prev]);
      const item = propAssetToCatalogItem(asset);
      setCategory("all");
      setSearch("");
      setPlacing(item);
      setPlacingRotation(0);
      setDrawingZone(false);
      setSelectedId(null);
      toast.success(`3D 모델 '${item.label}'을(를) 불러왔습니다`, { sub: "캔버스에서 원하는 위치를 클릭해 바로 배치하세요." });
    } catch (caught) {
      toast.error(message(caught, ".glb 3D 모델을 올리지 못했습니다."));
    } finally {
      setUploadingGlb(false);
    }
  }

  const floor = context?.venue_geometry.floors[0];
  const sim = useSimulation({
    layoutId,
    revision: layout?.revision ?? 0,
    doc: layout?.doc ?? null,
    floor: floor ?? null,
    demand,
    onDemand: saveDemand,
  });

  const applyAgent = (next: LayoutOut, label: string) => {
    undoStack.current.push(revision.current);
    redoStack.current = [];
    absorb(next);
    setSavedAt(new Date());
    setSelectedId(null);
    toast.success(`AI 제안 '${label}'을(를) 적용했습니다`, { action: { label: "실행 취소", onClick: () => stepHistoryRef.current("undo") } });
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

  const report = layout.report;
  const errors = report.issues.filter((i) => i.severity === "error");
  const warnings = report.issues.filter((i) => i.severity === "warning");
  const footprint = selected?.footprint as RectFootprint | undefined;
  const size = footprint?.size as Point | undefined;
  const center = footprint?.center as Point | undefined;
  const glbUrl = context.glb_artifact_id ? api.artifactUrl(context.glb_artifact_id) : null;
  const locked = context.event.venue_tier !== "standard";

  const visibleBuiltin = CATALOG.filter(
    (item) => (category === "all" || category === item.group) && matchesCatalog(item, search),
  );
  const visibleCustom = customCatalog.filter(
    (item) => (category === "all" || category === "custom") && matchesCatalog(item, search),
  );

  const validationSummary = errors.length ? (
    <Badge tone="danger" icon={<CircleAlert className="et-ico" />}>오류 {errors.length}</Badge>
  ) : warnings.length ? (
    <Badge tone="warning" icon={<TriangleAlert className="et-ico" />}>경고 {warnings.length}</Badge>
  ) : (
    <Badge tone="success" icon={<Check className="et-ico" />}>통과</Badge>
  );

  const hintItems: HintItem[] = drawingZone
    ? [
        { keys: ["드래그"], label: "사각형 구역 그리기" },
        { keys: ["Esc"], label: "그리기 끝내기" },
      ]
    : placing
      ? [
          { keys: ["클릭"], label: `${placing.label} 배치` },
          { keys: ["R"], label: `회전 (${placingRotation}°)` },
          { keys: ["Esc"], label: "배치 끝내기" },
        ]
      : [
          { keys: ["드래그"], label: "가구 이동" },
          { keys: ["R"], label: "90° 회전" },
          { keys: ["Ctrl", "D"], label: "복제" },
          { keys: ["Del"], label: "삭제" },
          { keys: ["Ctrl", "Z"], label: "되돌리기" },
          { keys: ["휠"], label: "확대" },
        ];

  const openSection = (id: string) => {
    setRightCollapsed(false);
    window.setTimeout(() => document.getElementById(`sec-${id}`)?.scrollIntoView({ block: "start" }), 50);
  };

  return (
    <div className="ed-shell">
      <header className="et-topbar">
        <Link href={`/venue-versions/${context.event.venue_version_id}`} className="et-btn et-btn--icon" aria-label="공간 페이지로" title="공간 등록·검수 화면으로">
          <ArrowLeft className="et-ico" aria-hidden="true" />
        </Link>
        <div className="ed-title">
          <span className="et-topbar__sub">
            {context.event.venue_name} · {context.event.event_date} · {context.event.expected_participants}명
          </span>
          <span className="et-topbar__title">{context.event.name}</span>
        </div>
        <div className="et-vsep" />
        <Tabs
          label="배치안"
          value={layout.id}
          items={context.event.layouts.map((item, index) => ({
            id: item.id,
            label: item.name,
            href: `/layouts/${item.id}`,
            mark: index === 0 ? "a" : index === 1 ? "b" : undefined,
            hasError: item.id === layout.id && report.blocked,
          }))}
          renderLink={(item, className, content) => (
            <Link href={item.href ?? "#"} className={className} role="tab" aria-selected={item.id === layout.id}>
              {content}
              {item.hasError && <TriangleAlert className="et-ico et-ico--sm ed-tab-warn" aria-label="검증 오류" />}
            </Link>
          )}
        />
        <span className="ed-spacer" />
        <span className="et-caption et-muted ed-saved" aria-live="polite">
          {pending > 0 ? (
            "저장 중…"
          ) : savedAt ? (
            <>
              <Check className="et-ico et-ico--sm ed-ok" aria-hidden="true" /> 자동 저장됨 · r{layout.revision} ({fmtTime(savedAt)})
            </>
          ) : (
            <>
              <Check className="et-ico et-ico--sm ed-ok" aria-hidden="true" /> 저장됨 · r{layout.revision}
            </>
          )}
        </span>
        <IconButton icon={<Undo2 className="et-ico" />} label="되돌리기" shortcut="Ctrl Z" disabled={undoStack.current.length === 0} onClick={() => stepHistory("undo")} />
        <IconButton icon={<Redo2 className="et-ico" />} label="다시 실행" shortcut="Ctrl Shift Z" disabled={redoStack.current.length === 0} onClick={() => stepHistory("redo")} />
        <Button size="sm" icon={<Copy className="et-ico" />} onClick={() => void duplicateLayout()} loading={busy}>
          배치안 복제
        </Button>
        {sim.batch && (sim.batch.status === "succeeded" || sim.batch.status === "degraded") && (
          <>
            {sim.batch.representative_run_id && (
              <Link href={`/simulations/${sim.batch.representative_run_id}`} className="et-btn et-btn--primary et-btn--sm">
                <Play className="et-ico et-ico--sm" aria-hidden="true" /> 3D 시뮬레이션 보기
              </Link>
            )}
            <LinkButton href={`/simulation-batches/${sim.batch.id}`}>결과 리포트</LinkButton>
          </>
        )}
      </header>

      <div className="ed-body">
        <SidePanel
          side="left"
          title="3D 가구 · 소품"
          shortcut="["
          collapsed={leftCollapsed}
          onToggle={() => setLeftCollapsed(!leftCollapsed)}
          collapsedIcons={[
            ...CATALOG.slice(0, 6).map((item) => ({
              icon: <CatalogIcon type={item.modelPreset} />,
              label: `${item.label} 놓기`,
              onClick: () => {
                setPlacing(item);
                setPlacingRotation(0);
              },
            })),
            { icon: <Shapes className="et-ico" />, label: "구역 그리기", onClick: () => setDrawingZone(true) },
          ]}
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
                }}
              >
                {drawingZone ? "구역 그리기 끝내기" : `혼잡 구역 그리기 (${zones.length})`}
              </Button>
            </div>
          }
        >
          <div className="ed-catalog">
            <div className="ed-search">
              <Search className="et-ico et-ico--sm" aria-hidden="true" />
              <input
                className="et-input et-input--sm"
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

            <div className="ed-cat-pills" role="tablist" aria-label="가구 카테고리">
              {(
                [
                  ["all", "전체"],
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
                  <b>{placing.label}</b> 배치 중 ({placingRotation}°)
                </span>
                <div className="ed-placing-bar__acts">
                  <button type="button" className="et-link" onClick={() => setPlacingRotation((d) => (d + 90) % 360)}>
                    회전
                  </button>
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

            {visibleCustom.length > 0 && (
              <div>
                <div className="ed-cat-h">내 3D 모델 (.glb)</div>
                {visibleCustom.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="et-catalog-item"
                    aria-pressed={placing?.id === item.id}
                    onClick={() => {
                      setPlacing(placing?.id === item.id ? null : item);
                      setPlacingRotation(0);
                      setDrawingZone(false);
                      setSelectedId(null);
                    }}
                  >
                    <span className="et-catalog-item__sw">
                      <Box className="et-ico et-ico--sm" aria-hidden="true" />
                    </span>
                    <span className="ed-cat-label">{item.label}</span>
                    <small>GLB</small>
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
                      onClick={() => {
                        setPlacing(placing?.id === item.id ? null : item);
                        setPlacingRotation(0);
                        setDrawingZone(false);
                        setSelectedId(null);
                      }}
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
            {visibleBuiltin.length === 0 && visibleCustom.length === 0 && (
              <p className="et-caption et-muted ed-pad">
                &ldquo;{search}&rdquo;에 맞는 3D 가구·소품이 없습니다. 아래 버튼으로 직접 .glb 모델을 올릴 수도 있습니다.
              </p>
            )}
            <p className="et-caption et-muted ed-pad">원하는 오브젝트를 클릭한 뒤 3D 바닥을 클릭해 놓고, 드래그해 위치를 조절하세요.</p>
          </div>
        </SidePanel>

        <section className="ed-canvas et-canvas" aria-label="3D 공간 꾸미기 및 배치 캔버스" tabIndex={0}>
          {walk && glbUrl ? (
            <LayoutWalkthrough
              layoutId={layout.id}
              venueVersionId={context.event.venue_version_id}
              revision={layout.revision}
              doc={layout.doc}
              glbUrl={glbUrl}
              initialMode={walk}
              onClose={() => setWalk(null)}
            />
          ) : (
            <>
              <LayoutScene
                floor={floor}
                glbUrl={glbUrl}
                bundle={bundle}
                doc={preview?.doc ?? layout.doc}
                report={preview?.report ?? report}
                selectedId={preview ? null : selectedId}
                selectedZoneId={preview ? null : selectedZoneId}
                placing={preview ? null : placing}
                placingRotation={placingRotation}
                drawingZone={preview ? false : drawingZone}
                view={view}
                showZones={showZones}
                showNarrow={showNarrow}
                showLabels={showLabels}
                showCeiling={showCeiling}
                showRoomProps={showRoomProps}
                zoom={zoom}
                onSelect={(id) => {
                  setSelectedId(id);
                  if (id) setSelectedZoneId(null);
                }}
                onMove={(id, target) => !preview && void send([{ op: "move_object", id, center: target }])}
                onResize={(id, center, size) =>
                  void send([
                    { op: "resize_object", id, size },
                    { op: "move_object", id, center },
                  ])
                }
                onPlace={(point) => {
                  if (!placing) return;
                  const count = objects.current.filter((o) => (o.model_preset ?? o.type) === placing.modelPreset).length;
                  const object = makeObject(placing, point, count, placingRotation);
                  void send([{ op: "add_object", object }]);
                  setSelectedId(object.id);
                }}
                onDrawZone={(rect) => {
                  const zone = { id: `zone_${Math.random().toString(36).slice(2, 10)}`, label: `구역 ${zones.length + 1}`, polygon: rectPolygon(rect) };
                  void send([{ op: "add_zone", zone }]);
                  setSelectedZoneId(zone.id);
                }}
              />
              <div className="ed-canvas-bar">
                <div className="ed-canvas-bar__group ed-view-tools">
                  <SegmentedToggle<ViewMode>
                    label="시점"
                    value={view}
                    onChange={setView}
                    options={[
                      { value: "top", label: "평면", icon: <MapIcon className="et-ico et-ico--sm" /> },
                      { value: "perspective", label: "3D 도면", icon: <Box className="et-ico et-ico--sm" />, disabled: !webgl },
                      {
                        value: "render",
                        label: bundle ? "고화질 3D" : "3D 렌더",
                        icon: <Sparkles className="et-ico et-ico--sm" />,
                        disabled: !webgl,
                        loading: view === "render" && loading,
                      },
                    ]}
                  />
                  <div className="ed-walk-entry">
                    <Button
                      size="sm"
                      variant="primary"
                      icon={<Footprints className="et-ico et-ico--sm" />}
                      disabled={!glbUrl || !webgl || Boolean(preview)}
                      title={!glbUrl ? "공간 3D 모델이 아직 없습니다" : preview ? "AI 미리보기를 끈 뒤 둘러볼 수 있습니다" : "배치한 가구 그대로 1인칭·3인칭으로 걸어 봅니다"}
                      onClick={() => {
                        setSelectedId(null);
                        setSelectedZoneId(null);
                        setPlacing(null);
                        setDrawingZone(false);
                        setWalk(walkStart);
                      }}
                    >
                      둘러보기
                    </Button>
                    <select className="et-select et-select--sm" aria-label="둘러보기 시작 시점" value={walkStart} onChange={(event) => setWalkStart(event.target.value as WalkStart)}>
                      <option value="fp">1인칭</option>
                      <option value="tp">3인칭</option>
                    </select>
                  </div>
                </div>
                <div className="ed-canvas-bar__group ed-chips">
                  {view === "render" && (
                    <button type="button" className="et-chip" aria-pressed={showCeiling} onClick={() => setShowCeiling(!showCeiling)} title="천장을 열어 위에서 배치하거나 닫아 실내 분위기를 봅니다">
                      <Layers className="et-ico et-ico--sm" aria-hidden="true" /> 천장
                    </button>
                  )}
                  {view === "render" && bundle?.glb.props && (
                    <button type="button" className="et-chip" aria-pressed={showRoomProps} onClick={() => setShowRoomProps(!showRoomProps)} title="공간 원본의 기본 가구를 함께 겹쳐 봅니다">
                      <Sofa className="et-ico et-ico--sm" aria-hidden="true" /> 기존 가구
                    </button>
                  )}
                  <button type="button" className="et-chip" aria-pressed={showLabels} onClick={() => setShowLabels(!showLabels)}>
                    <Tag className="et-ico et-ico--sm" aria-hidden="true" /> 라벨
                  </button>
                  <button type="button" className="et-chip" aria-pressed={showZones} onClick={() => setShowZones(!showZones)}>
                    <Shapes className="et-ico et-ico--sm" aria-hidden="true" /> 구역
                  </button>
                  <button type="button" className="et-chip" aria-pressed={showNarrow} onClick={() => setShowNarrow(!showNarrow)}>
                    <Ruler className="et-ico et-ico--sm" aria-hidden="true" /> 통로 기준
                  </button>
                </div>
              </div>
              {preview && (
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
              {hintOpen && (
                <CanvasOverlay position="bl">
                  <ControlHint items={hintItems} onClose={() => setHintOpen(false)} />
                </CanvasOverlay>
              )}
              <CanvasOverlay position="br" className="et-zoom">
                <IconButton size="sm" icon={<ZoomIn className="et-ico" />} label="확대" onClick={() => setZoom({ kind: "in", n: Date.now() })} />
                <IconButton size="sm" icon={<ZoomOut className="et-ico" />} label="축소" onClick={() => setZoom({ kind: "out", n: Date.now() })} />
                <IconButton size="sm" icon={<Maximize className="et-ico" />} label="전체 맞춤" onClick={() => setZoom({ kind: "fit", n: Date.now() })} />
              </CanvasOverlay>
            </>
          )}
        </section>

        <SidePanel
          side="right"
          title={`${layout.name} 설정`}
          shortcut="]"
          collapsed={rightCollapsed}
          onToggle={() => setRightCollapsed(!rightCollapsed)}
          collapsedIcons={[
            { icon: <MousePointer2 className="et-ico" />, label: "선택한 오브젝트", onClick: () => openSection("selection") },
            { icon: <ShieldCheck className="et-ico" />, label: "검증 상태", alert: errors.length + warnings.length > 0, onClick: () => openSection("validation") },
            { icon: <Sparkles className="et-ico" />, label: "AI 지시", onClick: () => openSection("agent") },
            { icon: <Play className="et-ico" />, label: "시뮬레이션", onClick: () => openSection("simulation") },
            { icon: <Gauge className="et-ico" />, label: "사전 처리량", alert: (sim.precheck?.facilities ?? []).some((f) => f.status !== "ok"), onClick: () => openSection("precheck") },
            { icon: <Users className="et-ico" />, label: "운영 설정", onClick: () => openSection("demand") },
            { icon: <Shapes className="et-ico" />, label: "구역", onClick: () => openSection("zones") },
            { icon: <Ruler className="et-ico" />, label: "통로 기준", onClick: () => openSection("aisle") },
            { icon: <TriangleAlert className="et-ico" />, label: "확인할 문제", alert: report.issues.length > 0, onClick: () => openSection("issues") },
          ]}
          footer={<RunFooter sim={sim} blocked={report.blocked} locked={locked} />}
        >
          <Collapsible id="selection" title={selected ? `선택한 오브젝트 · ${selected.label}` : "선택한 오브젝트"} forceOpen={Boolean(selected)}>
            {selected && footprint && size && center ? (
              <div className="et-stack" key={selected.id}>
                <Inspector>
                  <InspectorRow label="이름">
                    <TextField inline label="오브젝트 이름" value={selected.label} onCommit={(label) => void send([{ op: "update_object", id: selected.id, label }])} />
                  </InspectorRow>
                  <InspectorRow label="3D 모델">
                    <select
                      className="et-select et-select--sm"
                      aria-label="3D 모델 프리셋"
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
                      {CATALOG_GROUPS.map((g) => (
                        <optgroup key={g.id} label={g.label}>
                          {CATALOG.filter((c) => c.group === g.id).map((c) => (
                            <option key={c.id} value={c.modelPreset}>
                              {c.label}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                      {customCatalog.length > 0 && (
                        <optgroup label="내 3D 모델 (.glb)">
                          {customCatalog.map((c) => (
                            <option key={c.id} value={`asset:${c.modelAssetId}`}>
                              {c.label}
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
                  <InspectorRow label="크기">
                    <div className="et-insp__pair">
                      <NumberField inline label="너비" unit="m" value={size[0]} onCommit={(v) => v && void send([{ op: "resize_object", id: selected.id, size: [v, size[1]] }])} />
                      <NumberField inline label="깊이" unit="m" value={size[1]} onCommit={(v) => v && void send([{ op: "resize_object", id: selected.id, size: [size[0], v] }])} />
                    </div>
                  </InspectorRow>
                  <InspectorRow label="위치">
                    <div className="et-insp__pair">
                      <NumberField inline label="X" unit="m" min={-1000} value={center[0]} onCommit={(v) => v != null && void send([{ op: "move_object", id: selected.id, center: [v, center[1]] }])} />
                      <NumberField inline label="Y" unit="m" min={-1000} value={center[1]} onCommit={(v) => v != null && void send([{ op: "move_object", id: selected.id, center: [center[0], v] }])} />
                    </div>
                  </InspectorRow>
                  <InspectorRow label="높이 · 회전">
                    <div className="et-insp__pair">
                      <NumberField inline label="높이" unit="m" value={selected.height_m} onCommit={(v) => v && void send([{ op: "update_object", id: selected.id, height_m: v }])} />
                      <NumberField inline label="회전" unit="°" step={15} min={-360} value={footprint.rotation_deg ?? 0} onCommit={(v) => void send([{ op: "rotate_object", id: selected.id, rotation_deg: v ?? 0 }])} />
                    </div>
                  </InspectorRow>
                  <InspectorRow label="시뮬레이션">
                    <span className="et-row">
                      <CatalogIcon type={selected.model_preset || selected.type} small />
                      {DESTINATION_TYPES.has(selected.type) ? `방문 시설 (${labelOf(selected.type)})` : "가구 · 소품 (보행 장애물)"}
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
                <div className="et-row">
                  <Button
                    size="sm"
                    icon={<RotateCw className="et-ico et-ico--sm" />}
                    onClick={() => void send([{ op: "rotate_object", id: selected.id, rotation_deg: (footprint.rotation_deg ?? 0) + 90 }])}
                  >
                    90° 회전
                  </Button>
                  <Button size="sm" icon={<CopyPlus className="et-ico et-ico--sm" />} onClick={() => duplicateObject(selected)}>
                    복제
                  </Button>
                  <Button size="sm" variant="danger" icon={<Trash2 className="et-ico et-ico--sm" />} onClick={() => deleteObject(selected)}>
                    삭제
                  </Button>
                </div>
                {DESTINATION_TYPES.has(selected.type) && (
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
              </div>
            ) : (
              <p className="et-caption et-muted">
                왼쪽 검색창에서 의자·테이블·소파·조명을 골라 3D 공간에 배치하거나, 이미 놓인 가구를 클릭해 드래그·회전·색상·치수를 바꿀 수 있습니다.
              </p>
            )}
          </Collapsible>

          <Collapsible id="validation" title="검증 상태" summary={validationSummary} pinned>
            <ul className="ed-checks">
              <li>
                {locked ? <TriangleAlert className="et-ico et-ico--sm ed-warn" /> : <Check className="et-ico et-ico--sm ed-ok" />}
                공간 {context.event.venue_tier === "standard" ? "Standard" : "Basic"} 등급{locked && " · 혼잡·대기 수치 제공 안 함"}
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
            </ul>
            {locked && (
              <Banner tone="warning" compact>
                Basic 등급 공간이라 혼잡·대기 수치는 제공되지 않습니다.
              </Banner>
            )}
          </Collapsible>

          <Collapsible id="agent" title="AI 지시" summary={preview ? "미리보기 중" : undefined}>
            <AgentPanel layoutId={layoutId} revision={layout.revision} preview={preview} onPreview={setPreview} onApplied={applyAgent} onBatch={followBatch} />
          </Collapsible>

          <Collapsible id="simulation" title="시뮬레이션" summary={<SimulationSummary sim={sim} />} pinned>
            <SimulationSection sim={sim} eventId={context.event.id} />
          </Collapsible>

          <Collapsible id="precheck" title="사전 처리량" summary={precheckSummary(sim.precheck)}>
            <PrecheckSection precheck={sim.precheck} />
          </Collapsible>

          <Collapsible id="demand" defaultOpen={false} title="운영 설정" summary={demand ? `${demand.total_participants}명 · ${demand.arrival.gate_open}부터` : undefined}>
            <DemandSection sim={sim} demand={demand} isDefault={demandIsDefault} doc={layout.doc} />
          </Collapsible>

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

          <Collapsible id="issues" title="확인할 문제" summary={report.issues.length ? `${report.issues.length}건` : "없음"}>
            {report.issues.length === 0 ? (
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
    </div>
  );
}
