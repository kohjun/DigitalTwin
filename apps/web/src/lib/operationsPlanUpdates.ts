function operationsPlanChannel(eventId: string) {
  try {
    return new BroadcastChannel(`operations-plan:${eventId}`);
  } catch {
    // Browsers that restrict cross-tab messaging still refresh on focus.
    return undefined;
  }
}

export function announceConfirmedPlan(eventId: string) {
  const channel = operationsPlanChannel(eventId);
  try {
    channel?.postMessage("confirmed");
  } catch {
    // The PUT has already succeeded, even if a browser blocks notification.
  } finally {
    channel?.close();
  }
}

export function watchOperationsPlan(eventId: string, refresh: () => void) {
  let timer: number | undefined;
  function scheduleRefresh() {
    window.clearTimeout(timer);
    timer = window.setTimeout(refresh, 0);
  }
  function onReturn() {
    if (document.visibilityState === "visible") scheduleRefresh();
  }
  const channel = operationsPlanChannel(eventId);
  if (channel) channel.onmessage = scheduleRefresh;
  window.addEventListener("focus", onReturn);
  document.addEventListener("visibilitychange", onReturn);
  return () => {
    window.clearTimeout(timer);
    channel?.close();
    window.removeEventListener("focus", onReturn);
    document.removeEventListener("visibilitychange", onReturn);
  };
}
