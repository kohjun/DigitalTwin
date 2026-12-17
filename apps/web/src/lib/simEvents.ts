/**
 * 실제 JuPedSim 궤적·시설 좌표·상태 데이터를 해석해
 * 참가자별 구체 행위(action), 진행률(0~1), 소지품(holding_item),
 * 그리고 행사 전체 타임라인 이벤트 피드(timeline_events[])를 결정론적으로 산출합니다.
 *
 * - 가짜 랜덤이 아니라 실제 (x, y) 위치·시설 근접도·체류 시간·대기열 길이·밀도 피크에서 도출됩니다.
 * - 시간 t만 주어지면 어느 프레임으로 점프해도 동일한 결과를 냅니다.
 */

import { formatClock, STATE_META } from "@/lib/playback";
import { GroupTalkIndex } from "./groupTalk";
import type { Coord, EventChat, Manifest, SceneObject, Trajectory } from "@/lib/playback";
import { indexEventActivities } from "./eventScenes";

export type AgentAction =
  | "seated" | "standing" | "to_seat" | "circulating" | "talking"
  | "outside"
  | "walking"
  | "checkin_scan"
  | "order_wait"
  | "pickup_drink"
  | "carrying_drink"
  | "seated_talk"
  | "group_talk"
  | "watch_dj"
  | "photo_pose"
  | "play_game"
  | "exiting"
  | "gone";

export type HoldingItem = "none" | "wristband" | "drink" | "plate";

export type StationRole = "reception" | "bar" | "stage" | "photo" | "game" | "table" | "lounge" | "other";

export interface StationMeta {
  id: string;
  label: string;
  role: StationRole;
  center: Coord;
  size: Coord;
  rotationDeg: number;
  heightM: number;
  obj: SceneObject;
}

export interface AgentLiveState {
  index: number;
  chat?: EventChat;
  x: number;
  y: number;
  visible: boolean;
  heading: number;
  speedMps: number;
  rawState: string;
  action: AgentAction;
  actionLabel: string;
  /** 현재 작업 진행률 0.0 ~ 1.0 */
  progress: number;
  holdingItem: HoldingItem;
  stationId: string | null;
  stationLabel: string | null;
  nextStationLabel: string | null;
  /** 누적 대기 시간(초) 추정 */
  waitAccumS: number;
  /** 착석 시 테이블/라운지 기준 의자 슬롯 좌표 (도메인 x, y, 바라보는 yaw) */
  seatPose: { x: number; y: number; yaw: number } | null;
}

export interface StationLiveActivity {
  id: string;
  role: StationRole;
  label: string;
  activeCount: number;
  queuedCount: number;
  /** 0~1 진행률(가장 활발히 처리 중인 참가자 기준) */
  progress: number;
  /** 짧은 공간 내 작업 태그 (예: "QR 체크인", "음료 제조", "DJ 세션 LIVE", "촬영 중") */
  tag: string | null;
  /** 병목/경고 상태 */
  alert: boolean;
  /** 포토존 플래시 트리거 세기 0~1 */
  flashIntensity: number;
  /** 테이블·바 위에 놓인 음료 컵 개수 */
  placedDrinks: number;
}

export interface TimelineEvent {
  id: string;
  timeS: number;
  clock: string;
  kind: "checkin" | "bottleneck" | "program" | "photo" | "peak" | "tip";
  severity: "info" | "warn" | "live";
  title: string;
  detail: string;
  stationId?: string;
}

export const ACTION_LABEL: Record<AgentAction, string> = {
  to_seat: STATE_META.to_seat.label,
  seated: STATE_META.seated.label,
  standing: STATE_META.standing.label,
  circulating: STATE_META.circulating.label,
  talking: STATE_META.talking.label,
  outside: "입장 대기",
  walking: "공간 이동 중",
  checkin_scan: "QR 체크인 스캔",
  order_wait: "주문·이용 대기",
  pickup_drink: "음료 수령 중",
  carrying_drink: "음료 들고 이동",
  seated_talk: "착석 · 대화 중",
  group_talk: "일행과 대화 중",
  watch_dj: "DJ 무대 호응 중",
  photo_pose: "포토존 촬영 중",
  play_game: "게임 체험 중",
  exiting: "퇴장 중",
  gone: "퇴장 완료",
};

