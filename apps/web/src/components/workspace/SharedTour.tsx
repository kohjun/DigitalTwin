"use client";

import { SITE_NAME } from "@/lib/brand";
import dynamic from "next/dynamic";
import { ClipboardList, Cuboid, Footprints, MessageSquareText } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { api, shareFloorQuery, type LayoutPin, type ProposalOption, type ReviewReceipt, type SharedFloor, type SharedView } from "@/lib/api";
import { InstallationSheet, saveInventory } from "@/components/venue/InstallationSheet";
import { buildCatalogIndex } from "@/lib/propCatalog";
import { buildingSource, type WalkSource } from "@/components/walkthrough/types";
import { CustomerReview, Receipt } from "./DesignReview";
import Report from "../rehearsal/Report";
import { ProposalComparison, ProposalSwitcher, optionLabel, type CustomerTab as ProposalTab } from "./ProposalComparison";
import type { SightView } from "@/components/venue/SightlineReport";

const Walkthrough = dynamic(() => import("@/components/walkthrough/WalkthroughView"), { ssr: false });

const Panorama = dynamic(() => import("@/components/event/Panorama"), { ssr: false });
type CustomerTab = ProposalTab | "panorama" | "rehearsal" | "render";
type Preview = { layoutId: string; revision: number; allowReview: boolean; includeCad: boolean; includePanorama?: boolean; pins: LayoutPin[]; alternative?: LayoutPin };
type TourAccess = { token: string; preview?: never } | { token?: never; preview: Preview };
type Design = { view: SharedView; source: WalkSource };

function prepare(view: SharedView, token: string | undefined, preview: Preview | undefined, option: ProposalOption): Design {
  const prefix = token ? `/api/v1/shared/${encodeURIComponent(token)}/assets/` : "";
  const room = preview && (view.building || preview.alternative)
    ? `/api/v1/layouts/${preview.layoutId}/revisions/${preview.revision}/customer-preview/room.glb${shareFloorQuery(preview.pins, false, false, preview.alternative, preview.alternative ? option : undefined)}`
    : preview ? api.revisionRoomUrl(preview.layoutId, preview.revision) : prefix + encodeURIComponent(view.room_glb ?? "room.glb");
  const catalogOf = (floor: SharedFloor) => buildCatalogIndex({ version: 1, entries: preview ? floor.catalog :
    floor.catalog.map(prop => ({ ...prop, glb: prefix + encodeURIComponent(prop.glb) })) });
  const title = view.building?.venue_name ?? `${view.name} · r${view.revision}`;
  if (preview) view = { ...view, allow_review: preview.allowReview };
  if (view.building && view.floor) {
    const selected = [view, ...view.building.additional_floors];
    const floors = selected.map(f => {
      if (!f.floor) throw new Error("공유한 층의 도면을 찾을 수 없습니다.");
      return { id: f.floor.id, name: f.floor.name, elevation_m: f.floor.elevation_m, layout: f.layout, walk: f.walkthrough, layout_revision: f.revision };
    });
    return { view, source: { ...buildingSource({ floors, flights: view.building.flights }, room, title, view.floor.id),
      floorCatalogs: new Map(selected.map(f => [f.floor!.id, catalogOf(f)])) } };
  }
  return { view, source: { title, glb: { static: room }, layout: view.layout, walk: view.walkthrough, pinnedCatalog: catalogOf(view) } };
}

function SharedBrand() {
  return <Link className="shared-brand" href="/" aria-label={`${SITE_NAME} 홈`}><Cuboid aria-hidden="true" /><span>{SITE_NAME}</span></Link>;
}

