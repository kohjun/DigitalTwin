import { SITE_NAME } from "@/lib/brand";
import { createHash } from "node:crypto";
import { checkoutSession } from "@/lib/billing";

// This response needs to clear Toss's browser callback URL before loading any app resources.
// Keep user-controlled text out of the document, including information returned on the failure path.
const script = `
(() => {
  const params = new URLSearchParams(location.search);
  const outcome = location.pathname.split('/').pop();
  history.replaceState(null, '', location.pathname);
  const workspace = params.get('workspace');
  const checkout = params.get('checkout');
  const customer = params.get('customerKey');
  const auth = params.get('authKey');
  const slot = ${JSON.stringify(checkoutSession)};
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
  let matches = false;
  try {
    matches = uuid.test(workspace || '') && uuid.test(checkout || '') &&
      sessionStorage.getItem(slot) === JSON.stringify([workspace, checkout]);
  } catch {}
  document.addEventListener('DOMContentLoaded', () => {
    const message = document.getElementById('status');
    const retry = document.getElementById('retry');
    const login = document.getElementById('login');
    const back = document.getElementById('back');
    function clear() { try { sessionStorage.removeItem(slot); } catch {} }
    async function confirm() {
      retry.hidden = true;
      login.hidden = true;
      message.textContent = '구독 및 첫 결제 상태를 확인하고 있습니다.';
      try {
        const response = await fetch('/api/v1/account/workspaces/' + workspace + '/subscription/confirm', {
          method: 'POST', credentials: 'same-origin', cache: 'no-store', referrerPolicy: 'no-referrer',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ checkout_id: checkout, customer_key: customer, auth_key: auth })
        });
        if (response.ok) {
          const result = await response.json().catch(() => null);
          if (!['active', 'past_due', 'canceling', 'ended'].includes(result?.billing?.state)) {
            message.textContent = '결제 상태 응답을 확인할 수 없습니다. 같은 요청의 처리 상태를 다시 확인하세요.';
            retry.hidden = false;
            return;
          }
          clear();
          location.replace('/billing');
          return;
        }
        if (response.status === 401 || response.status === 403) {
          message.textContent = '이 구독을 신청한 팀의 소유자 계정으로 로그인한 후 여기서 다시 확인하세요.';
          login.hidden = false;
          retry.hidden = false;
        } else if (response.status >= 500 || response.status === 429) {
          message.textContent = '결제 결과를 아직 확인할 수 없습니다. 같은 요청의 처리 상태를 다시 확인하세요.';
          retry.hidden = false;
        } else {
          clear();
          message.textContent = '카드 등록 요청을 마무리할 수 없습니다. 구독 관리에서 현재 결제 상태를 확인하세요.';
        }
      } catch {
        message.textContent = '연결이 끊겼습니다. 연결을 복구한 뒤 이 탭에서 결제 상태를 확인하세요.';
        retry.hidden = false;
      }
    }
    if (!matches) message.textContent = '이 탭에서 시작한 카드 등록 정보를 찾을 수 없습니다. 구독 관리에서 현재 상태를 확인하세요.';
    else if (outcome === 'fail') { clear(); message.textContent = '카드 등록을 완료하지 못했습니다. 구독 관리에서 다시 시작할 수 있습니다.'; }
    else if (!auth || !customer || auth.length > 2048 || customer.length > 300) {
      clear(); message.textContent = '카드 등록 정보가 누락되었습니다. 구독 관리에서 다시 시작하세요.';
    } else {
      retry.addEventListener('click', confirm);
      void confirm();
    }
    back.hidden = false;
  });
})();
`.trim();
const style = `
body{margin:0;min-height:100svh;display:grid;place-items:center;background:#fff;color:#302a24;font:1rem/1.7 system-ui,sans-serif;word-break:keep-all}
main{width:min(32rem,84vw);padding:2rem 0}h1{font-size:clamp(1.8rem,6vw,2.4rem);letter-spacing:-.05em}
a,button{display:inline-block;color:#705331;margin:.6rem 1rem .6rem 0;font:inherit;font-weight:650}
button{background:#e6d4b9;color:#302a24;padding:.55rem 1rem;border:0;border-radius:2rem;cursor:pointer}
[hidden]{display:none}
`.trim();
const hash = (value: string) => "'sha256-" + createHash("sha256").update(value).digest("base64") + "'";

export async function GET(_request: Request, { params }: { params: Promise<{ outcome: string }> }) {
  const { outcome } = await params;
  if (outcome !== "success" && outcome !== "fail") return new Response(null, { status: 404 });
  return new Response(`<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>카드 등록 확인 · ${SITE_NAME}</title><script>${script}</script><style>${style}</style></head><body><main><b>${SITE_NAME}</b><h1>카드 등록 확인</h1><p id="status" role="status">구독 상태를 확인하고 있습니다.</p><button hidden type="button" id="retry">같은 결제 상태 다시 확인</button><a hidden target="_blank" rel="noopener noreferrer" id="login" href="/account?next=%2Fbilling">새 탭에서 로그인</a><a hidden href="/billing" id="back">팀 구독 관리로 돌아가기</a><noscript>카드 등록을 확인하려면 자바스크립트를 켜 주세요. <a href="/billing">팀 구독 관리</a></noscript></main></body></html>`, {
    headers: {
      "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex, nofollow",
      "Content-Security-Policy": "default-src 'none'; script-src " + hash(script) + "; style-src " + hash(style) + "; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    },
  });
}
