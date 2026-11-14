"use client";

import { ArrowLeft, Box, CircleAlert, Layers, Map as MapIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import VenueCanvas from "@/components/VenueCanvas";
import type { PlaybackClock, ViewMode } from "@/components/VenueCanvas";
import { CanvasOverlay, ControlHint, DensityLegend, PlaybackBar } from "@/components/ui/Canvas";
import { DensityBadge, densityLevel } from "@/components/ui/Data";
import { Disclaimer, EmptyState, PageSkeleton } from "@/components/ui/Notice";
import { Collapsible } from "@/components/ui/Surface";
import { SegmentedToggle } from "@/components/ui/Toggle";
import { fmtDuration, fmtNum } from "@/lib/format";
import { DensityField, STATE_META, Trajectory, formatClock } from "@/lib/playback";
import type { Manifest } from "@/lib/playback";

const SPEEDS = [1, 5, 15, 30, 60, 120];
const LEGEND_ORDER = ["walking", "deciding", "to_service", "queued", "in_service", "lingering", "exiting"];
const SEEK_STEP_S = 60;

function hhmm(start: string, seconds: number): string {
  return formatClock(start, seconds).slice(0, 5);
}

function Player({ manifest, runUrl, title, backHref }: { manifest: Manifest; runUrl: string; title: string; backHref?: string }) {
  const trajectory = useMemo(() => new Trajectory(manifest, runUrl), [manifest, runUrl]);
  const [density, setDensity] = useState<DensityField | null>(null);
  const [showDensity, setShowDensity] = useState(true);
  const [hintOpen, setHintOpen] = useState(true);

  useEffect(() => {
    const meta = manifest.density;
    if (!meta) return;
    let active = true;
    fetch(`${runUrl}/${meta.file}`)
      .then((response) => {
        if (!response.ok) throw new Error(String(response.status));
        return response.arrayBuffer();
      })
      .then((buffer) => active && setDensity(new DensityField(meta, new Uint8Array(buffer))))
      .catch((error: unknown) => console.error(error));
    return () => {
      active = false;
    };
  }, [manifest, runUrl]);
  const clock = useRef<PlaybackClock>({ seconds: 0, playing: true, speed: 30 });
  const counts = useRef(new Uint16Array(manifest.state_names.length));
  const [view, setView] = useState<ViewMode>("perspective");
  const [seconds, setSeconds] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(30);
  const [liveCounts, setLiveCounts] = useState<number[]>(() => Array.from(counts.current));

  useEffect(() => {
    const timer = window.setInterval(() => {
      setSeconds(clock.current.seconds);
      setPlaying(clock.current.playing);
      setLiveCounts(Array.from(counts.current));
    }, 200);
    return () => window.clearInterval(timer);
  }, []);

  const duration = trajectory.durationSeconds;
  const togglePlaying = useCallback(() => {
    if (!clock.current.playing && clock.current.seconds >= duration) clock.current.seconds = 0;
    clock.current.playing = !clock.current.playing;
    setPlaying(clock.current.playing);
  }, [duration]);
  const seek = useCallback(
    (value: number) => {
      clock.current.seconds = Math.max(0, Math.min(duration, value));
      setSeconds(clock.current.seconds);
    },
    [duration],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return;
      if (event.key === " ") {
        event.preventDefault();
        togglePlaying();
      } else if (event.key === "ArrowRight") seek(clock.current.seconds + SEEK_STEP_S);
      else if (event.key === "ArrowLeft") seek(clock.current.seconds - SEEK_STEP_S);
      else if (event.key === "?") setHintOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [togglePlaying, seek]);

  const summary = manifest.summary;
  const inside = liveCounts.reduce((sum, value, i) => (STATE_META[manifest.state_names[i]]?.visible ? sum + value : sum), 0);
  const entered = manifest.state_names.reduce((sum, name, i) => (name === "outside" ? sum : sum + (liveCounts[i] ?? 0)), 0);
  const nowPeak = density && showDensity ? density.frameMax(density.frameIndex(seconds)) : null;
  const peakAt = summary.peak_density_time_s != null && duration > 0 ? Math.min(1, summary.peak_density_time_s / duration) : null;
  const ticks = Array.from({ length: 5 }, (_, i) => hhmm(manifest.clock_start, (duration * i) / 4));
  const maxCount = Math.max(1, ...LEGEND_ORDER.map((name) => liveCounts[manifest.state_names.indexOf(name)] ?? 0));

  return (
    <div className="pb-shell">
      <header className="et-topbar">
        {backHref ? (
          <a href={backHref} className="et-btn et-btn--icon" aria-label="결과로">
            <ArrowLeft className="et-ico" aria-hidden="true" />
          </a>
        ) : (
          <button type="button" className="et-btn et-btn--icon" aria-label="뒤로" onClick={() => window.history.back()}>
            <ArrowLeft className="et-ico" aria-hidden="true" />
          </button>
        )}
        <div className="ed-title">
          <span className="et-topbar__sub">대표 회차 · 참가자 {summary.participants}명</span>
          <h1 className="et-topbar__title" style={{ margin: 0 }}>
            3D 재생 · {title}
          </h1>
        </div>
      </header>

      <section className="pb-stage et-canvas" aria-label="3D 행사장">
        <VenueCanvas manifest={manifest} trajectory={trajectory} clock={clock} counts={counts} view={view} density={showDensity ? density : null} />

        <CanvasOverlay position="tl" className="pb-tl">
          <div className="ed-float-pad">
            <SegmentedToggle<ViewMode>
              label="시점"
              value={view}
              onChange={setView}
              options={[
                { value: "top", label: "평면", icon: <MapIcon className="et-ico et-ico--sm" /> },
                { value: "perspective", label: "3D", icon: <Box className="et-ico et-ico--sm" /> },
              ]}
            />
          </div>
          {density && (
            <button type="button" className="et-chip" aria-pressed={showDensity} onClick={() => setShowDensity(!showDensity)}>
              <Layers className="et-ico et-ico--sm" aria-hidden="true" /> 혼잡도
            </button>
          )}
          {nowPeak != null && nowPeak > 0 && (
            <span className="pb-peak">
              <DensityBadge level={densityLevel(nowPeak)} /> 지금 최고 {fmtNum(nowPeak, 1)}명/㎡
            </span>
          )}
        </CanvasOverlay>

        <CanvasOverlay position="tr" className="pb-states">
          <div className="pb-states__head">
            <strong>상태별 인원</strong>
            <span className="et-caption et-muted et-num">
              입장 {entered}/{summary.participants}명
            </span>
          </div>
          <ul className="pb-states__list">
            {LEGEND_ORDER.map((name) => {
              const value = liveCounts[manifest.state_names.indexOf(name)] ?? 0;
              return (
                <li key={name}>
                  <span className="pb-dot" style={{ background: `var(--${STATE_META[name].token})` }} aria-hidden="true" />
                  <span>{STATE_META[name].label}</span>
                  <strong className="et-num">{value}명</strong>
                  <span className="pb-bar" aria-hidden="true">
                    <i style={{ width: `${(value / maxCount) * 100}%`, background: `var(--${STATE_META[name].token})` }} />
                  </span>
                </li>
              );
            })}
          </ul>
          <p className="et-caption et-muted" style={{ margin: 0 }}>
            행사장 안 {inside}명 · 사람 점의 색은 상태입니다.
          </p>
          <Collapsible id="playback-run" title="이 회차 결과" defaultOpen={false}>
            <dl className="et-kv">
              <dt>퇴장 완료</dt>
              <dd>
                {summary.exited}/{summary.participants}명
              </dd>
              <dt>끼임</dt>
              <dd>{summary.stuck}명</dd>
              <dt>인파 통과 보정</dt>
              <dd>{summary.squeezes}회</dd>
              <dt>평균 입장 대기</dt>
              <dd>{summary.entry_wait_mean_s == null ? "–" : fmtDuration(summary.entry_wait_mean_s)}</dd>
              {summary.peak_density_pm2 !== undefined && (
                <>
                  <dt>최대 밀도</dt>
                  <dd>{fmtNum(summary.peak_density_pm2, 1)}명/㎡</dd>
                </>
              )}
            </dl>
            <table className="et-table et-table--dense" style={{ marginTop: 8 }}>
              <thead>
                <tr>
                  <th>시설</th>
                  <th className="n">이용</th>
                  <th className="n">평균 대기</th>
                  <th className="n">최대 줄</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(summary.stations).map(([id, station]) => (
                  <tr key={id}>
                    <td>{station.label}</td>
                    <td className="n">{station.served}명</td>
                    <td className="n">{station.wait_mean_s == null ? "–" : fmtDuration(station.wait_mean_s)}</td>
                    <td className="n">{station.queue_peak}명</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="et-caption et-muted">한 회차의 값이라 범위가 없습니다. 범위는 결과 화면에서 보세요.</p>
          </Collapsible>
        </CanvasOverlay>

        {density && showDensity && (
          <CanvasOverlay position="br" className="pb-legend">
            <DensityLegend note="0.5m 격자, 30초 평균입니다." />
          </CanvasOverlay>
        )}

        {hintOpen && (
          <CanvasOverlay position="bl" className="pb-hint">
            <ControlHint
              items={[
                { keys: ["Space"], label: "재생" },
                { keys: ["←", "→"], label: "1분" },
                { keys: ["드래그"], label: "회전" },
              ]}
              onClose={() => setHintOpen(false)}
            />
          </CanvasOverlay>
        )}

        <CanvasOverlay position="bc" className="pb-bar-wrap">
          <PlaybackBar
            time={hhmm(manifest.clock_start, seconds)}
            end={hhmm(manifest.clock_start, duration)}
            progress={duration > 0 ? seconds / duration : 0}
            playing={playing}
            onToggle={togglePlaying}
            onRestart={() => seek(0)}
            onSeek={(fraction) => seek(fraction * duration)}
            speed={speed}
            speeds={SPEEDS}
            onSpeed={(value) => {
              clock.current.speed = value;
              setSpeed(value);
            }}
            peakAt={peakAt}
            ticks={ticks}
          />
        </CanvasOverlay>
      </section>
      <div className="pb-foot">
        <Disclaimer inline extra="한 회차의 재생이며, 입력과 행동 계수는 현장 보정 전 값입니다." />
      </div>
    </div>
  );
}

export default function PlaybackApp({
  runUrl,
  title = "샘플 홀 시뮬레이션",
  missingHint,
  backHref,
}: {
  runUrl: string;
  title?: string;
  missingHint?: string;
  backHref?: string;
}) {
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    fetch(`${runUrl}/manifest.json`)
      .then((response) => {
        if (!response.ok) throw new Error(String(response.status));
        return response.json() as Promise<Manifest>;
      })
      .then((data) => {
        if (active) setManifest(data);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [runUrl]);

  if (failed) {
    return (
      <EmptyState
        tone="error"
        icon={<CircleAlert className="et-ico" />}
        title="재생 파일이 없습니다"
        text={missingHint ?? "저장소 루트에서 uv run edt-sim을 실행한 뒤 새로고침하세요."}
      />
    );
  }
  if (!manifest) return <PageSkeleton rows={1} />;
  return <Player manifest={manifest} runUrl={runUrl} title={title} backHref={backHref} />;
}