export default function SharedTour({ token, preview, initialOption }: TourAccess & { initialOption?: ProposalOption }) {
  const [designs, setDesigns] = useState<{ a: Design; b?: Design }>();
  const [error, setError] = useState("");
  const [option, setOption] = useState<ProposalOption>(initialOption ?? "a");
  const [tab, setTab] = useState<CustomerTab | "compare">(initialOption ? "tour" : "compare");
  const [receipt, setReceipt] = useState<ReviewReceipt | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [focusSwitcher, setFocusSwitcher] = useState(false);

  useEffect(() => {
    let active = true;
    async function load() {
      const getView = (key?: ProposalOption) => preview
        ? api.customerPreview(preview.layoutId, preview.revision, preview.pins, preview.includeCad, preview.alternative, key)
        : api.sharedView(token!, key);
      const first = await getView(initialOption);
      if (!active) return;
      if (!first.comparison) {
        setDesigns({ a: prepare(first, token, preview, "a") });
        setTab(first.rehearsal || first.draft_review ? "rehearsal" : "tour");
        setReceipt(first.receipt ?? null);
        return;
      }
      const second = await getView(initialOption === "b" ? "a" : "b");
      if (!active) return;
      const [a, b] = initialOption === "b" ? [second, first] : [first, second];
      setDesigns({ a: prepare(a, token, preview, "a"), b: prepare(b, token, preview, "b") });
      setReceipt(second.receipt ?? first.receipt ?? null);
    }
    load().catch((e: Error) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [token, preview, initialOption]);

  if (!designs) return <main className="et-stack" style={{ padding: "3rem" }}>
    <h1>공유 공간 둘러보기</h1><p role={error ? "alert" : "status"}>{error || "공간을 여는 중…"}</p><Link href="/">{SITE_NAME} 홈으로</Link>
  </main>;

  function navigate(next: ProposalOption, target: CustomerTab | "compare", fromSwitcher = false) {
    setOption(next);
    setTab(target);
    setFocusSwitcher(fromSwitcher);
    if (!fromSwitcher) window.scrollTo(0, 0);
    const url = new URL(window.location.href);
    if (target === "compare") url.searchParams.delete("option");
    else url.searchParams.set("option", next);
    window.history.replaceState(null, "", url);
  }
  if (tab === "compare" && designs.b) {
    const first = designs.a.view;
    const suffix = ` · ${first.comparison?.a.name ?? ""}`;
    const venue = first.comparison?.venue_name ?? first.building?.venue_name
      ?? (first.name.endsWith(suffix) ? first.name.slice(0, -suffix.length) : first.name);
    return <main className="shared-presentation">
      <header><SharedBrand />{venue && <span className="shared-heading">{venue}</span>}</header>
      <ProposalComparison views={{ a: first, b: designs.b.view }} open={navigate} />
      {receipt && <div className="proposal-overview-receipt"><Receipt receipt={receipt} revision={first.revision} comparison={first.comparison} /></div>}
    </main>;
  }

  const selected = designs[option] ?? designs.a;
  return <Presentation key={option} design={selected} snapshot={{ ...selected.view, receipt }} token={token} preview={preview}
    option={option} tab={tab === "compare" ? "tour" : tab} setTab={setTab} onReceipt={setReceipt} submitting={submitting} setSubmitting={setSubmitting}
    switchOption={next => navigate(next, tab, true)} overview={() => navigate(option, "compare")} focusSwitcher={focusSwitcher} />;
}

function Presentation({ design, snapshot, token, preview, option, tab, setTab, onReceipt, submitting, setSubmitting, switchOption, overview, focusSwitcher }: {
  design: Design; snapshot: SharedView; token?: string; preview?: Preview; option: ProposalOption; tab: CustomerTab; setTab: (value: CustomerTab) => void;
  onReceipt: (value: ReviewReceipt) => void; submitting: boolean; setSubmitting: (value: boolean) => void; switchOption: (value: ProposalOption) => void; overview: () => void;
  focusSwitcher: boolean;
}) {
  const source = design.source;
  const [reviewOpened, setReviewOpened] = useState(tab === "review");
  const image = token && snapshot.has_panorama ? api.sharedPanoramaUrl(token)
    : preview?.includePanorama ? api.layoutRenderImage(preview.layoutId, preview.revision, true) : null;
  const [currentFloor, setCurrentFloor] = useState(snapshot.floor?.id ?? "");
  const [startFloor, setStartFloor] = useState(snapshot.floor?.id ?? "");
  const [sight, setSight] = useState<SightView>();
  const tourSource = useMemo(() => {
    if (!source.building || !startFloor || source.initialFloor === startFloor) return source;
    return { ...buildingSource(source.building, source.glb.static, source.title ?? "", startFloor), floorCatalogs: source.floorCatalogs };
  }, [source, startFloor]);
  const floors = [snapshot, ...(snapshot.building?.additional_floors ?? [])];
  const sheet = floors.find(f => f.floor?.id === currentFloor) ?? snapshot;
  const title = snapshot.comparison ? `${optionLabel(option)} · ${snapshot.comparison[option].name}` : snapshot.building?.venue_name ?? snapshot.name;
  const layout = { name: snapshot.building && sheet.floor ? `${sheet.floor.name} · ${sheet.name}` : sheet.name,
    revision: sheet.revision, doc: sheet.layout, prop_specs: sheet.prop_specs };
  const countedAt = snapshot.supply_as_of ? new Date(snapshot.supply_as_of).toLocaleString("ko-KR", {
    timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  }) + " KST" : "";
  return <main className="shared-presentation">
    <header><SharedBrand />
      <div className="shared-heading">
        {tab === "sheet" || tab === "review" ? <span>{title}</span> : <h1>{title}</h1>}
        {snapshot.building && !snapshot.comparison ? <small>공유한 층 {floors.length}개</small> : <small aria-label={`배치 리비전 ${snapshot.revision}`}>r{snapshot.revision}</small>}
      </div>
      <nav aria-label="공유 설계안 보기" data-panorama={Boolean(image)} data-report={Boolean(snapshot.rehearsal || snapshot.draft_review)}>
        {(snapshot.rehearsal || snapshot.draft_review) && <button type="button" disabled={submitting} aria-pressed={tab==="rehearsal"} onClick={()=>setTab("rehearsal")}>리허설 비교</button>}
        {token && snapshot.has_render && <button type="button" disabled={submitting} aria-pressed={tab==="render"} onClick={()=>setTab("render")}>렌더 이미지</button>}
        <button type="button" disabled={submitting} aria-pressed={tab === "tour"} onClick={() => { setSight(undefined); if (tab !== "tour") setStartFloor(currentFloor); setTab("tour"); }}><Footprints aria-hidden="true" />공간 둘러보기</button>
        {image && <button type="button" disabled={submitting} aria-pressed={tab === "panorama"} onClick={() => setTab("panorama")}>360° 보기</button>}
        <button type="button" disabled={submitting} aria-pressed={tab === "sheet"} onClick={() => setTab("sheet")}><ClipboardList aria-hidden="true" />설치 자료</button>
        {snapshot.allow_review && <button type="button" disabled={submitting} aria-pressed={tab === "review"}
          onClick={() => { setReviewOpened(true); setTab("review"); }}><MessageSquareText aria-hidden="true" />배치 검토</button>}
      </nav></header>
    {snapshot.comparison && <ProposalSwitcher option={option} comparison={snapshot.comparison} change={switchOption} overview={overview} disabled={submitting} focusSelected={focusSwitcher} />}
    {tab==="rehearsal" && <div className="rh-shell">
      <Report shared={snapshot.rehearsal} draft={snapshot.draft_review}
        selected={snapshot.rehearsal?.selected_index??snapshot.draft_review?.selected_index}/>
    </div>}
    {tab==="render" && token && snapshot.has_render && <div className="rh-shell">
      <img className="rh-render" src={api.sharedRenderUrl(token)} alt={title+" 설치 배치 렌더 이미지"}/>
    </div>}
    {tab === "panorama" && image && <section className="shared-canvas" aria-label="360° 이미지"><Panorama src={image}/></section>}
    {tab === "sheet" && <section className="shared-sheet">
      {snapshot.building && <label className="shared-floor-choice">설치 자료를 볼 층 <select value={sheet.floor?.id}
        onChange={e => setCurrentFloor(e.target.value)}>{floors.map(f => <option key={f.floor?.id} value={f.floor?.id}>{f.floor?.name} · r{f.revision}</option>)}</select></label>}
      {snapshot.receipt && <Receipt receipt={snapshot.receipt} revision={snapshot.revision} floorCount={floors.length} comparison={snapshot.comparison} />}
      {sheet.floor && sheet.report
        ? <InstallationSheet floor={sheet.floor} layout={{ ...layout, report: sheet.report }} inventoryModels={sheet.inventory_models}
            drawingUrl={preview ? api.installationDxfUrl(preview.layoutId, preview.revision, sheet.floor.id, preview.pins, preview.alternative, preview.alternative ? option : undefined)
              : api.sharedDxfUrl(token!, sheet.floor.id, snapshot.comparison ? option : undefined)}
            supply={snapshot.supply} supplyScope={[preview ? "미리보기" : "발행 시점", countedAt,
              snapshot.supply_basis === "booking_window" ? "행사 시간대 가용 수량 기준" : "",
              floors.length > 1 ? "건물 합계" : "", floors.map(f => f.floor?.name + " r" + f.revision).join(" / ")].filter(Boolean).join(" · ")}
            onSightView={view => { setStartFloor(currentFloor); setSight(view); setTab("tour"); }} />
        : <><h1>{sheet.name} · r{sheet.revision}</h1><button onClick={() => saveInventory(layout, sheet.inventory_models, sheet.floor ?? undefined, sheet.walkthrough.object_bases_m)}>치수·좌표 CSV</button></>}
      <button className="et-btn et-btn--secondary" onClick={() => window.print()}>설치 자료 인쇄</button>
    </section>}
    {tab === "tour" && <div className="shared-canvas"><Walkthrough key={sight ? "seat" : "walk"} visitor source={tourSource} onFloorChange={setCurrentFloor}
      sight={sight} onClose={sight ? () => {setSight(undefined);setTab("sheet");} : undefined} closeLabel="설치 자료로"
      initialMode={sight || tourSource.building || tourSource.layout?.tour?.length ? "fp" : "dollhouse"} /></div>}
    {snapshot.allow_review && reviewOpened && (tab === "review" || !snapshot.receipt) && <section hidden={tab !== "review"}><CustomerReview token={token} design={snapshot}
      option={snapshot.comparison ? option : undefined} onReceipt={onReceipt} onSubmitting={setSubmitting} /></section>}
  </main>;
}
