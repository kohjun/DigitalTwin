"use client";

import { useState } from "react";
import type { components } from "@edt/api-types";
import { request } from "@/lib/api";
import { loadBillingSdk, won } from "@/lib/billing";
import styles from "./PaymentButton.module.css";

type Checkout = components["schemas"]["RentalCheckout"];
type Result = components["schemas"]["RentalPaymentResult"];
type Props = { rentalId: string; amount: number; paying?: boolean; onUpdated: () => void };

async function openCard(rental: string, order: Checkout) {
  if (order.mode === "demo") return;
  const slot = "dreyfusslab.rental.checkout";
  try {
    const sdk = await loadBillingSdk();
    const attempt = crypto.randomUUID();
    sessionStorage.setItem(slot, JSON.stringify({
      rental, attempt, workspace: order.workspace_id, order: order.order_id, amount: order.amount_krw,
    }));
    const root = location.origin + "/rentals/return/";
    const query = "?attempt=" + attempt;
    await sdk(order.client_key).payment({ customerKey: order.customer_key }).requestPayment({
      method: "CARD", windowTarget: "self", amount: { value: order.amount_krw, currency: "KRW" },
      orderId: order.order_id, orderName: "DreyfussLab 공간 대관",
      successUrl: root + "success" + query, failUrl: root + "fail" + query,
    });
  } catch {
    try { sessionStorage.removeItem(slot); } catch {}
    throw new Error("카드 결제창을 열지 못했습니다. 브라우저의 세션 저장과 연결 상태를 확인해 주세요.");
  }
}

export function PaymentButton({ rentalId, amount, paying = false, onUpdated }: Props) {
  const [order, setOrder] = useState<Checkout>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [paid, setPaid] = useState(false);
  const post = <T,>(action: string, body: object) =>
    request<T>("/rentals/" + rentalId + "/payments/" + action, {
      method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });

  async function run(action: "prepare" | "card" | "success" | "failure" | "recover") {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try {
      if (action === "prepare") {
        const checkout = await post<Checkout>("prepare", { amount_krw: amount });
        if (checkout.amount_krw !== amount) throw new Error("견적 금액을 다시 확인해 주세요.");
        setOrder(checkout);
        return;
      }
      if (action === "card" && order) {
        await openCard(rentalId, order);
        return;
      }
      const result = action === "recover" ? await post<Result>("recover", {}) :
        await post<Result>("confirm", { order_id: order?.order_id, amount_krw: amount, demo_result: action });
      setOrder(undefined);
      if (result.status === "pending") {
        setNotice("결제사에서 승인 결과를 확인하고 있습니다. 잠시 후 다시 조회하세요.");
      } else if (result.status === "failed") {
        setNotice(result.mode === "demo" ? "모의 결제가 거절됐습니다. 다시 시도할 수 있습니다." :
          "결제에 실패했습니다. 결제 수단을 확인하고 다시 시도하세요.");
        if (paying) onUpdated();
      } else {
        setPaid(true);
        setNotice(result.mode === "live" ? "결제가 완료됐습니다." : "테스트 승인이 완료됐습니다. 실제 청구는 없습니다.");
        onUpdated();
      }
    } catch (error) {
      setOrder(undefined);
      setNotice(error instanceof Error ? error.message : "결제 상태를 확인할 수 없습니다.");
    } finally {
      setBusy(false);
    }
  }

  return <div className={styles.checkout} aria-busy={busy}>
    {!paid && (paying ?
      <button type="button" disabled={busy} onClick={() => run("recover")}>결제 결과 다시 조회</button> :
      !order ?
        <button type="button" disabled={busy} onClick={() => run("prepare")}>{won(amount)} 결제하기</button> :
        <>
          <p>{order.mode === "live" ? `대관료 ${won(amount)}을 한 번 결제합니다.` :
            `${order.mode === "demo" ? "모의 결제" : "토스 테스트 결제"} · ${won(amount)} · 실제 청구 없음`}</p>
          {order.mode === "demo" ? <>
            <button type="button" disabled={busy} onClick={() => run("success")}>모의 결제 승인</button>
            <button className={styles.secondary} type="button" disabled={busy} onClick={() => run("failure")}>실패 재현</button>
          </> : <button type="button" disabled={busy} onClick={() => run("card")}>카드 결제창 열기</button>}
          <button type="button" className={styles.secondary} disabled={busy} onClick={() => setOrder(undefined)}>닫기</button>
        </>)}
    {(busy || notice) && <p role="status">{busy ? "결제 정보를 확인하고 있습니다…" : notice}</p>}
  </div>;
}
