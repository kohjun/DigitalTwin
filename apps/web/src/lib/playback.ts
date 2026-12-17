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
  base_m?: number;
  blocks_walking?: boolean;
  center?: Coord;
  size?: Coord;
  rotation_deg?: number;
  model_preset?: string | null;
  color?: string | null;
  model_asset_id?: string | null;
};

export type SceneStaff = {
  id: string;
  role: string;
  assigned_object?: string | null;
  position: Coord;
};

export type SceneZone = {
  id: string;
  label: string;
  points: Coord[];
};

export type Scene = {
  closed_doors?: import("./api").ClosedDoorPanel[];
  bounds: [number, number, number, number];
  walkable: PolygonData;
  floor_panels?: PolygonData[];
  floor_levels?: ({ id: string; boundary: Coord[]; walkable: boolean } & import("@/components/walkthrough/collision").FloorSurface)[];
  walls: PolygonData[];
  wall_height_m: number;
  fixed: { id: string; polygon: PolygonData; height_m: number }[];
  blocked: PolygonData[];
  objects: SceneObject[];
  queues: { id: string; points: Coord[] }[];
  open_areas: { id: string; polygon: PolygonData }[];
  staff?: SceneStaff[];
  zones?: SceneZone[];
  portals: { id: string; is_entry: boolean; is_exit: boolean; apron: PolygonData }[];
};

export type StationSummary = {
  label: string;
  kind?: string;
  joined: number;
  served: number;
  balks: number;
  queue_peak: number;
  wait_mean_s: number | null;
  wait_max_s: number | null;
  wait_p90_s?: number | null;
  utilization?: number;
};

export type ZoneSummary = {
  label: string;
  area_m2: number;
  from_space?: boolean;
  peak_count: number;
  peak_density_pm2: number;
  peak_time_s: number;
  mean_count?: number;
  crowded_s?: number;
};

