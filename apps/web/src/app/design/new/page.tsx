import { SITE_NAME } from "@/lib/brand";
import { ArrowUpRight, Cuboid, FileText, Ruler, Camera, MapPin } from "lucide-react";
import PhotoRoom from "@/components/venue/PhotoRoom";
import Link from "next/link";
import PublicProjectStart from "@/components/venue/PublicProjectStart";
import PublicDrawingStart from "@/components/venue/PublicDrawingStart";
import { drawingStartPath, placeStartPath } from "@/lib/projectStartPaths";
import PlaceStart from "@/components/venue/PlaceStart";
import "../../groundplan.css";
import "./start.css";

export const metadata = { title: `내 공간 설계 시작 · ${SITE_NAME}` };

export default async function StartPage({ searchParams }: { searchParams: Promise<{ resume?: string; method?: string; guide?: string }> }) {
  const query = await searchParams;
  const drawing = query.method === "drawing";
  const photo = query.method === "photo";
  const place = query.method === "place";
  return <div className="gp-home gp-start">
    <header className="gp-header">
      <Link className="gp-brand" href="/" aria-label={`${SITE_NAME} 홈`}><Cuboid aria-hidden="true" />{SITE_NAME}</Link>
      <Link className="gp-studio" href="/spaces">내 프로젝트 <ArrowUpRight size={16} aria-hidden="true" /></Link>
    </header>
    <main className="gp-start-main">
      <div className="start-heading">
        <h1>공간 만들기</h1>
      </div>
      <nav className="gp-start-method" aria-label="공간 설계 시작 방법">
        <Link href={placeStartPath} aria-current={place ? "page" : undefined}><MapPin size={20} aria-hidden="true"/>장소 검색</Link>
        <Link href="/design/new" aria-current={drawing || photo || place ? undefined : "page"}><Ruler size={20} aria-hidden="true"/>치수</Link>
        <Link href={drawingStartPath} aria-current={drawing ? "page" : undefined}><FileText size={20} aria-hidden="true"/>도면</Link>
        <Link href="/design/new?method=photo" aria-current={photo ? "page" : undefined}><Camera size={20} aria-hidden="true"/>사진·영상</Link>
      </nav>
      {place && <PlaceStart/>}
      {!photo && !place && <div hidden={drawing}><PublicProjectStart resume={query.resume === "1"} /></div>}
      {drawing && <PublicDrawingStart/>}
      {photo && <PhotoRoom startGuided={query.guide === "1"}/>}
    </main>
  </div>;
}
