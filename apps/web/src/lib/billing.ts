import type { BillingCheckout } from "./api";

export const koreanNumber = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 2 });
export function won(amount: number) { return koreanNumber.format(amount) + "원"; }
export function storageSize(value: number) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  const unit = value > 0 ? Math.min(units.length - 1, Math.floor(Math.log2(value) / 10)) : 0;
  return koreanNumber.format(value / 1024 ** unit) + " " + units[unit];
}
const koreanDate = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", year: "numeric", month: "long", day: "numeric" });
export function billDate(value: string) { return koreanDate.format(new Date(value)); }

export const checkoutSession = "groundplan.billing.checkout";
type BillingAuth = { method: "CARD"; successUrl: string; failUrl: string };
type CardPayment = BillingAuth & {
  amount: { value: number; currency: "KRW" };
  orderId: string;
  orderName: string;
  windowTarget: "self";
};
type TossFactory = (key: string) => {
  payment(input: { customerKey: string }): {
    requestBillingAuth(input: BillingAuth): Promise<void>;
    requestPayment(input: CardPayment): Promise<void>;
  };
};
declare global { interface Window { TossPayments?: TossFactory } }
let sdkLoading: Promise<TossFactory> | undefined;

export function loadBillingSdk(): Promise<TossFactory> {
  if (window.TossPayments) return Promise.resolve(window.TossPayments);
  if (sdkLoading) return sdkLoading;
  sdkLoading = new Promise<TossFactory>((resolve, reject) => {
    const script = document.createElement("script");
    function fail() {
      clearTimeout(timeout);
      script.remove();
      sdkLoading = undefined;
      reject(new Error("토스페이먼츠 카드 등록 화면에 연결하지 못했습니다. 잠시 후 다시 시도하세요."));
    }
    const timeout = window.setTimeout(fail, 15000);
    script.onload = () => {
      if (!window.TossPayments) { fail(); return; }
      clearTimeout(timeout);
      resolve(window.TossPayments);
    };
    script.onerror = fail;
    script.referrerPolicy = "no-referrer";
    script.async = true;
    script.src = "https://js.tosspayments.com/v2/standard";
    document.head.append(script);
  });
  return sdkLoading;
}

export async function openBillingAuth(workspace: string, checkout: BillingCheckout) {
  const sdk = await loadBillingSdk();
  try { sessionStorage.setItem(checkoutSession, JSON.stringify([workspace, checkout.checkout_id])); }
  catch { throw new Error("이 탭에서 세션 저장을 허용한 후 카드 등록을 다시 시작하세요."); }
  const query = new URLSearchParams({ workspace, checkout: checkout.checkout_id }).toString();
  const url = location.origin + "/billing/return/";
  try {
    await sdk(checkout.client_key).payment({ customerKey: checkout.customer_key }).requestBillingAuth({
      method: "CARD", successUrl: url + "success?" + query, failUrl: url + "fail?" + query,
    });
  } catch {
    throw new Error("카드 등록을 마치지 못했습니다. 이 창에서 다시 시작할 수 있습니다.");
  }
}