export const HOLDING_LABEL: Record<HoldingItem, string> = {
  none: "없음",
  wristband: "입장 팔찌",
  drink: "음료 컵",
  plate: "핑거푸드",
};

export function classifyStation(obj: SceneObject): StationRole {
  const id = obj.id.toLowerCase();
  const label = obj.label.toLowerCase();
  const preset = (obj.model_preset ?? "").toLowerCase();
  if (obj.type === "reception" || obj.type === "gate" || label.includes("접수")) return "reception";
  if (obj.type === "food" || label.includes("바") || label.includes("케이터링") || label.includes("음료")) return "bar";
  if (obj.type === "stage" || preset === "dj_booth" || label.includes("무대") || label.includes("dj")) return "stage";
  if (obj.type === "photo_zone" || label.includes("포토")) return "photo";
  if (preset === "table_poker" || preset === "arcade_machine" || label.includes("홀덤") || label.includes("아케이드") || label.includes("게임") || label.includes("다트")) return "game";
  if (obj.type === "rest_area" || label.includes("라운지") || label.includes("휴게")) return "lounge";
  if (obj.type === "table" || label.includes("테이블")) return "table";
  return "other";
}

export function extractStations(manifest: Manifest): StationMeta[] {
  return manifest.scene.objects.map((obj) => {
    let center: Coord;
    let size: Coord;
    if (obj.center && obj.size) {
      center = obj.center;
      size = obj.size;
    } else {
      const pts = obj.polygon.exterior;
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);
      center = [(minX + maxX) / 2, (minY + maxY) / 2];
      size = [Math.max(0.4, maxX - minX), Math.max(0.4, maxY - minY)];
    }
    return {
      id: obj.id,
      label: obj.label,
      role: classifyStation(obj),
      center,
      size,
      rotationDeg: obj.rotation_deg ?? 0,
      heightM: obj.height_m,
      obj,
    };
  });
}

/** 테이블·라운지·홀덤 테이블 주변의 실제 착석 슬롯(의자 좌표와 바라보는 각도)을 계산합니다. */
export function seatSlotsForStation(st: StationMeta): { x: number; y: number; yaw: number }[] {
  const [cx, cy] = st.center;
  const [w, d] = st.size;
  const rad = (st.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const toWorld = (lx: number, ly: number, localYaw: number) => ({
    x: cx + lx * cos - ly * sin,
    y: cy + lx * sin + ly * cos,
    yaw: localYaw + rad,
  });

  if (st.role === "table") {
    const perSide = Math.max(2, Math.min(3, Math.round(w / 0.72)));
    const slots: { x: number; y: number; yaw: number }[] = [];
    const offset = d / 2 + 0.36;
    for (let i = 0; i < perSide; i++) {
      const lx = perSide === 1 ? 0 : -w * 0.34 + (w * 0.68 * i) / (perSide - 1);
      // 위/아래 양쪽에 마주 보고 착석 (Three.js +Z가 -Y 방향)
      slots.push(toWorld(lx, offset, 0));
      slots.push(toWorld(lx, -offset, Math.PI));
    }
    return slots;
  }
  if (st.role === "lounge") {
    return [
      toWorld(-w * 0.25, d * 0.3, 0),
      toWorld(w * 0.25, d * 0.3, 0),
      toWorld(-w * 0.25, -d * 0.3, Math.PI),
      toWorld(w * 0.25, -d * 0.3, Math.PI),
      toWorld(-w * 0.36, 0, Math.PI / 2),
      toWorld(w * 0.36, 0, -Math.PI / 2),
    ];
  }
  if (st.role === "game" && (st.obj.model_preset === "table_poker" || st.label.includes("홀덤"))) {
    const slots: { x: number; y: number; yaw: number }[] = [];
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI * 2) / 6;
      const lx = Math.cos(a) * (w * 0.5 + 0.35);
      const ly = Math.sin(a) * (d * 0.5 + 0.35);
      // 테이블 중심을 바라봄
      slots.push(toWorld(lx, ly, Math.atan2(-lx, ly)));
    }
    return slots;
  }
  return [];
}

