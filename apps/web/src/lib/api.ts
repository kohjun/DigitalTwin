import type { components } from "@edt/api-types";

type Schemas = components["schemas"];

export type VenueOut = Schemas["VenueOut"];
export type VenueCreate = Schemas["VenueCreate"];
export type VersionOut = Schemas["VersionOut"];
export type AssetOut = Schemas["AssetOut"];
export type ReportOut = Schemas["ReportOut"];
export type CompileOut = Schemas["CompileOut"];
export type DxfPreview = Schemas["DxfPreview"];
export type Geometry = Schemas["VenueGeometry"];
export type Floor = Schemas["Floor"];
export type Space = Schemas["Space"];
export type Opening = Schemas["Opening"];
export type Column = Schemas["Column"];
export type FixedObject = Schemas["FixedObject"];
export type FloorZone = Schemas["FloorZone"];
export type NoGoZone = Schemas["NoGoZone"];
export type SafetyAsset = Schemas["SafetyAsset"];
export type RectFootprint = Schemas["RectFootprint"];
export type EditorState = Schemas["EditorState"];
export type Measurement = Schemas["MeasurementInput"];
export type Point = [number, number];
export type EventOut = Schemas["EventOut"];
export type EventCreate = Schemas["EventCreate"];
export type LayoutBrief = Schemas["LayoutBrief"];
export type LayoutContext = Schemas["LayoutContext"];
export type LayoutOut = Schemas["LayoutOut"];
export type LayoutDoc = Schemas["LayoutDoc"];
export type StudioOut = Schemas["StudioOut"];
export type WalkthroughOut = Schemas["WalkthroughOut"];
export type LayoutObject = Schemas["LayoutObject"];
export type Zone = Schemas["Zone"];
export type LayoutReport = Schemas["LayoutReport"];
export type LayoutCommand = Schemas["CommandBatch"]["commands"][number];
export type DemandOut = Schemas["DemandOut"];
export type DemandPlan = Schemas["DemandPlan"];
export type BatchOut = Schemas["BatchOut"];
export type BatchBrief = Schemas["BatchBrief"];
export type ComparisonOut = Schemas["ComparisonOut"];
export type PrecheckReport = Schemas["PrecheckReport"];
export type ScenarioIn = Schemas["ScenarioIn"];
export type Observation = Schemas["Observation"];
export type ActualsOut = Schemas["ActualsOut"];
export type PredictionOut = Schemas["PredictionOut"];
export type PredictionReportOut = Schemas["PredictionReportOut"];
export type ValidationReport = Schemas["ValidationReport"];
export type BehaviorModelOut = Schemas["BehaviorModelOut"];
export type AgentStatus = Schemas["AgentStatus"];
export type AgentSession = Schemas["SessionOut"];
export type AgentTurn = Schemas["TurnRecord"];
export type AgentProposal = Schemas["ProposalOut"];
export type AgentApproveOut = Schemas["ApproveOut"];

