"""Nyxera Step 9 스타일 코드 기반 행사 시뮬레이션 오디오 합성기 (-14 LUFS 마스터링).

render_video.mjs가 만든 cues.json 타임테이블에 맞춰:
- 잔잔한 모던 SaaS 데모 신스 패드 (Cmaj9 -> Am9 -> Fmaj9 -> G6)
- 은은한 리듬 서브 펄스
- 커서 클릭 / 드롭다운 / 시설 선택 시 부드러운 UI 클릭음
- 카메라 아크 글라이드 구간에 맞춘 에어리 스웰
- 참가자 추적 락온 시 부드러운 하모닉 차임
을 48kHz 스테레오 WAV로 합성하고 ffmpeg loudnorm으로 정확히 -14 LUFS로 마스터링합니다.
"""

from __future__ import annotations

import argparse
import json
import math
import subprocess
import wave
from pathlib import Path

import numpy as np

SR = 48000


def _adsr(n: int, attack_s: float, release_s: float) -> np.ndarray:
    env = np.ones(n, dtype=np.float64)
    a = min(n, max(1, int(attack_s * SR)))
    r = min(n, max(1, int(release_s * SR)))
    env[:a] = np.linspace(0.0, 1.0, a) ** 1.5
    env[n - r :] *= np.linspace(1.0, 0.0, r) ** 1.6
    return env


def _add_stereo(buf: np.ndarray, start_s: float, left: np.ndarray, right: np.ndarray | None = None) -> None:
    if right is None:
        right = left
    i0 = int(round(start_s * SR))
    if i0 >= buf.shape[0]:
        return
    n = min(left.shape[0], buf.shape[0] - i0)
    if n <= 0:
        return
    buf[i0 : i0 + n, 0] += left[:n]
    buf[i0 : i0 + n, 1] += right[:n]


def _synth_pad(duration_s: float) -> np.ndarray:
    """따뜻하고 깨끗한 모던 SaaS 신스 패드 + 미세한 스테레오 디튠."""
    n = int(round(duration_s * SR))
    buf = np.zeros((n, 2), dtype=np.float64)
    # Cmaj9 -> Am9 -> Fmaj9 -> G6 (1마디 = 3.75초, 30초 = 정확히 8마디 2순환)
    chords = [
        [130.81, 196.00, 246.94, 293.66, 329.63],  # Cmaj9
        [110.00, 164.81, 220.00, 246.94, 261.63],  # Am9
        [87.31, 174.61, 220.00, 261.63, 329.63],   # Fmaj9
        [98.00, 196.00, 246.94, 293.66, 329.63],   # G6
    ]
    bar_s = 3.75
    bars = max(1, math.ceil(duration_s / bar_s))
    for b in range(bars):
        start = b * bar_s
        seg_s = min(bar_s + 0.6, duration_s - start)
        if seg_s <= 0.1:
            break
        m = int(round(seg_s * SR))
        t = np.arange(m, dtype=np.float64) / SR
        env = _adsr(m, 0.75, 0.85)
        freqs = chords[b % len(chords)]
        l_sig = np.zeros(m, dtype=np.float64)
        r_sig = np.zeros(m, dtype=np.float64)
        lfo = 1.0 + 0.08 * np.sin(2.0 * math.pi * 0.35 * t)
        for idx, f in enumerate(freqs):
            weight = 0.28 if idx == 0 else 0.14
            # 좌우 미세 디튠으로 넓은 스튜디오 공간감 형성
            l_sig += weight * (0.78 * np.sin(2.0 * math.pi * (f * 0.9985) * t) + 0.22 * np.sin(2.0 * math.pi * (f * 2.0) * t))
            r_sig += weight * (0.78 * np.sin(2.0 * math.pi * (f * 1.0015) * t) + 0.22 * np.sin(2.0 * math.pi * (f * 2.0) * t))
        _add_stereo(buf, start, l_sig * env * lfo * 0.22, r_sig * env * lfo * 0.22)

    # 은은한 100 BPM 뮤트 서브 펄스 (너무 튀지 않는 제품 데모 리듬감)
    beat_s = 0.6
    n_beats = int(duration_s / beat_s)
    for k in range(n_beats):
        t0 = k * beat_s
        m = int(0.18 * SR)
        t = np.arange(m, dtype=np.float64) / SR
        freq = 92.0 if k % 4 == 0 else 138.0
        amp = 0.055 if k % 4 == 0 else 0.025
        pulse = np.sin(2.0 * math.pi * freq * t) * np.exp(-t * 22.0) * amp
        _add_stereo(buf, t0, pulse, pulse)

    # 전체 페이드인·페이드아웃
    master_env = _adsr(n, 1.1, 2.0)
    buf[:, 0] *= master_env
    buf[:, 1] *= master_env
    return buf