/**
 * 전체 궤적을 1회 가볍게 스캔해:
 * - 각 참가자가 언제 체크인·바 수령을 마쳤는지(소지품 상태)
 * - 각 참가자의 누적 대기 시간 및 다음 방문 시설
 * - 행사 전체 타임라인 이벤트(timeline_events[])
 * 를 미리 인덱싱합니다(60명·6,600프레임 기준 < 15ms).
 */
export class EventBehaviorIndex {
  private readonly talks: GroupTalkIndex;
  private readonly activities: ReturnType<typeof indexEventActivities>;
  readonly stations: StationMeta[];
  readonly seatSlots = new Map<string, { x: number; y: number; yaw: number }[]>();
  readonly timelineEvents: TimelineEvent[] = [];
  readonly djSessionStartS: number;
  readonly djSessionEndS: number;
  /** 참가자별 체크인 완료 시각(s) 및 음료 수령 시각(s) */
  private readonly checkinAt: Float32Array;
  private readonly drinkPickupAt: Float32Array;
  private readonly waitBySample: Float32Array;
  private readonly sampleStepS = 10;
  private readonly sampleCols: number;
  private readonly xyBuf: Float32Array;
  private readonly stBuf: Uint8Array;

  constructor(
    readonly manifest: Manifest,
    readonly trajectory: Trajectory,
  ) {
    this.stations = extractStations(manifest);
    this.talks = new GroupTalkIndex(manifest.conversations);
    this.activities = indexEventActivities(manifest.event);
    for (const st of this.stations) {
      const slots = seatSlotsForStation(st);
      if (slots.length) this.seatSlots.set(st.id, slots);
    }

    const n = manifest.n_agents;
    const dur = Math.max(1, trajectory.durationSeconds);
    this.checkinAt = new Float32Array(n).fill(Number.POSITIVE_INFINITY);
    this.drinkPickupAt = new Float32Array(n).fill(Number.POSITIVE_INFINITY);
    this.sampleCols = Math.ceil(dur / this.sampleStepS) + 2;
    this.waitBySample = new Float32Array(n * this.sampleCols);
    this.xyBuf = new Float32Array(n * 2);
    this.stBuf = new Uint8Array(n);

    const rec = this.stations.find((s) => s.role === "reception");
    const venues = manifest.event ? [] : this.stations;
    const bar = venues.find((s) => s.role === "bar");
    const stage = venues.find((s) => s.role === "stage");
    const photo = venues.find((s) => s.role === "photo");

    const qIdx = manifest.state_names.indexOf("queued");
    const svcIdx = manifest.state_names.indexOf("in_service");
    const lingIdx = manifest.state_names.indexOf("lingering");

    let firstCheckinS: number | null = null;
    let firstBarBottleneckS: number | null = null;
    let barPeakSeen = 0;
    let djStartS: number | null = null;
    let djEndS = dur * 0.85;
    let djPeakSeen = 0;
    let photoEventCount = 0;
    let lastPhotoS = -999;
    let recTipEmitted = false;
    const recSeen = new Set<number>();

    const near = (x: number, y: number, st: StationMeta | undefined, radius: number) =>
      Boolean(st && Math.hypot(x - st.center[0], y - st.center[1]) <= radius);

    // 5초 간격 스캔으로 전 에이전트 히스토리 및 전역 타임라인 이벤트 자동 도출
    const scanStep = 5;
    const accWait = new Float32Array(n);
    for (let t = 0; t <= dur; t += scanStep) {
      if (!trajectory.sample(t, this.xyBuf, this.stBuf)) continue;
      let barQueued = 0;
      let stageAudience = 0;
      let photoActive = 0;
      const col = Math.min(this.sampleCols - 1, Math.floor(t / this.sampleStepS));

      for (let i = 0; i < n; i++) {
        const x = this.xyBuf[i * 2];
        const y = this.xyBuf[i * 2 + 1];
        const s = this.stBuf[i];
        if (s === qIdx) accWait[i] += scanStep;
        this.waitBySample[i * this.sampleCols + col] = accWait[i];
        if (Number.isNaN(x)) continue;

        if (rec && near(x, y, rec, Math.max(rec.size[0], rec.size[1]) * 0.85 + 1.4)) {
          if (s === svcIdx || s === qIdx) {
            recSeen.add(i);
            if (this.checkinAt[i] === Number.POSITIVE_INFINITY) this.checkinAt[i] = t;
            if (firstCheckinS === null) firstCheckinS = t;
          }
        }
        if (bar && near(x, y, bar, Math.max(bar.size[0], bar.size[1]) * 0.9 + 2.1)) {
          if (s === qIdx) barQueued += 1;
          if (s === svcIdx && this.drinkPickupAt[i] === Number.POSITIVE_INFINITY) {
            this.drinkPickupAt[i] = t + 8;
          }
        }
        if (stage && near(x, y, stage, Math.max(stage.size[0], stage.size[1]) * 0.9 + 3.4)) {
          if (s === svcIdx || s === lingIdx) stageAudience += 1;
        }
        if (photo && near(x, y, photo, Math.max(photo.size[0], photo.size[1]) * 0.85 + 1.6)) {
          if (s === svcIdx) photoActive += 1;
        }
      }

      if (rec && !recTipEmitted && recSeen.size >= Math.max(12, Math.round(n * 0.35))) {
        recTipEmitted = true;
        this.timelineEvents.push({
          id: `ev_rec_peak_${t}`,
          timeS: t,
          clock: formatClock(manifest.clock_start, t).slice(0, 5),
          kind: "tip",
          severity: "info",
          title: `${rec.label} 입장 러시 (${recSeen.size}명 체크인)`,
          detail: manifest.event ? "접수를 마친 참가자는 행사장 안의 자리로 이동합니다." : "QR 체크인이 원활히 처리되며 홀·라운지로 인원이 분산되고 있습니다.",
          stationId: rec.id,
        });
      }

      if (bar && barQueued >= 3 && firstBarBottleneckS === null) {
        firstBarBottleneckS = t;
        barPeakSeen = barQueued;
        this.timelineEvents.push({
          id: `ev_bar_q_${t}`,
          timeS: t,
          clock: formatClock(manifest.clock_start, t).slice(0, 5),
          kind: "bottleneck",
          severity: "warn",
          title: `[병목 경고] ${bar.label} 대기열 ${barQueued}명 형성`,
          detail: "음료 주문이 몰리고 있습니다. 사전 제조 음료 배치 또는 보조 바텐더 투입을 권장합니다.",
          stationId: bar.id,
        });
      } else if (bar && barQueued > barPeakSeen + 1) {
        barPeakSeen = barQueued;
      }

      if (stage && stageAudience >= 4 && djStartS === null) {
        djStartS = t;
        djPeakSeen = stageAudience;
        this.timelineEvents.push({
          id: `ev_dj_start_${t}`,
          timeS: t,
          clock: formatClock(manifest.clock_start, t).slice(0, 5),
          kind: "program",
          severity: "live",
          title: `[프로그램 전환] ${stage.label} 라이브 세션 시작`,
          detail: `홀·라운지에서 관객이 무대 앞으로 집결하고 있습니다(현재 ${stageAudience}명 호응 중).`,
          stationId: stage.id,
        });
      } else if (stage && stageAudience > djPeakSeen) {
        djPeakSeen = stageAudience;
        djEndS = Math.min(dur, t + 900);
      }

      if (photo && photoActive >= 1 && photoEventCount < 3 && t - lastPhotoS >= 240) {
        photoEventCount += 1;
        lastPhotoS = t;
        this.timelineEvents.push({
          id: `ev_photo_${t}`,
          timeS: t,
          clock: formatClock(manifest.clock_start, t).slice(0, 5),
          kind: "photo",
          severity: "info",
          title: `[포토존] ${photo.label} 기념 촬영 진행`,
          detail: "조명 플래시와 함께 참가자 촬영이 진행 중입니다.",
          stationId: photo.id,
        });
      }
    }

    if (rec && firstCheckinS !== null) {
      this.timelineEvents.push({
        id: `ev_open_${firstCheckinS}`,
        timeS: Math.max(0, firstCheckinS - 10),
        clock: formatClock(manifest.clock_start, Math.max(0, firstCheckinS - 10)).slice(0, 5),
        kind: "checkin",
        severity: "live",
        title: manifest.event ? "입장 및 접수 시작" : `게이트 오픈 · ${rec.label} QR 체크인 개시`,
        detail: `참가자 ${manifest.summary.participants}명 입장이 시작되었습니다.`,
        stationId: rec.id,
      });
    }

    if (manifest.summary.peak_density_time_s != null && manifest.summary.peak_density_pm2) {
      const pt = manifest.summary.peak_density_time_s;
      this.timelineEvents.push({
        id: `ev_peak_${Math.round(pt)}`,
        timeS: pt,
        clock: formatClock(manifest.clock_start, pt).slice(0, 5),
        kind: "peak",
        severity: manifest.summary.peak_density_pm2 >= 2.0 ? "warn" : "info",
        title: `[혼잡 피크] 공간 최대 밀도 ${manifest.summary.peak_density_pm2.toFixed(2)}명/㎡ 도달`,
        detail: manifest.event ? "착석한 인원을 제외한 보행 밀도가 가장 높은 시점입니다." : "주요 통로와 바·무대 인접 구역의 체류 밀도가 가장 높은 시점입니다.",
        stationId: bar?.id ?? stage?.id,
      });
    }

    this.timelineEvents.sort((a, b) => a.timeS - b.timeS);
    this.djSessionStartS = djStartS ?? Math.round(dur * 0.2);
    this.djSessionEndS = djEndS;
  }