const BASE = "/api/v1";
// 큰 파일은 웹 서버 프록시를 거치면 끊기므로 API 서버로 바로 올립니다.
const UPLOAD_BASE = `${process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:4320"}/v1`;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit, base = BASE): Promise<T> {
  const response = await fetch(`${base}${path}`, init);
  if (!response.ok) {
    let message = `요청을 처리하지 못했습니다 (${response.status})`;
    try {
      const body = (await response.json()) as { detail?: unknown };
      if (typeof body.detail === "string") message = body.detail;
    } catch {
      // 본문이 JSON이 아니면 기본 문구를 씁니다.
    }
    throw new ApiError(response.status, message);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

function jsonBody(body: unknown, method: string): RequestInit {
  return { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

export const api = {
  listVenues: () => request<VenueOut[]>("/venues"),
  getVenue: (id: string) => request<VenueOut>(`/venues/${id}`),
  createVenue: (body: VenueCreate) => request<VenueOut>("/venues", jsonBody(body, "POST")),
  createVersion: (venueId: string, parentId: string) =>
    request<VersionOut>(`/venues/${venueId}/versions`, jsonBody({ parent_version_id: parentId }, "POST")),
  getVersion: (id: string) => request<VersionOut>(`/venue-versions/${id}`),
  saveGeometry: (id: string, revision: number, geometry: Geometry, editor: EditorState) =>
    request<VersionOut>(`/venue-versions/${id}/geometry`, jsonBody({ revision, geometry, editor }, "PUT")),
  saveMeasurements: (id: string, measurements: Measurement[]) =>
    request<VersionOut>(`/venue-versions/${id}/measurements`, jsonBody({ measurements }, "PUT")),
  importDraft: (id: string, revision: number, assetId: string) =>
    request<VersionOut>(`/venue-versions/${id}/import-draft`, jsonBody({ asset_id: assetId, revision }, "POST")),
  compile: (id: string) => request<CompileOut>(`/venue-versions/${id}/compile`, { method: "POST" }),
  approve: (id: string) => request<VersionOut>(`/venue-versions/${id}/approve`, { method: "POST" }),
  uploadAsset: (venueId: string, kind: string, file: File) => {
    const form = new FormData();
    form.append("kind", kind);
    form.append("file", file);
    return request<AssetOut>(`/venues/${venueId}/assets`, { method: "POST", body: form }, UPLOAD_BASE);
  },
  dxf: (assetId: string) => request<DxfPreview>(`/assets/${assetId}/dxf`),
  listEvents: () => request<EventOut[]>("/events"),
  getEvent: (id: string) => request<EventOut>(`/events/${id}`),
  createEvent: (body: EventCreate) => request<EventOut>("/events", jsonBody(body, "POST")),
  openStudio: (versionId: string) => request<StudioOut>(`/venue-versions/${versionId}/studio`, { method: "POST" }),
  createLayout: (eventId: string, name: string, copyFrom: string | null) =>
    request<LayoutBrief>(`/events/${eventId}/layouts`, jsonBody({ name, copy_from_layout_id: copyFrom }, "POST")),
  getLayout: (id: string) => request<LayoutContext>(`/layouts/${id}`),
  sendCommands: (id: string, baseRevision: number, commands: LayoutCommand[]) =>
    request<LayoutOut>(
      `/layouts/${id}/commands`,
      jsonBody({ base_revision: baseRevision, dry_run: false, actor: { kind: "user" }, commands }, "POST"),
    ),
  dryRun: (id: string, baseRevision: number, commands: LayoutCommand[]) =>
    request<LayoutOut>(`/layouts/${id}/commands`, jsonBody({ base_revision: baseRevision, dry_run: true, actor: { kind: "agent" }, commands }, "POST")),
  agentStatus: () => request<AgentStatus>("/agent/status"),
  latestAgentSession: (layoutId: string) => request<AgentSession | null>(`/layouts/${layoutId}/agent/session`),
  createAgentSession: (layoutId: string) => request<AgentSession>(`/layouts/${layoutId}/agent/sessions`, { method: "POST" }),
  sendAgentMessage: (sessionId: string, text: string) => request<AgentSession>(`/agent/sessions/${sessionId}/messages`, jsonBody({ text }, "POST")),
  approveProposal: (id: string, baseRevision: number, option: number | null) =>
    request<AgentApproveOut>(`/agent/proposals/${id}/approve`, jsonBody({ base_revision: baseRevision, option }, "POST")),
  rejectProposal: (id: string) => request<AgentProposal>(`/agent/proposals/${id}/reject`, { method: "POST" }),
  getDemand: (eventId: string) => request<DemandOut>(`/events/${eventId}/demand`),
  putDemand: (eventId: string, doc: DemandPlan) => request<DemandOut>(`/events/${eventId}/demand`, jsonBody(doc, "PUT")),
  listBatches: (layoutId: string) => request<BatchOut[]>(`/layouts/${layoutId}/simulation-batches`),
  getBatch: (id: string) => request<BatchOut>(`/simulation-batches/${id}`),
  createBatch: (layoutId: string, scenario: ScenarioIn | null) =>
    request<BatchOut>("/simulation-batches", jsonBody({ layout_id: layoutId, run_count: 20, scenario }, "POST")),
  precheck: (layoutId: string) => request<PrecheckReport>(`/layouts/${layoutId}/precheck`),
  listEventBatches: (eventId: string) => request<BatchBrief[]>(`/events/${eventId}/simulation-batches`),
  compare: (batchA: string, batchB: string) => request<ComparisonOut>("/comparisons", jsonBody({ batch_a: batchA, batch_b: batchB }, "POST")),
  getActuals: (eventId: string) => request<ActualsOut>(`/events/${eventId}/actuals`),
  putActuals: (eventId: string, observations: Observation[]) => request<ActualsOut>(`/events/${eventId}/actuals`, jsonBody({ observations }, "PUT")),
  listPredictions: (eventId: string) => request<PredictionOut[]>(`/events/${eventId}/predictions`),
  freezePrediction: (eventId: string, batchId: string, note: string) =>
    request<PredictionOut>(`/events/${eventId}/predictions`, jsonBody({ batch_id: batchId, note }, "POST")),
  predictionReport: (id: string) => request<PredictionReportOut>(`/predictions/${id}/report`),
  rerunWithActuals: (id: string) => request<BatchOut>(`/predictions/${id}/rerun`, { method: "POST" }),
  calibrate: (id: string) => request<BehaviorModelOut>(`/predictions/${id}/calibration`, { method: "POST" }),
  listBehaviorModels: () => request<BehaviorModelOut[]>("/behavior-models"),
  deleteBehaviorModel: (id: string) => request<void>(`/behavior-models/${id}`, { method: "DELETE" }),
  assetUrl: (assetId: string) => `${BASE}/assets/${assetId}/content`,
  artifactUrl: (artifactId: string) => `${BASE}/artifacts/${artifactId}/content`,
  /** 실내 둘러보기: 공간 버전만(배치 없음) */
  venueWalkthrough: (versionId: string) => request<WalkthroughOut>(`/venue-versions/${versionId}/walkthrough`),
  /** 실내 둘러보기: 배치안 head 리비전 그대로. revision이 head와 다르면 409 */
  layoutWalkthrough: (layoutId: string, revision?: number) => request<WalkthroughOut>(`/layouts/${layoutId}/walkthrough${revision === undefined ? "" : `?revision=${revision}`}`),
};
