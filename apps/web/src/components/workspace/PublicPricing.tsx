"use client";

import Link from "next/link";
import { ArrowRight, HardDrive, Layers3 } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type PublicOffer } from "@/lib/api";
import { won } from "@/lib/billing";
import { BillingLayout, BillingTiming, Limits } from "./BillingLayout";

export default function PublicPricing() {
  const [data, setData] = useState<PublicOffer>();
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    api.billingOffer().then(value => { if (alive) setData(value); }).catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [attempt]);
  const selling = data?.enabled && data.offer;
  return <BillingLayout><div className={selling ? undefined : "bill-single"}>
    <header className="bill-intro"><h1>워크스페이스 요금제</h1></header>
    {failed ? <div className="bill-notice" role="alert">요금 정보를 불러오지 못했습니다. <button className="bill-text" onClick={() => { setFailed(false); setAttempt(n => n + 1); }}>다시 불러오기</button></div> :
      !data ? <p role="status">요금 정보를 확인하고 있습니다.</p> : <div className={selling ? "bill-grid" : undefined}>
      <section className="bill-card"><Layers3 size={27} aria-hidden="true"/><h2>기본 워크스페이스</h2>
        <p className="bill-price">0원</p><p>실측 도면을 만들고, 가구를 배치한 공간을 3D로 둘러보세요.</p>
        <Limits storage={data.free_storage_bytes} runs={data.free_monthly_runs}/>
        <Link className="bill-button" href="/design/new">공간 설계 시작 <ArrowRight size={17} aria-hidden="true"/></Link>
      </section>
      {selling && <section className="bill-card bill-feature"><HardDrive size={27} aria-hidden="true"/><h2>{selling.name}</h2>
        <p className="bill-price">{won(selling.monthly_krw)} <small>/ 월</small></p>
        <p>{data.mode === "test" ? "테스트 결제 환경입니다." : "팀 전체가 함께 쓰는 월간 요금제입니다."}</p>
        <Limits storage={selling.storage_bytes} runs={selling.monthly_runs}/>
        <Link className="bill-button" href="/billing">팀 구독 선택 <ArrowRight size={17} aria-hidden="true"/></Link>
      </section>}</div>}
    {data && <BillingTiming paid={Boolean(selling)}/>}
  </div></BillingLayout>;
}
