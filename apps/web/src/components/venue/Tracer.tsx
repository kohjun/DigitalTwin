"use client";

import {
  ArrowLeft,
  BadgeCheck,
  Box,
  Check,
  Circle,
  CircleAlert,
  CircleHelp,
  CopyPlus,
  DoorOpen,
  Grid2x2,
  Hexagon,
  ImagePlus,
  Landmark,
  LayoutPanelLeft,
  MousePointer2,
  PanelTop,
  Redo2,
  Ruler,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  SquareDashed,
  TriangleAlert,
  Undo2,
  Upload,
  Video,
  Waypoints,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import { useConfirm } from "@/components/feedback/Confirm";
import { useToast } from "@/components/feedback/Toast";
import { Term } from "@/components/feedback/Tooltip";
import { Button, IconButton, LinkButton, cx } from "@/components/ui/Button";
import { CanvasOverlay, ControlHint } from "@/components/ui/Canvas";
import type { HintItem } from "@/components/ui/Canvas";
import { Badge } from "@/components/ui/Data";
import { Checkbox } from "@/components/ui/Form";
import { Banner, EmptyState, PageSkeleton } from "@/components/ui/Notice";
import { SidePanel } from "@/components/ui/Surface";
import { Tabs } from "@/components/ui/Toggle";
import { fmtNum } from "@/lib/format";
import GlbPreview from "@/components/venue/GlbPreview";
import { NumberField } from "@/components/venue/Fields";
import Inspector from "@/components/venue/Inspector";
import BoundarySketch from "@/components/venue/BoundarySketch";
import SiteSurveyImport from "@/components/venue/SiteSurveyImport";
import PlanCanvas from "@/components/venue/PlanCanvas";
import { PlanFloors } from "@/components/venue/PlanFloors";
import { PlanConnections } from "@/components/venue/PlanConnections";
import { TapeStart, DrawingReview } from "@/components/venue/TapeStart";
import type { TapeResult } from "@/components/venue/TapeStart";
import { UploadGuide } from "@/components/venue/UploadGuide";
import { resolveVenueBundle } from "@/components/walkthrough/source";
import type { ResolvedVenueBundle } from "@/components/walkthrough/source";
import { ApiError, api } from "@/lib/api";
import type { ClosedDoorPanel, DxfPreview, EditorState, Floor, Geometry, Measurement, Point, ReportOut, VenueOut, VersionOut } from "@/lib/api";
import { cadUnits } from "@/lib/installation";
import { calibrationScales, dist, ensureCcw, newId, rectPoints, ringProblem, roundPoint, signedArea } from "@/lib/plan-geometry";
import type { Selection, Tool } from "@/lib/plan-types";

type Doc = { geometry: Geometry; editor: EditorState };

const TOOLS: readonly (readonly [Tool, string, LucideIcon])[] = [
  ["select", "선택", MousePointer2],
  ["calibrate", "기준선(도면 배율)", Ruler],
  ["rect", "사각 공간", Square],
  ["space", "다각 공간", Hexagon],
  ["door", "문", DoorOpen],
  ["window", "창문", PanelTop],
  ["column", "기둥", Grid2x2],
  ["fixed", "고정 시설", Landmark],
  ["zone", "바닥 단차·경사", LayoutPanelLeft],
  ["nogo", "금지 구역", SquareDashed],
  ["safety", "안전 시설", ShieldAlert],
  ["span", "통로 실측", Waypoints],
];

const TOOL_HINTS: Partial<Record<Tool, HintItem[]>> = {
  select: [
    { keys: ["클릭"], label: "선택" },
    { keys: ["드래그"], label: "꼭짓점 이동" },
    { keys: ["Ctrl", "Z"], label: "되돌리기" },
    { keys: ["휠"], label: "확대" },
  ],
  calibrate: [{ keys: ["클릭", "클릭"], label: "치수를 아는 구간 두 점" }],
  rect: [{ keys: ["드래그"], label: "사각형 공간" }],
  space: [
    { keys: ["클릭"], label: "꼭짓점 추가" },
    { keys: ["더블클릭"], label: "닫기" },
  ],
  span: [{ keys: ["클릭", "클릭"], label: "통로 양쪽 두 점" }],
};

const SAVE_LABEL = { saved: "저장됨", dirty: "저장 대기", saving: "저장 중", failed: "저장 실패" } as const;

type PlanMeta = {
  image_size?: [number, number];
  dxf_key?: string;
  cad_reference?: Floor["cad_reference"];
  outline_key?: string;
  pdf_kind?: "vector" | "raster";
  scale_denominator?: number;
  m_per_px?: number;
  source_px?: [number, number];
  warnings?: { code: string; message: string }[];
  draft_key?: string;
  draft_error?: string;
  draft_summary?: {
    spaces: number;
    doors: number;
    doors_unmatched: number;
    columns: number;
    dimensions: number;
    overridden_dimensions: { shown_m: number; actual_m: number }[];
    main_entrance_guessed: string | null;
  };
};

/** 올린 도면을 어떻게 처리했는지와 경고(저해상도·스캔본·축척 없음)를 보여 줍니다. */
function PlanNotice({ meta, onGuide, onImport, busy, readOnly }: { meta: PlanMeta; onGuide: () => void; onImport: () => void; busy: boolean; readOnly: boolean }) {
  const draft = meta.draft_summary;
  const kind = meta.dxf_key ? "DXF" : meta.pdf_kind === "vector" ? "벡터 PDF" : meta.pdf_kind === "raster" ? "스캔본 PDF(이미지로 처리)" : "이미지";
  const detail = meta.scale_denominator ? ` · 축척 1:${meta.scale_denominator}로 배율 자동 설정` : "";
  const size = meta.source_px ?? meta.image_size;
  const warnings = meta.warnings ?? [];
  return (
    <section className="et-stack" style={{ gap: 6, marginBottom: 16 }}>
      <div className="et-caption et-muted">
        올린 도면: {kind}
        {detail}
        {!meta.dxf_key && size && size[0] > 0 ? ` · ${size[0]}×${size[1]}px` : ""}
      </div>
      {meta.cad_reference && <div className="et-caption">도면 원점의 원본 CAD 좌표 · X {meta.cad_reference.origin[0]} · Y {meta.cad_reference.origin[1]} {cadUnits[meta.cad_reference.unit_code]}</div>}
      {meta.dxf_key && meta.cad_reference === null && <div className="et-caption">원본 좌표 내보내기에는 단위가 지정된 XY 평면 DXF가 필요합니다.</div>}
      {warnings.map((w) => (
        <Banner key={w.code} tone="warning" compact action={<LinkButton onClick={onGuide}>업로드 주의사항</LinkButton>}>
          {w.message}
        </Banner>
      ))}
      {draft && !readOnly && (
        <Banner
          tone="info"
          compact
          title="도면에서 공간 초안을 만들 수 있습니다"
          action={
            <Button size="sm" variant="primary" loading={busy} onClick={onImport}>
              초안 만들기
            </Button>
          }
        >
          실 {draft.spaces}개 · 문 {draft.doors}개 · 기둥 {draft.columns}개 · 도면 치수 {draft.dimensions}개를 읽었습니다.
          {draft.main_entrance_guessed ? " 주 출입구 표시가 없어 가장 넓은 바깥 문으로 정했습니다." : ""}
          {draft.doors_unmatched > 0 ? ` 벽 틈과 맞지 않은 문 ${draft.doors_unmatched}개는 빠졌습니다.` : ""}
          {draft.overridden_dimensions.length > 0
            ? ` 글자를 덮어쓴 치수 ${draft.overridden_dimensions.length}개(${draft.overridden_dimensions.map((d) => `표시 ${d.shown_m}m, 실제 ${d.actual_m}m`).join(" · ")})는 실측 대조에서 오류로 표시됩니다.`
            : ""}
        </Banner>
      )}
      {meta.draft_error && !readOnly && (
        <Banner tone="warning" compact title="공간 초안을 만들지 못했습니다">
          {meta.draft_error} 외곽선 후보를 공간으로 추가하거나 직접 그려 주세요.
        </Banner>
      )}
    </section>
  );
}

function message(caught: unknown, fallback: string): string {
  return caught instanceof ApiError ? caught.message : fallback;
}

export default function Tracer({ versionId, floorId }: { versionId: string; floorId?: string }) {
  const router = useRouter();
  const [version, setVersion] = useState<VersionOut | null>(null);
  const [venue, setVenue] = useState<VenueOut | null>(null);
  const [doc, setDoc] = useState<Doc | null>(null);
  const [measurements, setMeasurements] = useState<Measurement[]>([]);
  const [report, setReport] = useState<ReportOut | null>(null);
  const [dxf, setDxf] = useState<DxfPreview | null>(null);
  const [tool, setTool] = useState<Tool>("select");
  const [boundary, setBoundary] = useState<Point[]>([]);
  const [boundaryKind, setBoundaryKind] = useState("hall");
  const [siteImportOpen, setSiteImportOpen] = useState(false);
  const [boundaryError, setBoundaryError] = useState("");
  const editBoundary = useCallback((points: Point[]) => {
    if (points.some(point => point.some(value => !Number.isSafeInteger(Math.round(value * 1000))))) {
      setBoundaryError("프로젝트 원점에서 밀리미터 단위로 표현할 수 있는 좌표를 입력하세요."); return;
    }
    setBoundary(points); setBoundaryError("");
  }, []);
  const [selection, setSelection] = useState<Selection>(null);
  const [tab, setTab] = useState<"props" | "review">("props");
  const [returnDesign, setReturnDesign] = useState<{id:string;view:string;version:string}>();
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    if (query.get("tab") !== "review") return;
    setTab("review");
    const id = query.get("design");
    const view = query.get("view");
    if (id && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) {
      setReturnDesign({id,view:view==="top" || view==="perspective" ? view : "render",version:versionId});
    }
  }, [versionId]);
  const [saveState, setSaveState] = useState<keyof typeof SAVE_LABEL>("saved");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [panelCollapsed, setPanelCollapsed] = useState(false);
  const [hintOpen, setHintOpen] = useState(true);
  const toast = useToast();
  const confirm = useConfirm();
  const [preview, setPreview] = useState<{ url: string; doors?: ClosedDoorPanel[] } | null>(null);
  const [pendingCal, setPendingCal] = useState<[Point, Point] | null>(null);
  const [pendingSpan, setPendingSpan] = useState<[Point, Point] | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);
  const [studioBusy, setStudioBusy] = useState(false);
  const [bundle, setBundle] = useState<ResolvedVenueBundle | null>(null);

  const docRef = useRef<Doc | null>(null);
  const revision = useRef(0);
  const undoStack = useRef<Doc[]>([]);
  const redoStack = useRef<Doc[]>([]);
  const dragBase = useRef<Doc | null>(null);
  const timer = useRef<number | null>(null);
  const inFlight = useRef(false);
  const dirty = useRef(false);

  const readOnly = version?.status !== "draft";
  const floor: Floor | null = doc ? doc.geometry.floors[0] : null;

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const loaded = await api.getVersion(versionId, floorId);
        const loadedVenue = await api.getVenue(loaded.venue_id);
        if (!active) return;
        const underlay = loaded.editor.underlay;
        const asset = underlay && loadedVenue.assets.find((a) => a.id === underlay.asset_id);
        const preview = asset && (asset.meta.dxf_key || asset.meta.outline_key) ? await api.dxf(asset.id) : null;
        if (!active) return;
        const initial = { geometry: loaded.geometry, editor: loaded.editor };
        docRef.current = initial;
        revision.current = loaded.revision;
        setDoc(initial);
        setVersion(loaded);
        setVenue(loadedVenue);
        setMeasurements(loaded.measurements);
        setReport(loaded.report);
        setDxf(preview);
        setBundle(null);
        if (loaded.report.compiled_ok && loaded.geometry.floors[0]?.spaces.length) {
          resolveVenueBundle(loaded.id, async () => (await api.venueWalkthrough(loaded.id, floorId)).walkthrough.geometry_sha256)
            .then(resolved => active && setBundle(resolved));
        }
      } catch (caught) {
        if (active) setLoadError(message(caught, "공간을 불러오지 못했습니다. API 서버를 확인하세요."));
      }
    })();
    return () => {
      active = false;
    };
  }, [versionId, floorId]);

  const absorb = useCallback((next: VersionOut) => {
    revision.current = next.revision;
    setVersion(next);
    setReport(next.report);
  }, []);

  const flush = useCallback(async (): Promise<boolean> => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    if (inFlight.current) {
      dirty.current = true;
      return false;
    }
    const current = docRef.current;
    if (!current) return false;
    inFlight.current = true;
    dirty.current = false;
    setSaveState("saving");
    try {
      const selectedFloor = current.geometry.floors[0];
      const scoped = { ...current.geometry, floors: [selectedFloor], vertical_links: [] };
      absorb(await api.saveGeometry(versionId, revision.current, scoped, current.editor, floorId ?? selectedFloor.id));
      setSaveState("saved");
    } catch (caught) {
      setSaveState("failed");
      toast.error(message(caught, "저장하지 못했습니다."), { action: { label: "다시 시도", onClick: () => void flushRef.current() } });
      return false;
    } finally {
      inFlight.current = false;
    }
    return dirty.current ? flush() : true;
  }, [absorb, versionId, floorId, toast]);
  const flushRef = useRef(flush);
  flushRef.current = flush;

  const scheduleSave = useCallback(() => {
    setSaveState("dirty");
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), 500);
  }, [flush]);

  const change = useCallback(
    (next: Doc, commit = true) => {
      const current = docRef.current;
      if (!current) return;
      if (!commit) {
        dragBase.current = dragBase.current ?? current;
        docRef.current = next;
        setDoc(next);
        return;
      }
      undoStack.current.push(dragBase.current ?? current);
      redoStack.current = [];
      dragBase.current = null;
      docRef.current = next;
      setDoc(next);
      scheduleSave();
    },
    [scheduleSave],
  );

  const changeFloor = useCallback(
    (next: Floor, commit = true, reference?: EditorState["survey_reference"]) => {
      const current = docRef.current;
      if (!current) return;
      const editor = reference ? { ...current.editor, survey_reference: reference } : current.editor;
      change({ editor, geometry: { ...current.geometry, floors: [next, ...current.geometry.floors.slice(1)] } }, commit);
    },
    [change],
  );

  const changeEditor = useCallback(
    (patch: Partial<EditorState>) => {
      const current = docRef.current;
      if (current) change({ ...current, editor: { ...current.editor, ...patch } });
    },
    [change],
  );

  const history = useCallback(
    (from: { current: Doc[] }, to: { current: Doc[] }) => {
      const target = from.current.pop();
      const current = docRef.current;
      if (!target || !current) return;
      to.current.push(current);
      docRef.current = target;
      setDoc(target);
      setSelection(null);
      scheduleSave();
    },
    [scheduleSave],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement || event.target instanceof HTMLTextAreaElement) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (readOnly) return;
        if (event.shiftKey) history(redoStack, undoStack);
        else history(undoStack, redoStack);
      } else if (event.key === "]") {
        setPanelCollapsed((v) => !v);
      } else if (event.key === "?") {
        setHintOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [history, readOnly]);

  const saveMeasurements = useCallback(
    async (next: Measurement[]) => {
      setMeasurements(next);
      try {
        await flush();
        absorb(await api.saveMeasurements(versionId, next, floorId));
      } catch (caught) {
        toast.error(message(caught, "실측값을 저장하지 못했습니다."));
      }
    },
    [absorb, flush, versionId, floorId, toast],
  );

  const setMeasure = useCallback(
    (ref: string, value: number | null) => {
      const others = measurements.filter((m) => m.target_ref !== ref);
      void saveMeasurements(value == null ? others : [...others, { target_ref: ref, measured_m: value, method: "tape" }]);
    },
    [measurements, saveMeasurements],
  );

  async function upload(event: ChangeEvent<HTMLInputElement>, kind: string) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (files.length === 0 || !venue) return;
    setBusy(true);
    try {
      if (kind === "photo_ref") {
        for (const file of files) {
          await api.uploadAsset(venue.id, "photo_ref", file);
        }
        toast.success(`공간 참고 사진 ${files.length}장을 저장했습니다`, { sub: "3D 공간 모델링·인테리어 스타일 참고 자료로 보관합니다." });
      } else {
        const file = files[0];
        const asset = await api.uploadAsset(venue.id, kind, file);
        if (kind === "floor_plan") {
          const meta = asset.meta as PlanMeta;
          const warned = (meta.warnings ?? []).some((w) => w.code === "LOW_RES");
          if (meta.dxf_key) {
            setDxf(await api.dxf(asset.id));
            changeEditor({ underlay: { asset_id: asset.id, image_size: [0, 0], opacity: 0.6 }, calibrations: [] });
            toast.success("DXF를 불러왔습니다", { sub: "닫힌 외곽선은 오른쪽 패널에서 공간으로 추가할 수 있습니다." });
          } else if (meta.image_size && meta.pdf_kind === "vector" && meta.m_per_px) {
            const [w, h] = meta.image_size;
            setDxf(meta.outline_key ? await api.dxf(asset.id) : null);
            changeEditor({
              underlay: { asset_id: asset.id, image_size: meta.image_size, opacity: 0.6 },
              calibrations: [
                { p1: [0, 0], p2: [w, 0], real_m: w * meta.m_per_px },
                { p1: [0, 0], p2: [0, h], real_m: h * meta.m_per_px },
              ],
            });
            setTool("select");
            toast.success(`벡터 PDF · 축척 1:${meta.scale_denominator}로 배율을 맞췄습니다`, { sub: "외곽선은 오른쪽 패널에서 공간으로 추가하고, 아는 치수 하나로 실측 대조해 확인하세요." });
          } else if (meta.image_size) {
            setDxf(null);
            changeEditor({ underlay: { asset_id: asset.id, image_size: meta.image_size, opacity: 0.6 }, calibrations: [] });
            setTool("calibrate");
            const what = meta.pdf_kind === "vector" ? "벡터 PDF를 올렸습니다" : meta.pdf_kind === "raster" ? "스캔본 PDF를 이미지로 올렸습니다" : "도면을 올렸습니다";
            if (warned) toast.error(`${what} · 해상도가 낮습니다`, { sub: "오른쪽 패널의 안내를 확인하세요. 고해상도 원본이 있으면 다시 올려 주세요." });
            else toast.success(what, { sub: "치수를 아는 구간을 가로·세로로 하나씩 찍어 배율을 맞추세요." });
          }
        } else {
          toast.success("영상을 저장했습니다", { sub: "3D 공간 참고 및 검수 자료로 보관합니다." });
        }
      }
      setVenue(await api.getVenue(venue.id));
    } catch (caught) {
      toast.error(message(caught, "파일을 올리지 못했습니다."));
    } finally {
      setBusy(false);
    }
  }

  function quickRect(width: number, depth: number) {
    if (!floor) return;
    const id = newId("sp");
    changeFloor({
      ...floor,
      spaces: [
        ...floor.spaces,
        {
          id,
          name: "메인 공간",
          kind: "hall",
          boundary: rectPoints([0, 0], [width, depth]),
          ceiling_m: 3.0,
          clear_height_m: 2.8,
          source: "estimated",
        },
      ],
    });
    setSelection({ kind: "space", id });
    setTab("props");
  }

  function finishBoundary(points: Point[]) {
    if (!floor || readOnly) return;
    const ring = points.map(roundPoint);
    if (ring.length > 2 && dist(ring[0], ring[ring.length - 1]) === 0) ring.pop();
    const issue = ringProblem(ring);
    if (issue) { setBoundaryError(issue); return; }
    const id = newId("sp");
    const ordered = signedArea(ring) < 0 ? [ring[0], ...ring.slice(1).reverse()] : ring;
    changeFloor({ ...floor, spaces: [...floor.spaces, { id, name: `공간 ${floor.spaces.length + 1}`, kind: boundaryKind,
      boundary: ordered, ceiling_m: 3, clear_height_m: 2.8, source: doc?.editor.underlay || dxf ? "drawing" : "estimated" }] });
    editBoundary([]); setSelection({ kind: "space", id }); setTool("select"); setTab("props");
  }

  function selectTool(next: Tool) {
    setTool(next);
    if (next === "space") { setTab("props"); setPanelCollapsed(false); }
  }

  async function importDraft() {
    const assetId = docRef.current?.editor.underlay?.asset_id;
    if (!assetId || !floor) return;
    const run = async () => {
      await flush();
      const next = await api.importDraft(versionId, revision.current, assetId, floorId);
      const current = docRef.current;
      if (current) {
        undoStack.current = [];
        redoStack.current = [];
        const updated = { geometry: next.geometry, editor: next.editor };
        docRef.current = updated;
        setDoc(updated);
      }
      setMeasurements(next.measurements);
      absorb(next);
      setSelection(null);
    };
    if (floor.spaces.length > 0) {
      const result = await confirm({
        title: "지금 그린 내용을 도면 초안으로 바꿀까요?",
        tone: "danger",
        confirmLabel: "초안으로 바꾸기",
        body: <>공간 {floor.spaces.length}개와 대조 치수 {measurements.length}개 · 도면 기준 {measurements.filter(m=>m.method==="drawing").length}개가 도면에서 읽은 초안으로 바뀝니다. 되돌릴 수 없습니다.</>,
        action: run,
      });
      if (!result.confirmed) return;
    } else {
      setBusy(true);
      try {
        await run();
      } catch (caught) {
        toast.error(message(caught, "초안을 만들지 못했습니다."));
        return;
      } finally {
        setBusy(false);
      }
    }
    toast.success("도면에서 공간 초안을 만들었습니다", { sub: "실 이름, 문 용도, 천장 높이를 확인하고 검수 탭에서 3D 모델을 만드세요." });
  }

  function createFromTape(result: TapeResult) {
    if (!floor) return;
    changeFloor({ ...floor, spaces: [...floor.spaces, result.space], openings: [...(floor.openings ?? []), ...result.openings] });
    void saveMeasurements([...measurements, ...result.measurements]);
    setSelection({ kind: "space", id: result.space.id });
    setTab("props");
    toast.success("실측값으로 공간을 만들었습니다", { sub: "가로·세로와 주 출입구가 들어가 Basic 조건을 채웠습니다. 검수 탭에서 3D 모델을 만들고 승인하세요." });
  }

  function addDxfPolygon(polygon: Point[]) {
    if (!floor) return;
    const id = newId("sp");
    changeFloor({
      ...floor,
      spaces: [
        ...floor.spaces,
        { id, name: `공간 ${floor.spaces.length + 1}`, kind: "hall", boundary: ensureCcw(polygon), ceiling_m: 3.0, clear_height_m: 2.8, source: "drawing" },
      ],
    });
    setSelection({ kind: "space", id });
  }

  async function compile() {
    setBusy(true);
    try {
      if (!readOnly && saveState !== "saved" && !(await flush())) return;
      const result = await api.compile(versionId, floorId, true);
      setReport(result.report);
      setVersion(current => current && { ...current, unbuilt_floor_ids: result.unbuilt_floor_ids });
      if (result.artifacts[0]) setPreview({ url: api.artifactUrl(result.artifacts[0].id), doors: result.closed_doors });
      else toast.error("구조 오류를 먼저 해결해야 3D 모델을 만들 수 있습니다.");
    } catch (caught) {
      toast.error(message(caught, "3D 모델을 만들지 못했습니다."));
    } finally {
      setBusy(false);
    }
  }

  async function approve() {
    if (!venue || !version) return;
    const result = await confirm({
      title: "이 공간을 승인할까요?",
      tone: "primary",
      confirmLabel: "공간 승인",
      body: (
        <>
          <p>{venue.name} v{version.number}의 도면이 고정됩니다. 이후 도면 수정은 새 버전에서 합니다.</p>
          <p>{report?.quality.tier === "basic"
            ? "배치용 승인입니다. 대기·혼잡을 계산하려면 취소하고 남은 검수를 마치세요."
            : version.floors.length > 1 ? "모든 층이 군중 분석 조건을 충족해야 대기·혼잡을 계산할 수 있습니다." : "이 공간으로 행사를 만들고 대기·혼잡을 계산할 수 있습니다."}</p>
          {measurements.some(m=>m.method==="drawing") && <small>현재 층 치수 {measurements.length}개 중 도면 기준 {measurements.filter(m=>m.method==="drawing").length}개</small>}
        </>
      ),
      action: async () => {
        if (saveState !== "saved" && !(await flush())) throw new Error("도면을 저장한 뒤 승인하세요.");
        absorb(await api.approve(versionId, floorId));
        setTool("select");
      },
    });
    if (result.confirmed) toast.success("공간을 승인했습니다");
  }

  async function newVersion() {
    if (!version) return;
    setBusy(true);
    try {
      const created = await api.createVersion(version.venue_id, version.id);
      toast.success(`v${created.number}을(를) 만들었습니다`);
      router.push(`/venue-versions/${created.id}`);
    } catch (caught) {
      toast.error(message(caught, "새 버전을 만들지 못했습니다."));
      setBusy(false);
    }
  }

  async function returnToEvent() {
    if (!returnDesign || returnDesign.version !== versionId || version?.status !== "approved") return;
    setStudioBusy(true);
    try {
      const source = await api.getLayout(returnDesign.id);
      if (source.event || source.venue_version_id !== versionId || source.layout.id !== returnDesign.id) {
        toast.error("현재 공간 버전과 연결된 원본 설계가 아닙니다.");
        return;
      }
      router.push("/layouts/"+source.layout.id+"?view="+returnDesign.view+"&mode=setup");
    } catch (caught) {
      toast.error(message(caught, "원래 배치를 불러오지 못했습니다."));
    } finally {
      setStudioBusy(false);
    }
  }

  async function open3DStudio() {
    if (!version) return;
    setStudioBusy(true);
    try {
      if (!readOnly) {
        if (!(await flush())) {
          toast.info("도면을 저장한 뒤 편집기를 열어 주세요.");
          setStudioBusy(false);
          return;
        }
        await api.compile(version.id, floorId, true);
      }
      const studio = await api.openStudio(version.id, floorId);
      router.push(`/layouts/${studio.layout_id}?view=render`);
    } catch (caught) {
      toast.error(message(caught, "3D 공간 꾸미기 화면을 열지 못했습니다."));
      setStudioBusy(false);
    }
  }

  async function switchFloor(id: string | null, name = "", elevation = 0) {
    if (busy || (!readOnly && saveState === "saving")) return;
    setBusy(true);
    try {
      if (!readOnly && saveState !== "saved" && !(await flush())) return;
      const target = id ?? (await api.addFloor(versionId, revision.current, name, elevation)).geometry.floors[0].id;
      const query = new URLSearchParams({floor:target});
      if (returnDesign?.version===versionId) {
        query.set("tab","review");
        query.set("design",returnDesign.id);
        query.set("view",returnDesign.view);
      }
      router.push("/venue-versions/"+versionId+"?"+query);
    } catch (caught) {
      toast.error(message(caught, "층을 열지 못했습니다."));
    } finally {
      setBusy(false);
    }
  }

  const measuredRefs = useMemo(() => new Set(measurements.map((m) => m.target_ref)), [measurements]);
  const spans = useMemo(
    () =>
      measurements
        .filter((m) => m.target_ref.startsWith("span/"))
        .map((m) => {
          const v = m.target_ref.slice(5).split(",").map(Number);
          return [
            [v[0], v[1]],
            [v[2], v[3]],
          ] as [Point, Point];
        }),
    [measurements],
  );

  if (!doc || !floor || !version || !venue) {
    return loadError ? <EmptyState tone="error" icon={<CircleAlert className="et-ico" />} title="공간을 열지 못했습니다" text={loadError} /> : <PageSkeleton />;
  }

  const editor = doc.editor;
  const underlay = editor.underlay ?? null;
  const imageUrl = underlay && underlay.image_size[0] > 0 ? api.assetUrl(underlay.asset_id) : null;
  const planMeta = underlay ? ((venue.assets.find((a) => a.id === underlay.asset_id)?.meta ?? null) as PlanMeta | null) : null;
  const scales = calibrationScales(editor.calibrations ?? []);
  const confirmations = editor.confirmations ?? { fixtures_reviewed: false, no_corridors: false };
  const issues = report?.issues ?? [];
  const quality = report?.quality;
  const missingModels = version.floors.filter(f => version.unbuilt_floor_ids?.includes(f.id));
  const approveReason = readOnly ? null
    : saveState !== "saved" ? "도면 저장을 마치면 승인할 수 있습니다."
    : report?.compiled_ok !== true ? "도면의 구조 오류를 먼저 해결하세요."
    : quality?.tier == null ? "가로·세로와 주 출입구를 확인하세요."
    : !version.unbuilt_floor_ids ? "새로고침해 3D 모델의 준비 상태를 확인하세요."
    : missingModels.length ? `3D 모델이 필요한 층 · ${missingModels.map(f => f.name).join(", ")}` : null;
  const nextModel = missingModels.find(f => f.id === floor.id) ?? missingModels[0];
  const canApprove = !readOnly && !approveReason;
  const step = tab === "review" ? 3 : floor.spaces.length > 0 || underlay ? 2 : 1;
  const passedChecks = quality?.checks.filter((c) => c.ok).length ?? 0;
  const hasErrors = issues.some((i) => i.severity === "error");
  const statusLabel = version.status === "draft" ? "작성 중" : version.status === "approved" ? "승인됨" : "이전 버전";
  const hint = TOOL_HINTS[readOnly ? "select" : tool];

  return (
    <div className="ed-shell">
      <header className="et-topbar tr-topbar">
        <Link href="/spaces" className="et-btn et-btn--icon" aria-label="공간 목록으로">
          <ArrowLeft className="et-ico" aria-hidden="true" />
        </Link>
        <div className="ed-title">
          <span className="et-topbar__sub">
            공간 / v{version.number} · {statusLabel}
          </span>
          <span className="et-topbar__title">{venue.name} · 공간 등록</span>
        </div>
        <div className="et-vsep" />
        <ol className="et-steps tr-steps" aria-label="등록 및 꾸미기 단계">
          {[
            ["도면 올리기", "도면"], ["벽 그리기·실측 치수", "치수"],
            ["검수·승인", "검수"], ["3D 꾸미기·배치", "3D 배치"],
          ].map(([name, shortName], i) => {
            const approved = version.status === "approved";
            const isDone = i === 0 ? floor.spaces.length > 0 : i === 1
              ? quality?.tier != null && measurements.length > 0 : i === 2 && approved;
            const isCurrent = approved ? i === 3 : i + 1 === step;
            return (
              <li key={name} className={cx("et-step", isDone && "is-done", isCurrent && "is-current")}>
                <button
                  type="button"
                  className="tr-step-btn"
                  aria-label={name}
                  aria-current={isCurrent ? "step" : undefined}
                  onClick={() => {
                    if (i === 3) void open3DStudio();
                    else setTab(i === 2 ? "review" : "props");
                  }}
                >
                  <span className="et-step__n" aria-hidden="true">{isDone ? <Check className="et-ico et-ico--sm" /> : i + 1}</span>
                  <span className="tr-step-full">{name}</span><span className="tr-step-short">{shortName}</span>
                </button>
              </li>
            );
          })}
        </ol>
        <span className="ed-spacer" />
        {!readOnly && (
          <span className={cx("et-caption ed-saved", saveState === "failed" ? "ed-bad" : "et-muted")} aria-live="polite">
            {saveState === "saved" && <Check className="et-ico et-ico--sm" aria-hidden="true" />}
            {SAVE_LABEL[saveState]}
          </span>
        )}
        {!readOnly && (
          <>
            <IconButton icon={<Undo2 className="et-ico" />} label="되돌리기" shortcut="Ctrl Z" onClick={() => history(undoStack, redoStack)} />
            <IconButton icon={<Redo2 className="et-ico" />} label="다시 실행" shortcut="Ctrl Shift Z" onClick={() => history(redoStack, undoStack)} />
            <IconButton icon={<CircleHelp className="et-ico" />} label="업로드 주의사항" onClick={() => setGuideOpen(true)} />
            <label className={cx("et-btn et-btn--secondary et-btn--sm tr-file", busy && "is-busy")} title="DXF · 벡터 PDF · 고해상도 이미지(긴 변 2,000px 이상)">
              {busy ? <span className="et-spinner" aria-hidden="true" /> : <Upload className="et-ico" aria-hidden="true" />}
              {busy ? "처리 중" : "도면 올리기"}
              <input type="file" accept=".pdf,.png,.jpg,.jpeg,.dxf" onChange={(e) => void upload(e, "floor_plan")} disabled={busy} />
            </label>
          </>
        )}
        {!readOnly && Boolean(floor?.spaces.length) && (
          <Button size="sm" variant="secondary" loading={studioBusy} onClick={() => void open3DStudio()}>가구 배치 편집</Button>
        )}
        {readOnly && version.status === "approved" && (
          <>
            <Button size="sm" variant="primary" icon={<Sparkles className="et-ico" />} loading={studioBusy} onClick={() => void open3DStudio()}>
              3D 공간 꾸미기 · 배치
            </Button>
            <Button size="sm" variant="secondary" icon={<CopyPlus className="et-ico" />} loading={busy} onClick={() => void newVersion()}>
              새 버전
            </Button>
          </>
        )}
      </header>

      <div className="ed-body">
        <section className="ed-canvas et-canvas tr-canvas" aria-label="도면 캔버스">
          <PlanCanvas
            floor={floor}
            version={version}
            editor={editor}
            dxf={dxf}
            imageUrl={imageUrl}
            tool={readOnly ? "select" : tool}
            draft={boundary} setDraft={editBoundary} closeDraft={finishBoundary}
            selection={selection}
            readOnly={readOnly}
            measuredRefs={measuredRefs}
            spans={spans}
            onSelect={(next) => {
              setSelection(next);
              if (next) setTab("props");
            }}
            onFloor={changeFloor}
            onCalibrate={(p1, p2) => setPendingCal([p1, p2])}
            onSpan={(a, b) => setPendingSpan([a, b])}
          />

          {!readOnly && (
            <CanvasOverlay position="tl" className="tr-tools">
              <div role="toolbar" aria-label="그리기 도구" aria-orientation="vertical">
                {TOOLS.map(([id, label, Icon]) => (
                  <IconButton key={id} size="sm" icon={<Icon className="et-ico" />} label={label} aria-pressed={tool === id} className={tool === id ? "tr-tool--on" : undefined} onClick={() => selectTool(id)} />
                ))}
              </div>
            </CanvasOverlay>
          )}

          {underlay && imageUrl && (
            <CanvasOverlay position="tr" padded className="tr-opacity">
              <label className="et-label" htmlFor="underlay-opacity">
                도면 불투명도
              </label>
              <input
                id="underlay-opacity"
                type="range"
                min="0.1"
                max="1"
                step="0.05"
                disabled={readOnly}
                value={underlay.opacity ?? 0.6}
                onChange={(event) => changeEditor({ underlay: { ...underlay, opacity: Number(event.target.value) } })}
              />
              <span className="et-caption et-muted et-num">
                배율 가로 {scales.x ? `${(scales.x * 1000).toFixed(2)}mm/px` : "미지정"} · 세로 {scales.y ? `${(scales.y * 1000).toFixed(2)}mm/px` : "미지정"}
              </span>
            </CanvasOverlay>
          )}

          {hintOpen && hint && (
            <CanvasOverlay position="bl">
              <ControlHint items={hint} onClose={() => setHintOpen(false)} />
            </CanvasOverlay>
          )}

          {floor.spaces.length === 0 && tool === "select" && !readOnly && !underlay && (
            <div className="tr-start et-card">
              <div className="et-card__body">
                {venue.venue_type === "outdoor" ? <div className="site-start">
                  <img src="/design/hillside-garden.jpg" alt="" width={480} height={188} />
                  <h2>야외 부지 만들기</h2><p>경계점과 높이를 담은 측량 파일로 부지의 외곽선과 지형을 함께 만드세요.</p>
                  <button type="button" className="et-btn et-btn--primary" onClick={()=>setSiteImportOpen(true)}>측량 CSV로 부지 만들기</button>
                </div> : <><TapeStart onCreate={createFromTape} onShapeOnly={quickRect} />
                  <LinkButton onClick={()=>setSiteImportOpen(true)}>측량 CSV로 부지 만들기</LinkButton></>}
                <LinkButton onClick={() => { if (venue.venue_type === "outdoor") setBoundaryKind("outdoor"); selectTool("space"); }}>
                  {venue.venue_type === "outdoor" ? "변 길이·방향으로 다각형 그리기" : "벽 길이·방향으로 다각형 그리기"}</LinkButton>
                {venue.venue_type === "outdoor" && <details className="site-tape"><summary>실내 부속 건물 실측 입력</summary><TapeStart onCreate={createFromTape} onShapeOnly={quickRect}/></details>}
                <p className="et-caption et-muted" style={{ margin: "12px 0 0" }}>
                  도면 파일이 있나요? DXF, CAD에서 내보낸 PDF, 고해상도 이미지 순으로 정확합니다. <LinkButton onClick={() => setGuideOpen(true)}>업로드 주의사항 보기</LinkButton>
                </p>
              </div>
            </div>
          )}

          {pendingCal && (
            <CanvasOverlay position="bc" padded className="tr-pending">
              <NumberField
                label={`이 구간의 실제 길이${floor.spaces.length ? " · 이미 그린 공간은 옮겨지지 않습니다" : ""}`}
                unit="m"
                size="md"
                value={null}
                onCommit={(real_m) => {
                  if (real_m) {
                    changeEditor({ calibrations: [...(editor.calibrations ?? []), { p1: pendingCal[0], p2: pendingCal[1], real_m }] });
                    toast.success("기준선을 추가했습니다");
                  }
                  setPendingCal(null);
                }}
              />
              <Button size="sm" onClick={() => setPendingCal(null)}>
                취소
              </Button>
            </CanvasOverlay>
          )}

          {pendingSpan && (
            <CanvasOverlay position="bc" padded className="tr-pending">
              <span className="et-caption et-muted et-num">도면상 {dist(pendingSpan[0], pendingSpan[1]).toFixed(2)}m</span>
              <NumberField
                label="통로 폭 실측"
                unit="m"
                size="md"
                value={null}
                onCommit={(value) => {
                  if (value) setMeasure(`span/${pendingSpan[0].join(",")},${pendingSpan[1].join(",")}`, value);
                  setPendingSpan(null);
                }}
              />
              <Button size="sm" onClick={() => setPendingSpan(null)}>
                취소
              </Button>
            </CanvasOverlay>
          )}
        </section>

        <SidePanel
          side="right"
          title={tab === "props" ? "속성과 실측 치수" : "검수·승인"}
          collapsed={panelCollapsed}
          onToggle={() => setPanelCollapsed(!panelCollapsed)}
          shortcut="]"
          collapsedIcons={[
            { icon: <Ruler className="et-ico" />, label: "속성과 실측 치수", onClick: () => (setPanelCollapsed(false), setTab("props")) },
            { icon: <ShieldCheck className="et-ico" />, label: "검수·승인", alert: hasErrors, onClick: () => (setPanelCollapsed(false), setTab("review")) },
          ]}
          footer={
            tab === "review" && !readOnly ? (
              <div className="et-stack" style={{ gap: 6 }}>
                {approveReason && <p id="approval-requirements" role="status" className="et-caption et-muted" style={{ margin: 0 }}>{approveReason}</p>}
                {nextModel && quality?.tier && report?.compiled_ok && saveState === "saved" ?
                  <Button variant="primary" className="et-btn--block" loading={busy} icon={<Box className="et-ico" />}
                    onClick={() => nextModel.id === floor.id ? void compile() : void switchFloor(nextModel.id)}>
                    {nextModel.id === floor.id ? "3D 모델 만들고 확인" : nextModel.name + " 검수 열기"}
                  </Button> :
                  <Button variant="primary" className="et-btn--block" icon={<BadgeCheck className="et-ico" />} aria-describedby={approveReason ? "approval-requirements" : undefined} disabled={!canApprove || busy} onClick={() => void approve()}>
                    {quality?.tier === "basic" ? "배치용으로 승인" : "공간 승인"}
                  </Button>}
              </div>
            ) : version.status==="approved" && returnDesign?.version===versionId ? (
              <Button variant="primary" className="et-btn--block" loading={studioBusy} onClick={() => void returnToEvent()}>
                행사 만들기 계속
              </Button>
            ) : undefined
          }
        >
          <details className="tr-floor-options" open={tab === "props"}>
          <summary hidden={tab === "props"}>층 설정 · {floor.name}{version.floors.length > 1 ? ` (전체 ${version.floors.length}층)` : ""}</summary>
          <PlanFloors floors={version.floors} selected={floor.id} readOnly={readOnly}
            disabled={busy || saveState === "saving"} onSelect={id => void switchFloor(id)}
            onEdit={(name, elevation) => {
              if (!name || version.floors.some(f => f.id !== floor.id && f.name.toLowerCase() === name.toLowerCase())) {
                toast.error("다른 층과 구별되는 층 이름을 입력하세요.");
                return;
              }
              changeFloor({ ...floor, name, elevation_m: elevation });
            }}
            onAdd={(name, elevation) => void switchFloor(null, name, elevation)} />
          <PlanConnections version={version} floorId={floor.id} disabled={busy || saveState === "saving"} readOnly={readOnly}
            onSave={async links => {
              setBusy(true);
              try {
                if (saveState !== "saved" && !(await flush())) return false;
                absorb(await api.saveConnections(versionId, revision.current, links, floor.id));
                toast.success("층간 통로를 저장했습니다.");
                return true;
              } catch (caught) {
                toast.error(message(caught, "통로를 저장하지 못했습니다."));
                return false;
              } finally {
                setBusy(false);
              }
            }} />
          </details>
          <div className="tr-panel-tabs">
            <Tabs
              label="패널"
              value={tab}
              onChange={(id) => setTab(id as "props" | "review")}
              items={[
                { id: "props", label: "속성" },
                { id: "review", label: hasErrors ? "검수 · 오류 있음" : "검수" },
              ]}
            />
          </div>

          {tab === "props" && (
            <div className="tr-panel-body">
              {planMeta && <PlanNotice meta={planMeta} onGuide={() => setGuideOpen(true)} onImport={() => void importDraft()} busy={busy} readOnly={readOnly} />}
              {tool === "space" && !readOnly ? <><BoundarySketch points={boundary} onPoints={editBoundary}
                kind={boundaryKind} onKind={setBoundaryKind} onFinish={finishBoundary} problem={boundaryError} />
                {boundaryKind === "outdoor" && boundary.length === 0 && <Button variant="secondary" onClick={()=>setSiteImportOpen(true)}>측량 CSV로 부지 만들기</Button>}
                </> : <Inspector
                floor={floor}
                selection={selection}
                measurements={measurements}
                readOnly={readOnly}
                onFloor={(next, ref) => changeFloor(next, true, ref)}
                surveyReference={editor.survey_reference}
                surveyCsvUrl={(zone, crs, height, perimeter) => api.surveyCsvUrl(versionId, floor.id, zone, crs, height, perimeter)}
                previewSurvey={(boundary, points, frame) => api.previewSurvey(versionId, floor.id, boundary, points, frame)}
                onSelect={setSelection}
                onMeasure={setMeasure}
                onRemoved={(what) => toast.success(`${what}을(를) 삭제했습니다`, { action: { label: "실행 취소", onClick: () => history(undoStack, redoStack) } })}
              />}
              {dxf && dxf.polygons.length > 0 && !readOnly && (
                <section className="et-stack" style={{ marginTop: 16 }}>
                  <div className="et-label">도면 외곽선 (공간 후보)</div>
                  {dxf.unit_assumed && (
                    <Banner tone="warning" compact>
                      파일에 단위 정보가 없어 추정했습니다. 실측 대조로 확인하세요.
                    </Banner>
                  )}
                  <ul className="tr-plain">
                    {(dxf.polygons as Point[][]).map((polygon, index) => (
                      <li key={index}>
                        외곽선 {index + 1}
                        <LinkButton onClick={() => addDxfPolygon(polygon)}>공간으로 추가</LinkButton>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          )}

          {tab === "review" && quality && (
            <div className="tr-panel-body et-stack">
              <section className="et-stack" style={{ gap: 8 }}>
                <div className="et-row">
                  <span className="et-label">{version.floors.length > 1 ? "현재 층 검수" : "공간 검수"}</span>
                  <Badge tone={quality.tier ? "info" : "neutral"}>{quality.tier === "standard" ? "군중 분석 가능" : quality.tier === "basic" ? "배치만 가능" : "치수·출입구 확인 필요"}</Badge>
                </div>
                {!readOnly && floor.spaces.length > 1 && !measurements.length && (
                  <Button variant="secondary" onClick={() => {
                    const space = floor.spaces[0];
                    const points = space.boundary as Point[];
                    const lengths = points.map((point, i) => dist(point, points[(i + 1) % points.length]));
                    const index = lengths.reduce((longest, length, i) => length > lengths[longest] ? i : longest, 0);
                    setTool("select");
                    setSelection({ kind: "edge", id: space.id, index });
                    setTab("props");
                  }}>첫 공간의 긴 벽 실측값 입력</Button>
                )}
                {!readOnly && floor.spaces.length===1 && !measurements.length && (
                  <DrawingReview key={floor.id} space={floor.spaces[0]} openings={floor.openings??[]} busy={busy||saveState==="saving"}
                    apply={async result=>{
                      setBusy(true);
                      try{
                        if(!floor.openings?.length)changeFloor({...floor,openings:result.openings});
                        if(!await flush())throw Error("도면 저장 후 다시 시도하세요.");
                        const next=await api.saveMeasurements(versionId,result.measurements,floorId);
                        absorb(next);setMeasurements(next.measurements);
                        toast.success("도면 치수와 출입구를 저장했습니다.");
                      }finally{setBusy(false);}
                    }}/>
                )}
                {measurements.some(m=>m.method==="drawing") && <p className="et-caption">도면에서 확인한 치수 {measurements.filter(m=>m.method==="drawing").length}개</p>}
                <details className="drawing-review">
                <summary>{quality.checks.length === passedChecks ? `완료한 검수 ${passedChecks}개` : `군중 분석까지 ${quality.checks.length - passedChecks}개 남음`}</summary>
                <ul className="ed-checks">
                  {[...quality.checks].sort((a,b)=>Number(a.ok)-Number(b.ok)).map((check) => (
                    <li key={check.id}>
                      {check.ok ? <Check className="et-ico et-ico--sm ed-ok" aria-hidden="true" /> : <Circle className="et-ico et-ico--sm et-muted" aria-hidden="true" />}
                      <span>
                        {measurements.some(m=>m.method==="drawing")?check.label.replace("실측","치수 확인").replace("실내 공간의 천장 높이 치수 확인","실내 천장 높이 확인"):check.label}
                        <span className="et-sr">{check.ok ? " (충족)" : " (미충족)"}</span>
                      </span>
                    </li>
                  ))}
                </ul>
                {!readOnly && quality.tier !== "standard" && <Button size="sm" onClick={()=>setTab("props")}>도면에서 치수·출입구 편집</Button>}
                </details>
              </section>

              <section className="et-stack" style={{ gap: 8 }}>
                <div className="et-label">시설·통로 확인</div>
                <Checkbox
                  label="기둥과 고정 시설을 빠짐없이 표시했습니다"
                  disabled={readOnly}
                  checked={confirmations.fixtures_reviewed ?? false}
                  onChange={(event) => changeEditor({ confirmations: { ...confirmations, fixtures_reviewed: event.target.checked } })}
                />
                <Checkbox
                  label="실측할 통로가 없는 단일 공간입니다"
                  disabled={readOnly}
                  checked={confirmations.no_corridors ?? false}
                  onChange={(event) => changeEditor({ confirmations: { ...confirmations, no_corridors: event.target.checked } })}
                />
              </section>

              {quality.residuals.length > 0 && (
                <section className="et-stack" style={{ gap: 8 }}>
                  <div className="et-row">
                    <span className="et-label">
                      <Term definition="모델에서 계산한 치수와 등록한 도면 또는 실측 기준값의 차이입니다. 허용 오차는 5cm와 1% 중 큰 값입니다.">치수 대조</Term>
                    </span>
                    <span className="et-caption et-muted et-num">최대 잔차 {quality.max_residual_m == null ? "–" : `${fmtNum(quality.max_residual_m * 100, 1)}cm`}</span>
                  </div>
                  {quality.residuals.some((r) => !r.ok) && (
                    <Banner tone="danger" compact title={`허용 오차를 넘은 치수 ${quality.residuals.filter((r) => !r.ok).length}개`}>
                      다시 재거나 도면 축척을 확인하세요.
                    </Banner>
                  )}
                  <div className="et-table-wrap">
                    <table className="et-table et-table--dense">
                      <thead>
                        <tr>
                          <th>대상</th>
                          <th className="n">도면</th>
                          <th className="n">기준값</th>
                          <th className="n">잔차</th>
                        </tr>
                      </thead>
                      <tbody>
                        {quality.residuals.map((r) => {
                          const residual = r.modelled_m == null ? null : (r.measured_m - r.modelled_m) * 100;
                          return (
                            <tr key={r.target_ref} className={r.ok ? undefined : "is-selected"}>
                              <td title={r.target_ref}>{r.target_ref.startsWith("opening/")?"문 폭":r.target_ref.endsWith("/ceiling")?"천장":r.target_ref.includes("/edge/")?"벽 "+(Number(r.target_ref.split("/").at(-1))+1):"통로"}</td>
                              <td className="n">{r.modelled_m?.toFixed(2) ?? "–"}m</td>
                              <td className="n">{r.measured_m.toFixed(2)}m</td>
                              <td className="n">
                                {residual == null ? "–" : <span className={r.ok ? "et-num" : "et-delta et-delta--bad"}>{`${residual >= 0 ? "+" : "−"}${fmtNum(Math.abs(residual), 1)}cm`}</span>}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              {issues.length > 0 && (
                <section>
                  <div className="et-label" style={{ marginBottom: 4 }}>
                    확인할 문제 {issues.length}건
                  </div>
                  {issues.map((issue, index) => (
                    <div key={index} className={cx("et-issue", issue.severity === "error" ? "et-issue--danger" : "et-issue--warning")}>
                      {issue.severity === "error" ? <CircleAlert className="et-ico" aria-hidden="true" /> : <TriangleAlert className="et-ico" aria-hidden="true" />}
                      <span>
                        {issue.message}
                        <small>{issue.code}</small>
                      </span>
                      <span />
                    </div>
                  ))}
                </section>
              )}

              <section className="et-stack" style={{ gap: 8 }}>
                <div className="et-label">참고 자료 · 영상 {venue.assets.filter((a) => a.kind.startsWith("video_")).length}개 · 사진 {venue.assets.filter((a) => a.kind === "photo_ref").length}장</div>
                <div className="et-row">
                  <label className={cx("et-btn et-btn--secondary et-btn--sm tr-file", busy && "is-busy")}>
                    <Video className="et-ico et-ico--sm" aria-hidden="true" /> 영상 첨부
                    <input type="file" accept="video/mp4,video/quicktime" onChange={(e) => void upload(e, "video_overview")} disabled={busy} />
                  </label>
                  <label className={cx("et-btn et-btn--secondary et-btn--sm tr-file", busy && "is-busy")}>
                    <ImagePlus className="et-ico et-ico--sm" aria-hidden="true" /> 공간 사진 첨부
                    <input type="file" accept="image/png,image/jpeg" multiple onChange={(e) => void upload(e, "photo_ref")} disabled={busy} />
                  </label>
                </div>
                {(() => {
                  const photos = venue.assets.filter((a) => a.kind === "photo_ref");
                  if (photos.length === 0) return null;
                  return (
                    <div className="tr-photo-grid">
                      {photos.map((photo) => (
                        <a key={photo.id} href={api.assetUrl(photo.id)} target="_blank" rel="noreferrer" className="tr-photo-thumb" title={String(photo.meta?.filename ?? "공간 사진")}>
                          <img src={api.assetUrl(photo.id)} alt={String(photo.meta?.filename ?? "공간 참고 사진")} />
                        </a>
                      ))}
                    </div>
                  );
                })()}
              </section>

              <section className="et-stack" style={{ gap: 8 }}>
                <div className="et-label">3D 모델 및 공간 꾸미기</div>
                {bundle && (
                  <Banner tone="info" compact title="고화질 3D 공간 렌더 연결됨">
                    베이크 조명·재질이 적용된 3D 공간({bundle.slug})이 준비되어 있습니다.
                  </Banner>
                )}
                <div className="et-row">
                  <Button icon={<Box className="et-ico" />} loading={busy} onClick={() => void compile()}>
                    3D 모델 생성·확인
                  </Button>
                  {Boolean(floor?.spaces.length) && (
                    <Button variant="primary" icon={<Sparkles className="et-ico" />} loading={studioBusy} onClick={() => void open3DStudio()}>
                      3D 공간 꾸미기 · 배치
                    </Button>
                  )}
                </div>
              </section>
            </div>
          )}
        </SidePanel>
      </div>

      {siteImportOpen && !readOnly && <SiteSurveyImport key={floor.id} versionId={versionId} floorId={floor.id} elevation={floor.elevation_m}
        reference={editor.survey_reference} emptyPlan={!floor.spaces.length && !underlay} close={()=>setSiteImportOpen(false)}
        apply={({site, reference}, name, source)=>{
          const id = newId("sp"), terrainId = newId("terrain");
          changeFloor({...floor, spaces: [...floor.spaces, {id, name, kind:"outdoor", boundary:site.boundary,
            ceiling_m:3, clear_height_m:2.8, source}],
            floor_zones:[...(floor.floor_zones ?? []), {id:terrainId, kind:name+" 지형", boundary:site.boundary,
              survey:site.survey, level_m:0, source, walkable:true}]}, true, reference);
          setSiteImportOpen(false); editBoundary([]); setTool("select"); setSelection({kind:"space",id}); setTab("props");
        }} />}
      {preview && <GlbPreview url={preview.url} doors={preview.doors} versionId={versionId} floorId={floorId} onClose={() => setPreview(null)} />}
      {guideOpen && <UploadGuide onClose={() => setGuideOpen(false)} />}
    </div>
  );
}
