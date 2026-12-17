import test from "node:test";
import assert from "node:assert/strict";
import { parseScreenVideo } from "./screenVideo.ts";

test("YouTube 주소에서 영상 ID와 재생 시각만 전달한다", () => {
  const id = "M7lc1UVf-VE";
  for (const path of ["youtu.be/", "www.youtube.com/watch?v=", "m.youtube.com/shorts/",
    "youtube.com/live/", "www.youtube-nocookie.com/embed/", "music.youtube.com/watch?v="]) {
    const url = "https://" + path + id + (path.includes("?") ? "&" : "?") + "si=private&t=1m3s";
    const result = parseScreenVideo(url);
    assert.equal(result?.kind, "youtube");
    assert.equal(result?.src, "https://www.youtube-nocookie.com/embed/" + id + "?playsinline=1&autoplay=1&mute=1&start=63");
  }
});
test("직접 영상 주소와 로컬 영상의 쿼리를 유지한다", () => {
  for (const src of ["https://media.example.org/test.MP4?token=ab%20c", "/media/clip.webm#t=8"])
    assert.deepEqual(parseScreenVideo(" " + src + " "), { kind: "file", src });
});
test("임의의 페이지와 잘못된 스킴, 위장 주소를 차단한다", () => {
  for (const bad of [null, "", "javascript:alert(1)", "data:video/mp4,x", "//evil.test/x.mp4",
    "http://host.test/x.mp4", "https://a:b@foo.test/x.mp4", "https://youtube.com.evil.test/watch?v=M7lc1UVf-VE",
    "https://youtube.com/watch?v=123", "https://youtu.be/M7lc1UVf-VE/path", "https://example.org/?x=.mp4",
    "/..//evil.test/x.mp4", "/clip/%2e%2E/x.mp4", "/a\\b.mp4", "https://example.org/" + "a".repeat(2048) + ".mp4"])
    assert.equal(parseScreenVideo(bad), null, String(bad));
});
