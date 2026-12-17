import { createHash } from "node:crypto";
import { SITE_NAME } from "@/lib/brand";

// Consume the return parameters before any external resources can see the URL.
// This page can only finish an order explicitly started in this browser tab.
const script = `
(() => {
  const query = new URLSearchParams(location.search);
  const success = location.pathname.endsWith('/success');
  history.replaceState(null, '', location.pathname);
  const slot = 'dreyfusslab.rental.checkout';
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
  let saved;
  try { saved = JSON.parse(sessionStorage.getItem(slot) || 'null'); } catch {}
  function clear() { try { sessionStorage.removeItem(slot); } catch {} }
  document.addEventListener('DOMContentLoaded', () => {
    const message = document.getElementById('status');
    const retry = document.getElementById('retry');
    const login = document.getElementById('login');
    if (!saved || !uuid.test(saved.rental) || !uuid.test(saved.workspace) ||
        !uuid.test(saved.attempt) || saved.attempt !== query.get('attempt')) {
      message.textContent = '이 탭에서 시작한 주문을 찾지 못했습니다. 대관 문의에서 결제 상태를 확인해 주세요.';
      return;
    }
    if (!success) {
      clear();
      message.textContent = '결제창에서 결제를 마치지 못했습니다. 대관 문의에서 견적을 확인하고 다시 시도하세요.';
      return;
    }
    const key = query.get('paymentKey');
    if (!key || key.length > 200 || !Number.isSafeInteger(saved.amount) ||
        String(saved.amount) !== query.get('amount') || saved.order !== query.get('orderId')) {
      clear();
      message.textContent = '주문번호 또는 금액이 일치하지 않아 승인을 요청하지 않았습니다.';
      return;
    }
    async function confirm() {
      retry.hidden = login.hidden = true;
      message.textContent = '결제사 승인 결과를 확인하고 있습니다.';
      try {
        const response = await fetch('/api/v1/rentals/' + saved.rental + '/payments/confirm', {
          method: 'POST', credentials: 'same-origin', cache: 'no-store', referrerPolicy: 'no-referrer',
          headers: { 'Content-Type': 'application/json', 'X-Workspace-Id': saved.workspace },
          body: JSON.stringify({ order_id: saved.order, payment_key: key, amount_krw: saved.amount })
        });
        if ([401, 403, 409].includes(response.status)) {
          message.textContent = '결제를 시작한 계정과 팀, 견적 상태를 확인해 주세요.';
          retry.hidden = login.hidden = false;
          return;
        }
        const result = response.ok && await response.json();
        if (result && result.order_id === saved.order) {
          if (result.status === 'paid') {
            clear();
            location.replace('/rentals?id=' + encodeURIComponent(saved.rental));
            return;
          }
          if (result.status === 'failed') {
            clear();
            message.textContent = '결제가 거절되었습니다. 대관 문의에서 결제 수단을 확인하고 다시 시도하세요.';
            return;
          }
        }
      } catch {}
      message.textContent = '승인 결과가 확인되지 않았습니다. 같은 주문으로 다시 확인하거나 대관 문의에서 결제 상태를 조회하세요.';
      retry.hidden = false;
    }
    retry.addEventListener('click', confirm);
    void confirm();
  });
})();
`.trim();

const style = `
body{margin:0;min-height:100svh;display:grid;place-items:center;background:#fff;color:#302a24;font:1rem/1.7 system-ui,sans-serif;word-break:keep-all}
main{width:min(32rem,84vw);padding:2rem 0}h1{font-size:clamp(1.8rem,6vw,2.4rem);letter-spacing:-.05em}
a,button{display:inline-block;color:#705331;margin:.6rem 1rem .6rem 0;font:inherit;font-weight:650}
button{background:#e6d4b9;color:#302a24;padding:.55rem 1rem;border:0;border-radius:1rem;cursor:pointer}
[hidden]{display:none}
`.trim();

const hash = (value: string) => "'sha256-" + createHash("sha256").update(value).digest("base64") + "'";

export async function GET(_request: Request, { params }: { params: Promise<{ outcome: string }> }) {
  const { outcome } = await params;
  if (outcome !== "success" && outcome !== "fail") return new Response(null, { status: 404 });
  return new Response(`<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><title>대관 결제 확인 · ${SITE_NAME}</title>
<script>${script}</script><style>${style}</style></head>
<body><main><b>${SITE_NAME}</b><h1>대관 결제 확인</h1>
<p id="status" role="status">주문 정보를 확인하고 있습니다.</p>
<button type="button" hidden id="retry">같은 주문 다시 확인</button>
<a hidden id="login" target="_blank" rel="noopener noreferrer" href="/account?next=%2Frentals">새 탭에서 로그인</a>
<a href="/rentals">대관 문의로 돌아가기</a>
<noscript>결제 결과를 확인하려면 자바스크립트를 켜 주세요.</noscript>
</main></body></html>`, {
    headers: {
      "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex, nofollow",
      "Content-Security-Policy": "default-src 'none'; script-src " + hash(script) + "; style-src " + hash(style)
        + "; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    },
  });
}
