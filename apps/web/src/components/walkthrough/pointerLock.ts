/**
 * FPS/TPS식 마우스 시점: 캔버스를 클릭하면 포인터 락에 들어갑니다. ESC는 브라우저가 해제합니다.
 * 가능하면 OS 가속을 끈 원시 입력(unadjustedMovement)을 쓰고, 지원하지 않으면 일반 포인터 락으로 다시 요청합니다.
 * ESC 직후 약 1초 동안은 브라우저가 재진입을 거부하므로 그 오류는 조용히 넘기고 다음 클릭을 기다립니다.
 */

export async function requestLook(el: HTMLElement): Promise<boolean> {
  if (document.pointerLockElement === el) return true;
  try {
    await el.requestPointerLock({ unadjustedMovement: true });
  } catch (error) {
    if ((error as DOMException | undefined)?.name !== "NotSupportedError") return false;
    try {
      await el.requestPointerLock();
    } catch {
      return false;
    }
  }
  return document.pointerLockElement === el;
}

export function releaseLook(): void {
  if (document.pointerLockElement) document.exitPointerLock();
}

let lastRelease = 0;
if (typeof document !== "undefined") {
  document.addEventListener("pointerlockchange", () => {
    if (!document.pointerLockElement) lastRelease = performance.now();
  });
}

/**
 * ESC로 창을 닫아도 되는지: 포인터 락 중이거나 방금(0.4초 안) ESC로 락이 풀렸으면 false.
 * 브라우저에 따라 락을 푼 ESC가 keydown으로도 전달되므로, 그 ESC로 모달·둘러보기가 닫히지 않게 합니다.
 */
export function escapeMayClose(withinMs = 400): boolean {
  return !document.pointerLockElement && performance.now() - lastRelease > withinMs;
}
