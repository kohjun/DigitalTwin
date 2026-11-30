/**
 * Nyxera Step 7–9 스타일 헤드리스 1080p 60fps MP4 행사 시뮬레이션 브리핑 영상 렌더러.
 *
 * 사용법:
 *   node scripts/sim_video/render_video.mjs \
 *     --url http://localhost:4310/simulations/<runId> \
 *     --out output/party_briefing.mp4 \
 *     --duration 30 --fps 60 --mood saas
 *
 * 특징:
 * - One Camera, No Cuts (az 38°, el 36°): 아크 글라이드 줌아웃→이동→줌인
 * - window.__EDT_DIRECTOR__로 매 프레임을 시간 t의 순수 함수로 결정론적 렌더링
 * - 소프트웨어 커서 이동·클릭·스위처 드롭다운 열기·시설 선택·참가자 동선 추적 연출 자동 구성
 * - ffmpeg image2pipe로 디스크 프레임 폭증 없이 H.264 MP4 직접 인코딩 + -14 LUFS 사운드 합성 + 3×3 컨택트 시트 생성
 */

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");

function parseArgs(argv) {
  const opts = {
    url: "http://localhost:4310/playback",
    out: path.join(REPO_ROOT, "output", "event_sim_briefing.mp4"),
    duration: 30,
    fps: 60,
    width: 1920,
    height: 1080,
    mood: "saas", // saas | minimal | silent
    contactSheet: true,
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    const next = argv[i + 1];
    if (a === "--url" && next) { opts.url = next; i++; }
    else if (a === "--out" && next) { opts.out = path.resolve(next); i++; }
    else if (a === "--duration" && next) { opts.duration = Number(next); i++; }
    else if (a === "--fps" && next) { opts.fps = Number(next); i++; }
    else if (a === "--width" && next) { opts.width = Number(next); i++; }
    else if (a === "--height" && next) { opts.height = Number(next); i++; }
    else if (a === "--mood" && next) { opts.mood = next; i++; }
    else if (a === "--no-contact-sheet") { opts.contactSheet = false; }
  }
  return opts;
}

function findBrowserExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error("시스템에서 Chrome 또는 Edge 실행 파일을 찾지 못했습니다. CHROME_PATH 환경변수로 경로를 지정하세요.");
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};
const lerp = (a, b, t) => a + (b - a) * t;
const lerp2 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];

/** 아크 글라이드 보간: 이동 중간에 살짝 줌아웃했다가 도착하면서 줌인 (Nyxera Step 7) */
function arcGlide(fromTarget, toTarget, fromDist, toDist, u) {
  const e = smoothstep(0, 1, u);
  const target = lerp2(fromTarget, toTarget, e);
  const travel = Math.hypot(toTarget[0] - fromTarget[0], toTarget[1] - fromTarget[1]);
  const arc = Math.min(7.5, travel * 0.34) * Math.sin(Math.PI * e);
  const distance = lerp(fromDist, toDist, e) + arc;
  return { target, distance };
}

