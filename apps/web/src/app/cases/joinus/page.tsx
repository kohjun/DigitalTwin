import { SITE_NAME } from "@/lib/brand";
import { ArrowRight, Cuboid } from "lucide-react";
import Link from "next/link";
import "../../groundplan.css";

export const metadata = { title: `조인어스 파티룸 · ${SITE_NAME} 적용 사례` };

export default function JoinusCase() {
  return <main className="gp-home gp-case-page">
    <header className="gp-header">
      <Link className="gp-brand" href="/"><Cuboid aria-hidden="true" />{SITE_NAME}</Link>
      <Link className="gp-studio" href="/spaces">스튜디오 열기 <ArrowRight size={16} /></Link>
    </header>
    <article>
      <Link href="/#cases">적용 사례로 돌아가기</Link>
      <h1>조인어스 파티룸</h1>
      <p className="gp-case-intro">접수대부터 바와 테이블까지, 파티룸의 가구 배치가 손님의 이동과 대기에 어떤 차이를 만드는지 살펴보는 첫 적용 사례입니다.</p>
      {process.env.NODE_ENV === "development" && <section>
        <h2>조인어스 설계실</h2>
        <p>기존 Blender 모델의 가구를 옮기고 같은 배치를 3D와 실사 렌더로 확인하세요. 작업은 이 브라우저에 저장됩니다.</p>
        <Link className="gp-button" href="/cases/joinus/studio">통합 스튜디오 열기 <ArrowRight size={18} /></Link>
      </section>}
      {process.env.NODE_ENV === "development" && <section>
        <h2>촬영한 공간 둘러보기</h2>
        <p>테이블 사이 통로를 따라 시점을 움직이고, 같은 자리에서 촬영한 원본과 비교해 보세요.</p>
        <Link className="gp-button" href="/examples/capture/reconstruction?scene=joinus">여러 구간 둘러보기 <ArrowRight size={18} /></Link>
        <Link className="gp-local-run" href="/examples/capture?scene=joinus">통로 한 곳에서 실촬영 공간 체험</Link>
      </section>}
      <section><h2>가구를 옮기기 전에 걸어보기</h2>
        <p>도면 위에 집기와 서비스 거점을 배치합니다. 운영자는 손님 눈높이에서 입구와 테이블 사이를 걸어보고 통행을 막는 가구의 위치를 조정할 수 있습니다.</p></section>
      <section><h2>같은 입장 조건으로 두 안 비교하기</h2>
        <p>배치안을 복제해 접수대나 바의 위치를 바꿉니다. 같은 인원과 운영 조건으로 반복 실행한 뒤 대기 시간과 혼잡 구간을 비교합니다.</p></section>
      <section><h2>내 공간에서 시작하기</h2>
        <p>공개 예제인 가든 홀과 테라스를 열면 의자와 테이블을 직접 배치하고, 다른 사람에게 공유할 설치 자료를 만들 수 있습니다.</p>
        <Link className="gp-button" href="/examples/hall-terrace">실내외 예제 열기 <ArrowRight size={18} /></Link>
        {process.env.NODE_ENV === "development" && <Link className="gp-local-run" href="/playback?run=joinus">기록된 예시 재생 · 현재 배치와 별개</Link>}
      </section>
    </article>
  </main>;
}
