import { DENSITY_OPACITY, tokenRgb } from "@/lib/tokens";
export type Coord = [number, number];

export type PolygonData = {
  exterior: Coord[];
  holes: Coord[][];
};

export type SceneObject = {
  id: string;
  type: string;
  label: string;
  polygon: PolygonData;
  height_m: number;
};

export type Scene = {
  bounds: [number, number, number, number];
  walkable: PolygonData;
  walls: PolygonData[];
  wall_height_m: number;
  fixed: { id: string; polygon: PolygonData; height_m: number }[];
  blocked: PolygonData[];
  objects: SceneObject[];
  queues: { id: string; points: Coord[] }[];
  open_areas: { id: string; polygon: PolygonData }[];
  portals: { id: string; is_entry: boolean; is_exit: boolean; apron: PolygonData }[];
};

export type StationSummary = {
  label: string;
  joined: number;
  served: number;
  balks: number;
  queue_peak: number;
  wait_mean_s: number | null;
  wait_max_s: number | null;
};

export type Summary = {
  participants: number;
  entered: number;
  exited: number;
  abandoned: number;
  stuck: number;
  squeezes: number;
  peak_density_pm2?: number;
  peak_density_time_s?: number | null;
  entry_wait_mean_s: number | null;
  last_exit_s: number | null;
  stations: Record<string, StationSummary>;
};

export type DensityMeta = {
  file: string;
  frames: number;
  ny: number;
  nx: number;
  cell_m: number;
  origin: [number, number];
  frame_s: number;
};

export type Manifest = {
  density?: DensityMeta | null;
  version: number;
  tick_s: number;
  n_agents: number;
  n_frames: number;
  chunk_frames: number;
  chunks: string[];
  null_coord: number;
  clock_start: string;
  state_names: string[];
  scene: Scene;
  summary: Summary;
};

type Chunk = { frames: number; xy: Int16Array; states: Uint8Array };

/** 10분 단위 궤적 파일을 필요할 때 받아 위치를 보간합니다. */
export class Trajectory {
  private readonly chunks = new Map<number, Chunk>();
  private readonly pending = new Set<number>();

  constructor(
    private readonly manifest: Manifest,
    private readonly baseUrl: string,
  ) {}

  get durationSeconds(): number {
    return (this.manifest.n_frames - 1) * this.manifest.tick_s;
  }

  private load(index: number): void {
    if (index < 0 || index >= this.manifest.chunks.length) return;
    if (this.chunks.has(index) || this.pending.has(index)) return;
    this.pending.add(index);
    fetch(`${this.baseUrl}/${this.manifest.chunks[index]}`)
      .then((response) => {
        if (!response.ok) throw new Error(`궤적 파일 응답 ${response.status}`);
        return response.arrayBuffer();
      })
      .then((buffer) => {
        const agents = this.manifest.n_agents;
        const frames = buffer.byteLength / (agents * 5);
        this.chunks.set(index, {
          frames,
          xy: new Int16Array(buffer, 0, frames * agents * 2),
          states: new Uint8Array(buffer, frames * agents * 4, frames * agents),
        });
        this.pending.delete(index);
      })
      // 실패한 구간은 pending에 남겨 매 프레임 다시 요청하지 않게 합니다.
      .catch((error: unknown) => console.error(error));
  }

  /** 현재 구간과 다음 구간을 미리 받아 둡니다. */
  ensure(seconds: number): void {
    const index = Math.floor(seconds / this.manifest.tick_s / this.manifest.chunk_frames);
    this.load(index);
    this.load(index + 1);
  }

  private locate(frame: number): { chunk: Chunk; row: number } | null {
    const { chunk_frames: size } = this.manifest;
    const chunk = this.chunks.get(Math.floor(frame / size));
    if (!chunk) return null;
    return { chunk, row: frame % size };
  }

  /** xy에는 미터 단위 위치를, 화면에 없는 참가자에는 NaN을 씁니다. 자료가 아직 없으면 false입니다. */
  sample(seconds: number, xy: Float32Array, states: Uint8Array): boolean {
    const { tick_s: tick, n_agents: agents, n_frames: total, null_coord: none } = this.manifest;
    const exact = Math.max(0, Math.min(seconds / tick, total - 1));
    const frame = Math.floor(exact);
    const next = Math.min(frame + 1, total - 1);
    const alpha = exact - frame;
    const a = this.locate(frame);
    const b = this.locate(next) ?? a;
    if (!a || !b) return false;

    const offsetA = a.row * agents;
    const offsetB = b.row * agents;
    for (let i = 0; i < agents; i += 1) {
      const ax = a.chunk.xy[(offsetA + i) * 2];
      const ay = a.chunk.xy[(offsetA + i) * 2 + 1];
      const bx = b.chunk.xy[(offsetB + i) * 2];
      const by = b.chunk.xy[(offsetB + i) * 2 + 1];
      states[i] = a.chunk.states[offsetA + i];
      if (ax === none) {
        xy[i * 2] = Number.NaN;
        xy[i * 2 + 1] = Number.NaN;
      } else if (bx === none) {
        xy[i * 2] = ax / 100;
        xy[i * 2 + 1] = ay / 100;
      } else {
        xy[i * 2] = (ax + (bx - ax) * alpha) / 100;
        xy[i * 2 + 1] = (ay + (by - ay) * alpha) / 100;
      }
    }
    return true;
  }
}

