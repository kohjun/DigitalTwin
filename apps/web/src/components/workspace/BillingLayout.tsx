import { SITE_NAME } from "@/lib/brand";
import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowUpRight, Cuboid } from "lucide-react";
import { koreanNumber, storageSize } from "@/lib/billing";
import "./billing.css";

export function BillingLayout({ children, owner = false }: { children: ReactNode; owner?: boolean }) {
  return <div className="bill-site"><header className="bill-nav">
    <Link href="/" className="bill-brand"><Cuboid size={27} aria-hidden="true" /> {SITE_NAME}</Link>
    <nav aria-label="요금 메뉴"><Link href={owner ? "/pricing" : "/examples"}>{owner ? "요금제" : "공간 예제"}</Link>
      <Link className="bill-nav-action" href={owner ? "/account?next=%2Fbilling" : "/billing"}>{owner ? "계정 · 팀 전환" : "내 구독 관리"}<ArrowUpRight size={16} aria-hidden="true"/></Link></nav>
  </header><main className="bill-main">{children}</main></div>;
}

export function Limits({ storage, runs }: { storage: number | null; runs: number | null }) {
  return <dl className="bill-limits">
    <div><dt>원본 파일 저장 공간</dt><dd title={storage == null ? undefined : koreanNumber.format(storage) + " B"}>{storage == null ? "워크스페이스 설정 기준" : storageSize(storage)}</dd></div>
    <div><dt>월간 시뮬레이션</dt><dd>{runs == null ? "워크스페이스 설정 기준" : koreanNumber.format(runs) + "회"}</dd></div>
  </dl>;
}

export function BillingTiming({ paid = true }: { paid?: boolean }) {
  return <section className="bill-notes"><h2>{paid ? "이용량과 결제 주기" : "이용량 집계"}</h2>
    <dl><div><dt>시뮬레이션 회차</dt><dd>매월 1일 한국 시간 기준으로 초기화합니다. 팀 한도가 더 낮으면 해당 한도를 적용합니다.</dd></div>
    {paid && <div><dt>정기 결제</dt><dd>첫 결제일부터 매월 갱신합니다. 자동 갱신을 해지해도 결제한 기간까지 이용할 수 있습니다.</dd></div>}</dl>
  </section>;
}
