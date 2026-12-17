/** 외부 페이지를 그대로 삽입하지 않는다. YouTube는 검증한 ID로만 플레이어를 만든다. */
const youtube = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"]);
const privacy = new Set(["youtube-nocookie.com", "www.youtube-nocookie.com"]);
const short = new Set(["youtu.be", "www.youtu.be"]);
const local = "https://screen.invalid";

export type ScreenVideo = { kind: "youtube" | "file"; src: string };

export function parseScreenVideo(raw?: string | null): ScreenVideo | null {
  const value = raw?.trim();
  if (!value || value.length > 2048 || /[\s\\\u0000-\u001f\u007f]/.test(value)) return null;
  const relative = /^\/(?!\/)/.test(value);
  if (relative && value.split(/[?#]/, 1)[0].split("/").some(part => /^(?:\.|%2e){1,2}$/i.test(part))) return null;
  if (!relative && !/^https:\/\/[^/?#@]+(?:[/?#]|$)/i.test(value)) return null;
  let url: URL;
  try { url = new URL(value, local); } catch { return null; }
  if (url.username || url.password || url.protocol !== "https:") return null;
  const host = url.hostname;
  if (short.has(host) || youtube.has(host) || privacy.has(host)) {
    if (url.port) return null;
    const path = url.pathname.replace(/\/$/, "");
    const id = short.has(host) ? path.slice(1)
      : path === "/watch" && youtube.has(host) ? url.searchParams.get("v")
      : /^\/embed\/[^/]+$/.test(path) || (youtube.has(host) && /^\/(shorts|live)\/[^/]+$/.test(path))
        ? path.split("/")[2] : null;
    if (!id || !/^[\w-]{11}$/.test(id)) return null;
    const params = new URLSearchParams({ playsinline: "1", autoplay: "1", mute: "1" });
    const offset = url.searchParams.get("start") ?? url.searchParams.get("t");
    const time = offset?.match(/^(?:(\d{1,3})h)?(?:(\d{1,5})m)?(\d{1,7})?s?$/);
    if (time) {
      const seconds = Number(time[1] ?? 0) * 3600 + Number(time[2] ?? 0) * 60 + Number(time[3] ?? 0);
      if (seconds) params.set("start", String(seconds));
    }
    return { kind: "youtube", src: "https://www.youtube-nocookie.com/embed/" + id + "?" + params };
  }
  if (!/\.(mp4|webm)$/i.test(url.pathname) || (relative && url.pathname.startsWith("//"))) return null;
  return { kind: "file", src: relative ? url.pathname + url.search + url.hash : url.href };
}