/** 혼잡 등급 기본값(명/㎡). 설정 가능한 초기값이며 안전 기준이 아닙니다. 색은 토큰 density-1…5입니다. */
export const DENSITY_BANDS: { upTo: number; label: string; token: string }[] = [
  { upTo: 0.5, label: "여유", token: "density-1" },
  { upTo: 1, label: "보통", token: "density-2" },
  { upTo: 2, label: "혼잡", token: "density-3" },
  { upTo: 4, label: "매우 혼잡", token: "density-4" },
  { upTo: Number.POSITIVE_INFINITY, label: "위험", token: "density-5" },
];

const MIN_VISIBLE_DENSITY = 0.1;

/** 30초 단위 밀도 격자를 시각화용 색으로 바꿉니다. 값은 셀당 1바이트(0.1명/㎡)입니다. */
export class DensityField {
  private readonly palette = new Uint8Array(256 * 4);

  constructor(
    readonly meta: DensityMeta,
    private readonly data: Uint8Array,
  ) {
    const colors = DENSITY_BANDS.map((band) => tokenRgb(band.token));
    for (let value = 0; value < 256; value += 1) {
      const density = value / 10;
      const index = Math.max(0, DENSITY_BANDS.findIndex((b) => density < b.upTo));
      const alpha = density < MIN_VISIBLE_DENSITY ? 0 : Math.round(DENSITY_OPACITY[index] * 255);
      this.palette.set([...colors[index], alpha], value * 4);
    }
  }

  /** 한 프레임의 셀 값(0.1명/㎡ 단위). 아래쪽(y 작은 쪽) 행부터 나옵니다. */
  cells(frame: number): Uint8Array {
    const { nx, ny } = this.meta;
    return this.data.subarray(frame * nx * ny, (frame + 1) * nx * ny);
  }

  /** 한 프레임에서 가장 높은 밀도(명/㎡). 재생 화면의 "지금 최고 등급" 표시에 씁니다. */
  frameMax(frame: number): number {
    const { nx, ny } = this.meta;
    const offset = frame * nx * ny;
    let top = 0;
    for (let i = 0; i < nx * ny; i += 1) top = Math.max(top, this.data[offset + i]);
    return top / 10;
  }

  frameIndex(seconds: number): number {
    return Math.max(0, Math.min(this.meta.frames - 1, Math.floor(seconds / this.meta.frame_s)));
  }

  paint(frame: number, target: Uint8Array): void {
    const { nx, ny } = this.meta;
    const offset = frame * nx * ny;
    for (let i = 0; i < nx * ny; i += 1) {
      const color = this.data[offset + i] * 4;
      target[i * 4] = this.palette[color];
      target[i * 4 + 1] = this.palette[color + 1];
      target[i * 4 + 2] = this.palette[color + 2];
      target[i * 4 + 3] = this.palette[color + 3];
    }
  }
}

/** 상태별 사람 색. 시안의 상태별 인원 패널과 같은 토큰을 씁니다. */
export const STATE_META: Record<string, { label: string; token: string; visible: boolean }> = {
  outside: { label: "입장 전", token: "gray-300", visible: false },
  walking: { label: "이동 중", token: "brand-600", visible: true },
  deciding: { label: "다음 목적지 고르는 중", token: "brand-700", visible: true },
  to_service: { label: "이용 위치로 이동", token: "info-text", visible: true },
  queued: { label: "줄 서는 중", token: "density-3", visible: true },
  in_service: { label: "서비스 받는 중", token: "success-text", visible: true },
  lingering: { label: "관람·체류", token: "gray-500", visible: true },
  exiting: { label: "퇴장 중", token: "gray-700", visible: true },
  gone: { label: "퇴장 완료", token: "gray-300", visible: false },
};

export function formatClock(start: string, seconds: number): string {
  const [hours, minutes] = start.split(":").map(Number);
  const total = hours * 3600 + minutes * 60 + Math.floor(seconds);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(Math.floor(total / 3600) % 24)}:${pad(Math.floor(total / 60) % 60)}:${pad(total % 60)}`;
}