def _ui_click() -> np.ndarray:
    """부드럽고 정교한 macOS/SaaS 스타일 클릭음(24ms)."""
    m = int(0.026 * SR)
    t = np.arange(m, dtype=np.float64) / SR
    sig = (
        0.65 * np.sin(2.0 * math.pi * 1150.0 * t) * np.exp(-t * 165.0)
        + 0.35 * np.sin(2.0 * math.pi * 2450.0 * t) * np.exp(-t * 240.0)
    )
    return sig * 0.28


def _glide_swell(dur_s: float = 0.95) -> tuple[np.ndarray, np.ndarray]:
    """카메라 글라이드 구간에 맞춘 부드러운 에어리 스웰."""
    m = int(round(dur_s * SR))
    t = np.arange(m, dtype=np.float64) / SR
    env = np.sin(math.pi * t / dur_s) ** 2
    freq = np.linspace(210.0, 340.0, m)
    phase = 2.0 * math.pi * np.cumsum(freq) / SR
    sig = (0.7 * np.sin(phase) + 0.3 * np.sin(phase * 1.5)) * env * 0.085
    # 약간의 좌→우 패닝 움직임
    pan = np.linspace(0.35, 0.65, m)
    return sig * np.sqrt(1.0 - pan), sig * np.sqrt(pan)


def _hero_chime() -> tuple[np.ndarray, np.ndarray]:
    """참가자 동선 추적 시작 시 맑은 2음 하모닉 차임."""
    m = int(0.9 * SR)
    t = np.arange(m, dtype=np.float64) / SR
    n1 = np.sin(2.0 * math.pi * 659.25 * t) * np.exp(-t * 5.2) * 0.14  # E5
    t2 = np.maximum(0.0, t - 0.11)
    n2 = (t >= 0.11) * np.sin(2.0 * math.pi * 987.77 * t2) * np.exp(-t2 * 4.8) * 0.14  # B5
    sig = n1 + n2
    return sig * 0.92, sig


def _write_wav(path: Path, data: np.ndarray) -> None:
    peak = float(np.max(np.abs(data))) or 1.0
    norm = np.clip(data / max(peak, 1.0) * 0.88, -1.0, 1.0)
    pcm = (norm * 32767.0).astype(np.int16)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(pcm.tobytes())


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--cues", required=True, help="render_video.mjs가 만든 cues.json 경로")
    ap.add_argument("--out", required=True, help="출력 오디오 WAV 경로 (-14 LUFS 마스터링)")
    ap.add_argument("--mood", default="saas", choices=["saas", "minimal"], help="오디오 분위기")
    args = ap.parse_args()

    meta = json.loads(Path(args.cues).read_text(encoding="utf-8"))
    duration_s = float(meta["duration"])
    cues = meta.get("cues", [])

    n = int(round(duration_s * SR))
    buf = _synth_pad(duration_s) if args.mood == "saas" else np.zeros((n, 2), dtype=np.float64)

    click_wave = _ui_click()
    chime_l, chime_r = _hero_chime()
    for cue in cues:
        t = float(cue["t"])
        kind = cue.get("kind", "click")
        if kind == "click":
            _add_stereo(buf, t, click_wave, click_wave)
        elif kind == "glide":
            sl, sr = _glide_swell(float(cue.get("duration", 0.95)))
            _add_stereo(buf, t, sl, sr)
        elif kind == "lock":
            _add_stereo(buf, t, chime_l, chime_r)

    out_path = Path(args.out)
    raw_path = out_path.with_suffix(".raw.wav")
    _write_wav(raw_path, buf)

    # ffmpeg loudnorm -14 LUFS 마스터링 (Nyxera Step 9)
    cmd = [
        "ffmpeg",
        "-y",
        "-i",
        str(raw_path),
        "-af",
        "loudnorm=I=-14:TP=-1.5:LRA=11",
        "-ar",
        str(SR),
        "-ac",
        "2",
        str(out_path),
    ]
    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    raw_path.unlink(missing_ok=True)
    print(f"Audio mastered (-14 LUFS): {out_path}")


if __name__ == "__main__":
    main()
