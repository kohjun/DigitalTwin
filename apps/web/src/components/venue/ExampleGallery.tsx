"use client";

import { ArrowUpRight, SlidersHorizontal } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, type ExampleSummary } from "@/lib/api";
import { HouseConcept } from "./RenderViewer";

const categories: Record<string, string> = { mixed: "호텔·연회장", residential: "주거·부동산", sport: "실내 체육", outdoor: "야외 시설" };

export function ExampleGallery() {
  const [examples, setExamples] = useState<ExampleSummary[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    api.examples().then((list) => { if (active) setExamples(list); })
      .catch((e: Error) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, []);
  if (error) return <p role="alert">{error}</p>;
  if (!examples.length) return <p role="status">예제 공간을 불러오는 중…</p>;
  return <><div className="gp-library-grid">{examples.map((example) =>
    <article key={example.slug}><Link href={`/examples/${example.slug}${example.has_building_tour ? "?walk=building" : ""}`}>
      <Image src={`/design/${example.slug}.jpg`} alt={`${example.name}의 실측 배치 모형`} width={1000} height={620}
        sizes="(max-width: 720px) 100vw, (max-width: 1200px) 50vw, 540px" />
      <div className="gp-card-details">
        <small>{categories[example.venue_type] ?? example.venue_type} · {example.area_m2} m²</small>
        <h2>{example.name}<ArrowUpRight aria-hidden="true" size={23} /></h2>
        <p>{example.description}</p>
      </div>
    </Link>
      {example.has_trial && <footer className="gp-library-trial"><Link href={`/examples/${example.slug}/plan`}
        aria-label={`배치 체험 · ${example.name}`}><SlidersHorizontal size={15} aria-hidden="true"/> 배치 체험</Link></footer>}
      {example.slug === "roof-house" && <footer className="gp-library-trial"><Link href="/examples/roof-house/flow">
        계단 대기 비교 <ArrowUpRight size={16} aria-hidden="true" /></Link></footer>}
    </article>)}</div>
    <HouseConcept />
  </>;
}
