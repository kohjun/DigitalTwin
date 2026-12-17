import { SITE_NAME } from "@/lib/brand";
import Link from "next/link";
import { ArrowRight, Cuboid } from "lucide-react";
import { ExampleGallery } from "@/components/venue/ExampleGallery";
import "../groundplan.css";

export const metadata = { title: `공간 예제 라이브러리 · ${SITE_NAME}` };

export default function GalleryPage() {
  return <main className="gp-home">
    <header className="gp-header">
      <Link className="gp-brand" href="/"><Cuboid aria-hidden="true" />{SITE_NAME}</Link>
      <Link className="gp-studio" href="/spaces">스튜디오 열기 <ArrowRight size={16} /></Link>
    </header>
    <section className="gp-library"><h1>공간 예제 라이브러리</h1>
      <p>공간을 걸어보고 작업할 예제를 내 워크스페이스로 복제하세요.</p>
      <ExampleGallery />
    </section>
  </main>;
}