/** 4막 구성 자동 디렉터 스토리보드 생성 (어떤 행사/공간이든 자동 적응) */
function buildStoryboard(info, duration, width, height) {
  const home = info.stops[0];
  const objectStops = info.stops.filter((s) => s.kind === "object");
  // 1번째 시설(접수대 등) + 2번째 주요 시설(바/부스/포토존 등)
  const stop1 = objectStops[0] ?? home;
  const stop2 = objectStops[Math.min(2, objectStops.length - 1)] ?? objectStops[1] ?? stop1;

  // 시뮬레이션 시간 매핑: 입장 초반(약 15%) -> 피크 밀도 부근 -> 퇴장 전 활기 구간까지 자연스럽게 흐름
  const simStart = Math.max(60, Math.min(info.peakTimeS * 0.28, info.duration * 0.14));
  const simEnd = Math.min(info.duration * 0.88, Math.max(info.peakTimeS + 360, simStart + 1800));

  // UI 화면 좌표 (1920x1080 기준, 해상도 비례 자동 보정)
  const sx = width / 1920;
  const sy = height / 1080;
  const pt = (x, y) => [Math.round(x * sx), Math.round(y * sy)];

  const curIdle = pt(960, 560);
  const curSwitcher = pt(390, 27);
  const curDropItem1 = pt(410, 146);
  const curFleetRow2 = pt(150, height - 210);
  const curTrackBtn = pt(width - 215, 222);
  const curHomeBtn = pt(width - 29, height - 282);

  // 타임라인 비율(30초 기준: 0-5.5s Act1, 5.5-12.5s Act2, 12.5-23.5s Act3, 23.5-30s Act4)
  const T = (frac) => duration * frac;
  const tSwitchClick = T(0.11);
  const tDropClick = T(0.165);
  const tStop1Arrive = T(0.22);
  const tFleetClick = T(0.305);
  const tStop2Arrive = T(0.365);
  const tTrackClick = T(0.45);
  const tTrackEnd = T(0.79);
  const tHomeClick = T(0.81);
  const tHomeArrive = T(0.89);

  const cues = [
    { t: tSwitchClick, kind: "click" },
    { t: tDropClick, kind: "click" },
    { t: tDropClick + 0.05, kind: "glide", duration: tStop1Arrive - tDropClick },
    { t: tFleetClick, kind: "click" },
    { t: tFleetClick + 0.05, kind: "glide", duration: tStop2Arrive - tFleetClick },
    { t: tTrackClick, kind: "click" },
    { t: tTrackClick + 0.08, kind: "lock" },
    { t: tHomeClick, kind: "click" },
    { t: tHomeClick + 0.05, kind: "glide", duration: tHomeArrive - tHomeClick },
  ];

  // Act 3에서 추적할 활성 참가자를 미리 결정론적으로 선정
  const simAtTrack = lerp(simStart, simEnd, tTrackClick / duration);
  return {
    simStart,
    simEnd,
    simAtTrack,
    home,
    stop1,
    stop2,
    cues,
    times: { tSwitchClick, tDropClick, tStop1Arrive, tFleetClick, tStop2Arrive, tTrackClick, tTrackEnd, tHomeClick, tHomeArrive },
    cursors: { curIdle, curSwitcher, curDropItem1, curFleetRow2, curTrackBtn, curHomeBtn },
  };
}

