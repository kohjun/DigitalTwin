import { SITE_NAME } from "@/lib/brand";
import { ArrowLeft, Cuboid } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import ArrivalTrial from "@/components/venue/ArrivalTrial";
import "../../../groundplan.css";
import "./arrival-trial.css";

export const metadata = { title: `옥상 정원 계단 대기 비교 · ${SITE_NAME}` };

export default async function FlowTrialPage({ searchParams }: { searchParams: Promise<{ arrival?: string }> }) {
  return <div className="gp-home arrival-page">
    <header className="gp-header">
      <Link className="gp-brand" href="/"><Cuboid aria-hidden="true" />{SITE_NAME}</Link>
      <Link className="gp-studio" href="/examples"><ArrowLeft size={15} aria-hidden="true" />공간 예제</Link>
    </header>
    <main>
      <div className="arrival-intro">
        <div><Link href="/examples/roof-house?walk=building">옥상 정원이 있는 주택</Link>
          <h1>옥상으로 가는 계단,<br />언제 붐빌까요?</h1>
          <p>12명이 같은 길을 걷습니다. 출발 간격을 바꿔 계단 앞 대기와 마지막 도착 시간을 비교하세요.</p>
        </div>
        <Link className="arrival-image" href="/examples/roof-house?walk=building" aria-label="예제 공간의 계단을 3D로 걸어보기">
          <Image src="/design/roof-house.jpg" alt="지상 주택과 옥상 정원, 두 층을 잇는 외부 계단의 배치 모형"
            width={1000} height={620} sizes="(max-width: 700px) 100vw, 40vw" />
          <span>3D로 걸어보기 ↗</span>
        </Link>
      </div>
      <ArrivalTrial initial={(await searchParams).arrival === "spread" ? "spread" : "together"} />
    </main>
  </div>;
}
