"use client";

import { SITE_NAME } from "@/lib/brand";
import { ArrowLeft, Cuboid } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, type VersionOut } from "@/lib/api";
import CopyExample from "./CopyExample";
import { HotelRenders } from "./RenderViewer";
import { buildingSource, type WalkSource } from "@/components/walkthrough/types";
import type { SightView } from "./SightlineReport";
import "./example-tour.css";

const Walkthrough = dynamic(() => import("@/components/walkthrough/WalkthroughView"), { ssr: false });

export default function ExampleTour({ slug, floorId, building, trialCm }: {
  slug: string; floorId?: string; building: boolean; trialCm?: number;
}) {
  const [source, setSource] = useState<WalkSource | null>(null);
  const [error, setError] = useState("");
  const [hasTrial, setHasTrial] = useState(false);
  const [floors, setFloors] = useState<VersionOut["floors"]>([]);
  const [canWalkBuilding, setCanWalkBuilding] = useState(false);
  const [seats, setSeats] = useState<SightView[]>([]);
  const [seatId, setSeatId] = useState("");
  const sight = seats.find(s => s.result.id === seatId);
  const [currentFloor, setCurrentFloor] = useState(floorId);
  const path = "/examples/" + encodeURIComponent(slug);
  const router = useRouter();
  const floorPath = (id: string) => path + "?floor=" + encodeURIComponent(id);
  const buildingPath = path + "?walk=building" + (currentFloor ? "&floor=" + encodeURIComponent(currentFloor) : "");
  const query = new URLSearchParams();
  if (currentFloor) query.set("floor", currentFloor);
  if (building) query.set("walk", "building");
  if (trialCm != null) query.set("cm", String(trialCm));
  const next = path + (query.size ? "?" + query.toString() : "");

  useEffect(() => {
    let active = true;
    setSource(null);
    setSeats([]); setSeatId("");
    setError("");
    api.example(slug, floorId, trialCm).then(async (example) => {
      if (!active) return;
      setCurrentFloor(floorId ?? example.floors[0]?.id);
      setFloors(example.floors);
      setHasTrial(example.has_trial);
      setSeats((example.sightlines ?? []).filter(r => r.observer && r.target).map(result => ({
        result, label: example.layout.sightlines?.find(s => s.id === result.id)?.label ?? result.id
      })));
      setCanWalkBuilding(example.has_building_tour);
      if (building && example.has_building_tour) {
        const tour = await api.exampleBuilding(slug);
        if (active) setSource(buildingSource(tour, `/api/v1${path}/building.glb`, example.name, floorId));
        return;
      }
      const query = floorId ? "?floor_id=" + encodeURIComponent(floorId) : "";
      setSource({ title: example.name, glb: { static: `/api/v1${path}/model.glb${query}` }, walk: example.walkthrough, layout: example.layout });
    }).catch((e: Error) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [slug, floorId, path, building, trialCm]);

  return (
    <main className="example-studio">
      <header className="example-studio-header">
        <Link className="example-brand" href="/" aria-label={`${SITE_NAME} 홈`}><Cuboid aria-hidden="true" /><span>{SITE_NAME}</span></Link>
        <Link className="example-back" href="/examples" aria-label="공간 예제 목록"><ArrowLeft size={17} aria-hidden="true" /><span>예제 목록</span></Link>
        <h1>{source?.title ?? "공간 예제"}</h1>
        {hasTrial && <Link className="example-trial-link" href={path + "/plan" + (trialCm != null ? "?cm=" + trialCm : "")}>평면 조정</Link>}
        {slug === "hotel-banquet" && <HotelRenders cm={trialCm ?? 0} />}
        <CopyExample slug={slug} next={next} floorId={currentFloor} trialCm={trialCm} disabled={!source} />
      </header>
      {floors.length > 1 && <nav className="example-floor-nav" aria-label="둘러볼 층">
        <label className="example-floor-picker">둘러볼 층
          <select value={building && canWalkBuilding ? buildingPath : floorPath(floorId ?? floors[0].id)} onChange={event => router.push(event.target.value)}>
            {floors.map(f => <option key={f.id} value={floorPath(f.id)}>{f.name} · {f.elevation_m} m</option>)}
            {canWalkBuilding && <option value={buildingPath}>층간 보행</option>}
          </select>
        </label>
        {floors.map(f => <Link className="example-floor-tab" key={f.id} href={floorPath(f.id)}
          aria-current={!source?.building && f.id === (floorId ?? floors[0].id) ? "page" : undefined}>{f.name}<small>{f.elevation_m} m</small></Link>)}
        {canWalkBuilding && <Link className="example-floor-tab" href={buildingPath}
          aria-current={source?.building ? "page" : undefined}>층간 보행</Link>}
        {slug === "roof-house" && <Link href={path + "/flow"}>계단 대기 비교</Link>}
      </nav>}
      {error && <p role="alert">{error}</p>}
      {seats.length > 0 && <label className="example-seat-choice">관람 시야 <select value={seatId} onChange={e => setSeatId(e.target.value)}>
        <option value="">전체 공간 둘러보기</option>{seats.map(s => <option value={s.result.id} key={s.result.id}>{s.label}</option>)}
      </select></label>}
      <div className="example-stage">
        {source ? <Walkthrough key={sight ? "seat" : "walk"} visitor source={source} initialMode={source.building || sight ? "fp" : "dollhouse"}
          sight={sight} onClose={sight ? () => setSeatId("") : undefined} closeLabel="전체 공간 보기" onFloorChange={setCurrentFloor} /> : !error && <p role="status">공간을 여는 중…</p>}
      </div>
    </main>
  );
}