function evaluatePose(sb, heroAgent, heroSamplePos, t, duration) {
  const { simStart, simEnd, home, stop1, stop2, times, cursors } = sb;
  const simSeconds = lerp(simStart, simEnd, clamp(t / duration, 0, 1));
  const clickWindow = (tc) => Math.abs(t - tc) < 0.14;

  // 기본값
  let cameraTarget = home.target;
  let cameraDistance = home.distance;
  let selected = null;
  let dropdownOpen = false;
  let cursor = null;

  // Act 1: 전체 조망 + 스위처 드롭다운 열기 + Stop 1 클릭
  if (t < times.tDropClick) {
    cameraTarget = home.target;
    cameraDistance = lerp(home.distance * 1.06, home.distance * 0.96, smoothstep(0, times.tDropClick, t));
    if (t > times.tSwitchClick - 1.1 && t < times.tSwitchClick) {
      const [x, y] = lerp2(cursors.curIdle, cursors.curSwitcher, smoothstep(times.tSwitchClick - 1.1, times.tSwitchClick, t));
      cursor = { x, y, clicking: false };
    } else if (t >= times.tSwitchClick) {
      dropdownOpen = true;
      const [x, y] = lerp2(cursors.curSwitcher, cursors.curDropItem1, smoothstep(times.tSwitchClick + 0.25, times.tDropClick - 0.1, t));
      cursor = { x, y, clicking: clickWindow(times.tSwitchClick) || clickWindow(times.tDropClick) };
    }
  }
  // Act 2a: Stop 1 글라이드 및 감상
  else if (t < times.tFleetClick) {
    selected = stop1.objectId ? { kind: "object", id: stop1.objectId } : null;
    const g = arcGlide(home.target, stop1.target, home.distance * 0.96, stop1.distance, (t - times.tDropClick) / (times.tStop1Arrive - times.tDropClick));
    cameraTarget = g.target;
    cameraDistance = g.distance;
    if (t < times.tDropClick + 0.35) {
      cursor = { x: cursors.curDropItem1[0], y: cursors.curDropItem1[1], clicking: clickWindow(times.tDropClick) };
    } else if (t > times.tFleetClick - 1.0) {
      const [x, y] = lerp2(cursors.curDropItem1, cursors.curFleetRow2, smoothstep(times.tFleetClick - 1.0, times.tFleetClick, t));
      cursor = { x, y, clicking: clickWindow(times.tFleetClick) };
    }
  }
  // Act 2b: Stop 2 글라이드 및 감상
  else if (t < times.tTrackClick) {
    selected = stop2.objectId ? { kind: "object", id: stop2.objectId } : null;
    const g = arcGlide(stop1.target, stop2.target, stop1.distance, stop2.distance, (t - times.tFleetClick) / (times.tStop2Arrive - times.tFleetClick));
    cameraTarget = g.target;
    cameraDistance = g.distance;
    if (t < times.tFleetClick + 0.35) {
      cursor = { x: cursors.curFleetRow2[0], y: cursors.curFleetRow2[1], clicking: clickWindow(times.tFleetClick) };
    } else if (t > times.tTrackClick - 1.0) {
      const [x, y] = lerp2(cursors.curFleetRow2, cursors.curTrackBtn, smoothstep(times.tTrackClick - 1.0, times.tTrackClick, t));
      cursor = { x, y, clicking: clickWindow(times.tTrackClick) };
    }
  }
  // Act 3: 히어로 참가자 락온 & 실제 이동 동선 추적 (Nyxera Baggage Tug 샷)
  else if (t < times.tHomeClick) {
    const heroPos = heroSamplePos ?? stop2.target;
    selected = heroAgent !== null ? { kind: "agent", index: heroAgent } : selected;
    const lockU = clamp((t - times.tTrackClick) / 1.15, 0, 1);
    const followDist = Math.max(8.5, Math.min(12.5, home.distance * 0.44));
    const g = arcGlide(stop2.target, heroPos, stop2.distance, followDist, lockU);
    cameraTarget = g.target;
    cameraDistance = g.distance;
    if (t < times.tTrackClick + 0.45) {
      cursor = { x: cursors.curTrackBtn[0], y: cursors.curTrackBtn[1], clicking: clickWindow(times.tTrackClick) };
    } else if (t > times.tHomeClick - 0.9) {
      const [x, y] = lerp2(cursors.curTrackBtn, cursors.curHomeBtn, smoothstep(times.tHomeClick - 0.9, times.tHomeClick, t));
      cursor = { x, y, clicking: clickWindow(times.tHomeClick) };
    }
  }
  // Act 4: Home 버튼 클릭 -> 전체 공간 피크 타임 줌아웃 엔딩
  else {
    const lastPos = heroSamplePos ?? stop2.target;
    const followDist = Math.max(8.5, Math.min(12.5, home.distance * 0.44));
    const g = arcGlide(lastPos, home.target, followDist, home.distance * 1.04, (t - times.tHomeClick) / (times.tHomeArrive - times.tHomeClick));
    cameraTarget = g.target;
    cameraDistance = g.distance;
    selected = null;
    if (t < times.tHomeClick + 0.45) {
      cursor = { x: cursors.curHomeBtn[0], y: cursors.curHomeBtn[1], clicking: clickWindow(times.tHomeClick) };
    }
  }

  return {
    simSeconds,
    cameraTarget,
    cameraDistance,
    selected,
    showDensity: true,
    showLabels: true,
    dropdownOpen,
    fleetTab: "all",
    cursor,
  };
}