  /** 주어진 시각 t에서 가장 가까운 시설을 찾습니다. */
  nearestStation(x: number, y: number, maxDist = 3.2): StationMeta | null {
    let best: StationMeta | null = null;
    let bestD = maxDist;
    for (const st of this.stations) {
      const half = Math.max(st.size[0], st.size[1]) * 0.5;
      const d = Math.max(0, Math.hypot(x - st.center[0], y - st.center[1]) - half);
      if (d < bestD) {
        bestD = d;
        best = st;
      }
    }
    return best;
  }

  /**
   * 한 프레임의 전체 참가자(AgentLiveState[])와 시설별 실시간 활동(StationLiveActivity[])을 계산합니다.
   */
  evaluateFrame(
    seconds: number,
    xy: Float32Array,
    states: Uint8Array,
    headings: Float32Array,
    speeds: Float32Array,
  ): { agents: AgentLiveState[]; stations: Map<string, StationLiveActivity>; djActive: boolean } {
    const n = this.manifest.n_agents;
    const names = this.manifest.state_names;
    const talk = this.talks.at(seconds, xy, states, names.indexOf("lingering"));
    const col = Math.min(this.sampleCols - 1, Math.floor(seconds / this.sampleStepS));

    const stationActs = new Map<string, StationLiveActivity>();
    for (const st of this.stations) {
      stationActs.set(st.id, {
        id: st.id,
        role: st.role,
        label: st.label,
        activeCount: 0,
        queuedCount: 0,
        progress: 0,
        tag: null,
        alert: false,
        flashIntensity: 0,
        placedDrinks: 0,
      });
    }

    // 테이블·라운지·홀덤룸 좌석 슬롯 배정 추적(같은 의자에 두 명이 겹쳐 앉지 않게)
    const usedSeats = new Map<string, number>();
    const agents: AgentLiveState[] = new Array(n);

    for (let i = 0; i < n; i++) {
      const rawState = names[states[i]] ?? "outside";
      const x = xy[i * 2];
      const y = xy[i * 2 + 1];
      const visible = rawState !== "outside" && rawState !== "gone" && !Number.isNaN(x);
      const conversation = talk.get(i);
      const chat = visible && (rawState === "talking" || rawState === "seated")
        ? this.activities.chatAt(i, seconds) : undefined;
      const solo = rawState === "circulating" && this.activities.soloAt(i, seconds);
      const heading = conversation?.heading ?? (headings[i] || 0);
      const speedMps = speeds[i] || 0;
      const waitAccumS = this.waitBySample[i * this.sampleCols + col] || 0;

      let holdingItem: HoldingItem = "none";
      if (seconds >= this.drinkPickupAt[i]) holdingItem = "drink";
      else if (seconds >= this.checkinAt[i]) holdingItem = "wristband";

      let action: AgentAction = "outside";
      let progress = 0;
      let station: StationMeta | null = null;
      let seatPose: { x: number; y: number; yaw: number } | null = null;

      if (!visible) {
        action = rawState === "gone" ? "gone" : "outside";
      } else if (rawState === "exiting") {
        action = "exiting";
      } else if (rawState === "seated" || rawState === "standing" || rawState === "to_seat"
          || rawState === "circulating" || rawState === "talking") {
        // Explicit event actions outrank proximity guesses (e.g. someone seated near check-in).
        action = rawState;
        if (chat) progress = Math.max(0, Math.min(1, (seconds - chat.start_s) / (chat.end_s - chat.start_s)));
      } else if (conversation) {
        action = "group_talk";
        progress = conversation.progress;
      } else {
        station = this.nearestStation(x, y, rawState === "queued" ? 4.2 : 2.9);
        const stAct = station ? stationActs.get(station.id) : undefined;
        // 0..1 결정론적 작업 사이클 진행률
        const cycle = (periodS: number) => ((seconds + i * 3.7) % periodS) / periodS;

        if (rawState === "queued") {
          action = "order_wait";
          progress = cycle(18);
          if (stAct) {
            stAct.queuedCount += 1;
            stAct.progress = Math.max(stAct.progress, progress);
          }
        } else if (rawState === "in_service" || rawState === "lingering") {
          if (station?.role === "reception") {
            action = "checkin_scan";
            progress = cycle(7);
          } else if (station?.role === "bar") {
            action = "pickup_drink";
            progress = cycle(10);
            holdingItem = progress > 0.55 ? "drink" : holdingItem;
          } else if (station?.role === "stage") {
            action = "watch_dj";
            progress = cycle(12);
          } else if (station?.role === "photo") {
            action = "photo_pose";
            progress = cycle(9);
            if (stAct) {
              // 진행률 0.62~0.76 구간에서 순간 카메라 플래시 발광!
              const dFlash = Math.abs(progress - 0.68);
              if (dFlash < 0.08) {
                stAct.flashIntensity = Math.max(stAct.flashIntensity, 1 - dFlash / 0.08);
              }
            }
          } else if (station?.role === "game") {
            action = "play_game";
            progress = cycle(15);
            const slots = this.seatSlots.get(station.id);
            if (slots && slots.length) {
              const idx = usedSeats.get(station.id) ?? 0;
              if (idx < slots.length) {
                seatPose = slots[idx];
                usedSeats.set(station.id, idx + 1);
                action = "seated_talk";
              }
            }
          } else if (station?.role === "table" || station?.role === "lounge") {
            action = "seated_talk";
            progress = cycle(20);
            const slots = this.seatSlots.get(station.id);
            if (slots && slots.length) {
              const idx = usedSeats.get(station.id) ?? 0;
              if (idx < slots.length) {
                seatPose = slots[idx];
                usedSeats.set(station.id, idx + 1);
              }
            }
            if (stAct && holdingItem === "drink") {
              stAct.placedDrinks += 1;
            }
          } else {
            // 인근에 파티 테이블이 있으면 자연스럽게 착석·대화 연출
            const nearbyTable = this.stations.find(
              (s) => (s.role === "table" || s.role === "lounge") && Math.hypot(x - s.center[0], y - s.center[1]) < 2.2,
            );
            if (nearbyTable) {
              station = nearbyTable;
              action = "seated_talk";
              progress = cycle(20);
              const slots = this.seatSlots.get(nearbyTable.id);
              const tAct = stationActs.get(nearbyTable.id);
              if (slots && slots.length) {
                const idx = usedSeats.get(nearbyTable.id) ?? 0;
                if (idx < slots.length) {
                  seatPose = slots[idx];
                  usedSeats.set(nearbyTable.id, idx + 1);
                }
              }
              if (tAct) {
                tAct.activeCount += 1;
                if (holdingItem === "drink") tAct.placedDrinks += 1;
              }
            } else {
              action = holdingItem === "drink" ? "carrying_drink" : "walking";
            }
          }

          if (stAct && action !== "walking" && action !== "carrying_drink") {
            stAct.activeCount += 1;
            stAct.progress = Math.max(stAct.progress, progress);
          }
        } else {
          // walking / deciding / to_service
          action = holdingItem === "drink" ? "carrying_drink" : "walking";
        }
      }

      agents[i] = {
        index: i,
        x,
        y,
        visible,
        heading,
        speedMps,
        rawState,
        action,
        chat,
        actionLabel: chat ? `${chat.seated ? "착석 대화" : "대화"} 중 · ${chat.members.length}명`
          : solo ? "혼자 걷는 중" : ACTION_LABEL[action],
        progress,
        holdingItem,
        stationId: station?.id ?? null,
        stationLabel: station?.label ?? null,
        nextStationLabel: this.manifest.event ? null : conversation ? "일행 모임 지점" :
          action === "order_wait" || action === "pickup_drink"
            ? "파티 테이블 / 라운지"
            : action === "checkin_scan"
              ? "메인 홀 · 바"
              : station?.label ?? "행사장 탐색",
        waitAccumS,
        seatPose,
      };
    }

    let djActive = false;
    for (const act of stationActs.values()) {
      if (act.role === "reception" && (act.activeCount > 0 || act.queuedCount > 0)) {
        act.tag = `QR 체크인 ${Math.round(act.progress * 100)}%`;
        act.alert = act.queuedCount >= 4;
      } else if (act.role === "bar") {
        if (act.queuedCount >= 3) {
          act.tag = `대기 과다 · ${act.queuedCount}명`;
          act.alert = true;
        } else if (act.activeCount > 0 || act.queuedCount > 0) {
          act.tag = `음료 제조 ${Math.round(act.progress * 100)}%`;
        }
      } else if (act.role === "stage") {
        if (act.activeCount >= 2 || (seconds >= this.djSessionStartS && seconds <= this.djSessionEndS)) {
          djActive = true;
          act.tag = `DJ 세션 LIVE · ${act.activeCount}명`;
        }
      } else if (act.role === "photo" && (act.activeCount > 0 || act.flashIntensity > 0)) {
        act.tag = act.flashIntensity > 0.2 ? "찰칵! 촬영 완료" : `촬영 중 ${Math.round(act.progress * 100)}%`;
      } else if (act.role === "game" && act.activeCount > 0) {
        act.tag = `체험 중 · ${act.activeCount}명`;
      } else if ((act.role === "table" || act.role === "lounge") && act.activeCount >= 2) {
        act.tag = `착석 · 대화 ${act.activeCount}명`;
      }
    }

    return { agents, stations: stationActs, djActive };
  }
}