export type SummarySeries = {
  origin: string;
  step_s: number;
  entered?: number[];
  queues?: Record<string, number[]>;
  zones?: Record<string, number[]>;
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
  wait_mean_s?: number | null;
  queue_peak_max?: number;
  balks_total?: number;
  entry_wait_mean_s: number | null;
  last_exit_s: number | null;
  stations: Record<string, StationSummary>;
  zones?: Record<string, ZoneSummary>;
  series?: SummarySeries;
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

export type EventInterval = {
  agent: number;
  start_s: number;
  end_s: number;
  state: string;
  partner?: number | null;
  yaw?: number | null;
  seat_id?: string | null;
  solo?: boolean;
};

/** Conversation is independent of posture. Members are zero-based participant indices. */
export type EventChat = {
  members: number[];
  start_s: number;
  end_s: number;
  seated: boolean;
};

export type EventPlayback = {
  start_s: number;
  break_s: number;
  resume_s: number;
  end_s: number;
  intervals: EventInterval[];
  chats?: EventChat[];
};

export type Manifest = {
  event?: EventPlayback;
  conversations?: import("./groupTalk").Conversation[];
  tour_object_ids?: string[];
  density?: DensityMeta | null;
  /** 고화질 Cycles 베이크 번들 슬러그(예: "demo-room"). 있으면 실사 3D 공간 위에 시뮬레이션을 올립니다. */
  bundle_slug?: string | null;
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

export type AgentSample = {
  x: number;
  y: number;
  state: number;
  stateName: string;
  visible: boolean;
  heading: number;
  speedMps: number;
};

export type AgentJourney = {
  past: Coord[];
  future: Coord[];
  visitedStates: Set<string>;
  enterSecond: number | null;
  exitSecond: number | null;
};

/** 10분 단위 궤적 파일을 필요할 때 받아 위치를 보간합니다. */
export class Trajectory {
  private readonly chunks = new Map<number, Chunk>();
  private readonly pending = new Map<number, Promise<void>>();

  constructor(
    private readonly manifest: Manifest,
    private readonly baseUrl: string,
  ) {}

  get durationSeconds(): number {
    return (this.manifest.n_frames - 1) * this.manifest.tick_s;
  }

  private load(index: number): Promise<void> {
    if (index < 0 || index >= this.manifest.chunks.length) return Promise.resolve();
    if (this.chunks.has(index)) return Promise.resolve();
    const existing = this.pending.get(index);
    if (existing) return existing;
    const task = fetch(`${this.baseUrl}/${this.manifest.chunks[index]}`)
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
      .catch((error: unknown) => {
        console.error(error);
      });
    this.pending.set(index, task);
    return task;
  }

  /** 현재 구간과 다음 구간을 미리 받아 둡니다. */
  ensure(seconds: number): void {
    const index = Math.floor(seconds / this.manifest.tick_s / this.manifest.chunk_frames);
    void this.load(index);
    void this.load(index + 1);
  }

  /** 특정 시각(또는 전체 구간)의 청크가 메모리에 준비될 때까지 기다립니다(헤드리스 렌더·경로 추적용). */
  async ensureReady(seconds: number): Promise<void> {
    const index = Math.floor(seconds / this.manifest.tick_s / this.manifest.chunk_frames);
    await Promise.all([this.load(index), this.load(index + 1)]);
  }

  async preloadAll(): Promise<void> {
    await Promise.all(this.manifest.chunks.map((_, i) => this.load(i)));
  }

  private locate(frame: number): { chunk: Chunk; row: number } | null {
    const { chunk_frames: size } = this.manifest;
    const chunk = this.chunks.get(Math.floor(frame / size));
    if (!chunk) return null;
    return { chunk, row: frame % size };
  }

  /** xy에는 미터 단위 위치를, 화면에 없는 참가자에는 NaN을 씁니다. 자료가 아직 없으면 false입니다. */
  sample(seconds: number, xy: Float32Array, states: Uint8Array, headings?: Float32Array, speeds?: Float32Array): boolean {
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
        if (speeds) speeds[i] = 0;
      } else if (bx === none) {
        xy[i * 2] = ax / 100;
        xy[i * 2 + 1] = ay / 100;
        if (speeds) speeds[i] = 0;
      } else {
        const dx = (bx - ax) / 100;
        const dy = (by - ay) / 100;
        xy[i * 2] = ax / 100 + dx * alpha;
        xy[i * 2 + 1] = ay / 100 + dy * alpha;
        const dist = Math.hypot(dx, dy);
        if (speeds) speeds[i] = dist / tick;
        if (headings && dist > 0.04) {
          // 도메인 (dx, dy) → Three.js (dx, -dy). Y축 회전(전방 +Z 기준)으로 방향 계산
          headings[i] = Math.atan2(dx, -dy);
        }
      }
    }
    return true;
  }

  /** 선택한 참가자 한 명의 현재 상태와 위치·방향을 읽습니다. */
  sampleAgent(agentIndex: number, seconds: number): AgentSample | null {
    const { tick_s: tick, n_agents: agents, n_frames: total, null_coord: none, state_names: names } = this.manifest;
    if (agentIndex < 0 || agentIndex >= agents) return null;
    const exact = Math.max(0, Math.min(seconds / tick, total - 1));
    const frame = Math.floor(exact);
    const next = Math.min(frame + 1, total - 1);
    const alpha = exact - frame;
    const a = this.locate(frame);
    const b = this.locate(next) ?? a;
    if (!a || !b) return null;
    const idxA = a.row * agents + agentIndex;
    const idxB = b.row * agents + agentIndex;
    const ax = a.chunk.xy[idxA * 2];
    const ay = a.chunk.xy[idxA * 2 + 1];
    const state = a.chunk.states[idxA];
    const stateName = names[state] ?? "outside";
    if (ax === none) {
      return { x: Number.NaN, y: Number.NaN, state, stateName, visible: false, heading: 0, speedMps: 0 };
    }
    const bx = b.chunk.xy[idxB * 2];
    const by = b.chunk.xy[idxB * 2 + 1];
    const x = bx === none ? ax / 100 : (ax + (bx - ax) * alpha) / 100;
    const y = by === none ? ay / 100 : (ay + (by - ay) * alpha) / 100;
    const dx = bx === none ? 0 : (bx - ax) / 100;
    const dy = by === none ? 0 : (by - ay) / 100;
    const dist = Math.hypot(dx, dy);
    return {
      x,
      y,
      state,
      stateName,
      visible: Boolean(STATE_META[stateName]?.visible),
      heading: dist > 0.04 ? Math.atan2(dx, -dy) : 0,
      speedMps: dist / tick,
    };
  }

  /**
   * 게임형 동선 표시(Nyxera Rule 5)용: 선택 참가자의 과거·미래 실제 이동 경로를 로드된 청크에서 추출합니다.
   * 점 간격이 너무 촘촘하지 않게 0.25m 이상 이동했을 때만 샘플링합니다.
   */
  extractJourney(agentIndex: number, nowSeconds: number, windowPastS = 180, windowFutureS = 180, stepS = 2): AgentJourney {
    const { tick_s: tick, n_agents: agents, n_frames: total, null_coord: none, state_names: names } = this.manifest;
    const past: Coord[] = [];
    const future: Coord[] = [];
    const visitedStates = new Set<string>();
    let enterSecond: number | null = null;
    let exitSecond: number | null = null;
    if (agentIndex < 0 || agentIndex >= agents) return { past, future, visitedStates, enterSecond, exitSecond };

    const nowFrame = Math.floor(Math.max(0, Math.min(nowSeconds / tick, total - 1)));
    const startFrame = Math.max(0, nowFrame - Math.floor(windowPastS / tick));
    const endFrame = Math.min(total - 1, nowFrame + Math.floor(windowFutureS / tick));
    const stride = Math.max(1, Math.round(stepS / tick));

    const pushIfMoved = (list: Coord[], x: number, y: number) => {
      const prev = list[list.length - 1];
      if (!prev || Math.hypot(x - prev[0], y - prev[1]) >= 0.22) list.push([x, y]);
    };

    for (let f = startFrame; f <= endFrame; f += stride) {
      const loc = this.locate(f);
      if (!loc) continue;
      const idx = loc.row * agents + agentIndex;
      const rx = loc.chunk.xy[idx * 2];
      const ry = loc.chunk.xy[idx * 2 + 1];
      const stName = names[loc.chunk.states[idx]] ?? "outside";
      if (f <= nowFrame) {
        visitedStates.add(stName);
        if (enterSecond === null && STATE_META[stName]?.visible) enterSecond = f * tick;
      }
      if (rx === none || !STATE_META[stName]?.visible) {
        if (enterSecond !== null && exitSecond === null && stName === "gone") exitSecond = f * tick;
        continue;
      }
      const x = rx / 100;
      const y = ry / 100;
      if (f <= nowFrame) pushIfMoved(past, x, y);
      else pushIfMoved(future, x, y);
    }
    // 현재 위치로 과거/미래 경로를 정확히 이어줍니다.
    const current = this.sampleAgent(agentIndex, nowSeconds);
    if (current && current.visible && !Number.isNaN(current.x)) {
      past.push([current.x, current.y]);
      future.unshift([current.x, current.y]);
    }
    return { past, future, visitedStates, enterSecond, exitSecond };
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

  cells(frame: number): Uint8Array {
    const { nx, ny } = this.meta;
    return this.data.subarray(frame * nx * ny, (frame + 1) * nx * ny);
  }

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
export const STATE_META: Record<string, { label: string; token: string; visible: boolean; hex: string }> = {
  outside: { label: "입장 전", token: "gray-300", visible: false, hex: "#cbd5e1" },
  walking: { label: "이동 중", token: "brand-600", visible: true, hex: "#2563eb" },
  deciding: { label: "목적지 탐색", token: "brand-700", visible: true, hex: "#1d4ed8" },
  to_service: { label: "시설 접근 중", token: "info-text", visible: true, hex: "#4f46e5" },
  queued: { label: "대기 줄", token: "density-3", visible: true, hex: "#f59e0b" },
  in_service: { label: "체험 · 이용 중", token: "success-text", visible: true, hex: "#0d9488" },
  lingering: { label: "관람 · 체류", token: "gray-500", visible: true, hex: "#64748b" },
  to_seat: { label: "자리로 이동", token: "brand-600", visible: true, hex: "#916237" },
  seated: { label: "착석", token: "brand-700", visible: true, hex: "#50381f" },
  standing: { label: "입석", token: "gray-600", visible: true, hex: "#665d53" },
  circulating: { label: "행사 중 이동", token: "brand-600", visible: true, hex: "#ba8c54" },
  talking: { label: "대화 중", token: "brand-600", visible: true, hex: "#705331" },
  exiting: { label: "퇴장 중", token: "gray-700", visible: true, hex: "#334155" },
  gone: { label: "퇴장 완료", token: "gray-300", visible: false, hex: "#cbd5e1" },
};

export function formatClock(start: string, seconds: number): string {
  const [hours, minutes] = start.split(":").map(Number);
  const total = hours * 3600 + minutes * 60 + Math.floor(seconds);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(Math.floor(total / 3600) % 24)}:${pad(Math.floor(total / 60) % 60)}:${pad(total % 60)}`;
}