async function main() {
  const opts = parseArgs(process.argv);
  const outDir = path.dirname(opts.out);
  fs.mkdirSync(outDir, { recursive: true });

  const directorUrl = opts.url.includes("?") ? `${opts.url}&director=1` : `${opts.url}?director=1`;
  const executablePath = findBrowserExecutable();
  console.log(`[sim-video] Browser: ${executablePath}`);
  console.log(`[sim-video] Target:  ${directorUrl}`);
  console.log(`[sim-video] Output:  ${opts.out} (${opts.width}x${opts.height} @ ${opts.fps}fps, ${opts.duration}s, mood=${opts.mood})`);

  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: [
      `--window-size=${opts.width},${opts.height}`,
      "--use-gl=angle",
      "--use-angle=d3d11",
      "--enable-webgl",
      "--ignore-gpu-blocklist",
      "--no-sandbox",
      "--disable-dev-shm-usage",
    ],
  });

  const page = await browser.newPage({ viewport: { width: opts.width, height: opts.height }, deviceScaleFactor: 1 });
  page.on("pageerror", (err) => console.error("[pageerror]", err.message));

  await page.goto(directorUrl, { waitUntil: "networkidle", timeout: 45000 });
  await page.waitForFunction(() => Boolean(window.__EDT_DIRECTOR__), null, { timeout: 30000 });
  await page.evaluate(() => window.__EDT_DIRECTOR__.waitReady());

  // UI 버튼의 실제 화면 좌표를 측정해 소프트웨어 커서가 픽셀 단위로 정확히 클릭하도록 맞춥니다.
  const boxCenter = async (selector, fallback) => {
    try {
      const b = await page.locator(selector).first().boundingBox({ timeout: 2000 });
      if (b) return [Math.round(b.x + b.width / 2), Math.round(b.y + b.height / 2)];
    } catch {}
    return fallback;
  };
  const info = await page.evaluate(() => window.__EDT_DIRECTOR__.getInfo());
  const sb = buildStoryboard(info, opts.duration, opts.width, opts.height);
  sb.cursors.curSwitcher = await boxCenter(".sim-switcher__btn", sb.cursors.curSwitcher);
  sb.cursors.curDropItem1 = [sb.cursors.curSwitcher[0] + 20, sb.cursors.curSwitcher[1] + 106];
  sb.cursors.curFleetRow2 = await boxCenter(".sim-fleet__row:nth-child(2)", sb.cursors.curFleetRow2);
  sb.cursors.curHomeBtn = await boxCenter(".sim-zoom__btn:last-child", sb.cursors.curHomeBtn);

  // Act 3 히어로 참가자 선택 (추적 구간에 장내에 살아 있는 참가자)
  const heroAgent = await page.evaluate(
    ({ s }) => window.__EDT_DIRECTOR__.getInfo().findActiveAgent(s, "queued") ?? window.__EDT_DIRECTOR__.getInfo().findActiveAgent(s),
    { s: sb.simAtTrack },
  );
  console.log(`[sim-video] Stops: ${sb.stop1.label} -> ${sb.stop2.label} -> Hero Agent #${heroAgent !== null ? heroAgent + 1 : "none"}`);

  // 1. cues.json 저장 & 코드 기반 -14 LUFS 오디오 트랙 합성
  const cuesPath = opts.out.replace(/\.mp4$/i, ".cues.json");
  const audioPath = opts.out.replace(/\.mp4$/i, ".audio.wav");
  fs.writeFileSync(cuesPath, JSON.stringify({ duration: opts.duration, fps: opts.fps, cues: sb.cues }, null, 2), "utf-8");

  let hasAudio = false;
  if (opts.mood !== "silent") {
    console.log(`[sim-video] Scoring audio track (${opts.mood}, -14 LUFS)...`);
    const audioRes = spawnSync(
      "uv",
      ["run", "python", path.join(__dirname, "score_audio.py"), "--cues", cuesPath, "--out", audioPath, "--mood", opts.mood],
      { cwd: REPO_ROOT, stdio: "inherit" },
    );
    if (audioRes.status !== 0) throw new Error("오디오 합성 실패");
    hasAudio = fs.existsSync(audioPath);
  }

  // 2. ffmpeg image2pipe로 1080p 60fps H.264 MP4 스트리밍 인코딩
  const ffmpegArgs = [
    "-y",
    "-f", "image2pipe",
    "-vcodec", "png",
    "-framerate", String(opts.fps),
    "-i", "pipe:0",
    ...(hasAudio ? ["-i", audioPath, "-map", "0:v:0", "-map", "1:a:0", "-c:a", "aac", "-b:a", "192k", "-shortest"] : []),
    "-c:v", "libx264",
    "-pix_fmt", "yuv420p",
    "-crf", "18",
    "-preset", "medium",
    "-movflags", "+faststart",
    opts.out,
  ];
  const ff = spawn("ffmpeg", ffmpegArgs, { stdio: ["pipe", "ignore", "pipe"] });
  let ffStderr = "";
  ff.stderr.on("data", (d) => { ffStderr += d.toString(); });
  const ffDone = new Promise((resolve, reject) => {
    ff.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exit ${code}: ${ffStderr.slice(-600)}`))));
    ff.on("error", reject);
  });

  const totalFrames = Math.round(opts.duration * opts.fps);
  const tStart = Date.now();
  let lastHeroPos = sb.stop2.target;

  // 부드러운 카메라 댐핑을 유지하기 위한 히어로 위치 지수평활
  for (let f = 0; f < totalFrames; f++) {
    const t = f / opts.fps;
    const simSeconds = lerp(sb.simStart, sb.simEnd, clamp(t / opts.duration, 0, 1));
    if (heroAgent !== null && t >= sb.times.tTrackClick - 0.1 && t <= sb.times.tHomeArrive) {
      const sampled = await page.evaluate(
        ({ idx, sec }) => window.__EDT_DIRECTOR__.getInfo().sampleAgentPos(idx, sec),
        { idx: heroAgent, sec: simSeconds },
      );
      if (sampled) {
        lastHeroPos = [lerp(lastHeroPos[0], sampled[0], 0.22), lerp(lastHeroPos[1], sampled[1], 0.22)];
      }
    }

    const pose = evaluatePose(sb, heroAgent, lastHeroPos, t, opts.duration);
    await page.evaluate((p) => window.__EDT_DIRECTOR__.setFrame(p), pose);
    const png = await page.screenshot({ type: "png" });

    if (!ff.stdin.write(png)) {
      await new Promise((r) => ff.stdin.once("drain", r));
    }

    if ((f + 1) % Math.max(1, Math.round(opts.fps * 2)) === 0 || f === totalFrames - 1) {
      const elapsed = ((Date.now() - tStart) / 1000).toFixed(1);
      const pct = (((f + 1) / totalFrames) * 100).toFixed(0);
      console.log(`[sim-video] Frame ${f + 1}/${totalFrames} (${pct}%) · ${elapsed}s elapsed`);
    }
  }

  ff.stdin.end();
  await ffDone;
  await browser.close();

  // 임시 파일 정리
  if (fs.existsSync(audioPath)) fs.unlinkSync(audioPath);
  if (fs.existsSync(cuesPath)) fs.unlinkSync(cuesPath);

  const stat = fs.statSync(opts.out);
  console.log(`[sim-video] DONE! ${opts.out} (${(stat.size / (1024 * 1024)).toFixed(2)} MB)`);

  // 3. 3×3 컨택트 시트 생성 (Nyxera Step 9: "Show me a contact sheet")
  if (opts.contactSheet) {
    const sheetPath = opts.out.replace(/\.mp4$/i, "_contact_sheet.png");
    const step = Math.max(1, Math.floor(totalFrames / 9));
    const res = spawnSync(
      "ffmpeg",
      [
        "-y",
        "-i", opts.out,
        "-vf", `select='not(mod(n,${step}))',scale=640:360,tile=3x3:margin=6:padding=6:color=0xd5def7`,
        "-frames:v", "1",
        sheetPath,
      ],
      { stdio: "ignore" },
    );
    if (res.status === 0) {
      console.log(`[sim-video] Contact sheet: ${sheetPath}`);
    }
  }
}

main().catch((err) => {
  console.error("[sim-video] FAILED:", err);
  process.exit(1);
});
