import type { components } from "@edt/api-types";

type Schemas = components["schemas"];

export type VenueOut = Schemas["VenueOut"];
export type ProjectSummary = Schemas["ProjectSummary"];
export type ExternalAccess = Schemas["ExternalAccessBrief"];
export type ExternalProposal = Schemas["ExternalProposalOut"];
export type ConversationSave = Schemas["ConversationSave"];
export type ConversationOut = Schemas["ConversationOut"];
export type ConversationReceipt = Schemas["ConversationReceipt"];
export type ConversationMessage = Schemas["ConversationMessage"];
export type ProjectLayout = Schemas["ProjectLayout"];
export type SizedProjectInput = Schemas["ProjectStart"];
export type PlaceDraft = Schemas["PlaceDraft"];
export type PlacePreview = Schemas["PlacePreview"];
export type Refinement = Schemas["Refinement"];
export type PlaceResults = Schemas["PlaceResults"];
export type PlaceProject = Schemas["PlaceProject"];
export type PlaceSketch = Schemas["PlaceSketch"];
export type PlaceIntent = Schemas["Intent"];
export type EventBrief = Schemas["EventBrief"];
export type EventAssessment = Schemas["EventAssessment"];
export type EventScenario = Schemas["EventScenario"];
export type RehearsalSpec = Schemas["RehearsalSpec"];
export type RehearsalStudy = Schemas["RehearsalStudy"];
export type RehearsalMetrics = Schemas["RehearsalMetrics"];
export type SharedRehearsal = Schemas["SharedRehearsal"];
export type MapPlan = Schemas["MapPlan"];
export type DraftReview = Schemas["DraftReview"];
export type DraftReviewRequest = Schemas["DraftReviewRequest"];
export type EventComparison = Schemas["EventComparison"];
export type DraftAction = Schemas["DraftAction"];
export type VenueCreate = Schemas["VenueCreate"];
export type VersionOut = Schemas["VersionOut"];
export type AssetOut = Schemas["AssetOut"];
export type TeamProp = Schemas["TeamProp"];
export type StockLine = Schemas["StockLine"];
export type StockValue = Schemas["StockValue"];
export type SupplyLine = Schemas["SupplyLine"];
export type BuildingTour = Schemas["BuildingTour"];
export type TeamPropSpec = Schemas["TeamPropSpec"];
export type ReportOut = Schemas["ReportOut"];
export type CompileOut = Schemas["CompileOut"];
export type DxfPreview = Schemas["DxfPreview"];
export type Geometry = Schemas["VenueGeometry"];
export type Floor = Schemas["Floor"];
export type Space = Schemas["Space"];
export type Opening = Schemas["Opening"];
export type ClosedDoorPanel = Schemas["ClosedDoorPanel"];
export type Column = Schemas["Column"];
export type FixedObject = Schemas["FixedObject"];
export type FloorZone = Schemas["FloorZone"];
export type TerrainSurvey = Schemas["TerrainSurvey"];
export type SurveyReference = Schemas["SurveyReference"];
export type SurveyFrame = Schemas["SurveyInputFrame"];
export type SurveyPreview = Schemas["SurveyPreview"];
export type SiteSurveyDraft = Schemas["SiteSurveyDraft"];
export type SiteSurveyPreview = Schemas["SiteSurveyPreview"];
export type NoGoZone = Schemas["NoGoZone"];
export type SafetyAsset = Schemas["SafetyAsset"];
export type RectFootprint = Schemas["RectFootprint"];
export type EditorState = Schemas["EditorState"];
export type Measurement = Schemas["MeasurementInput"];
export type Point = [number, number];
export type EventOut = Schemas["EventOut"];
export type ApprovedBookingBrief = Schemas["ApprovedBookingBrief"];
export type ApprovedBookingSource = Schemas["ApprovedBookingSource"];
export type BookingApprovalComparison = Schemas["BookingApprovalComparison"];
export type BookingApprovalMetrics = Schemas["BookingApprovalMetrics"];
export type EventCreate = Schemas["EventCreate"];
export type EventTypeOut = Schemas["EventTypeOut"];
export type StarterTimelineOut = Schemas["StarterTimelineOut"];
export type LayoutBrief = Schemas["LayoutBrief"];
export type LayoutContext = Schemas["LayoutContext"];
export type LayoutOut = Schemas["LayoutOut"];
export type LayoutRevisionOut = Schemas["LayoutRevisionOut"];
export type BookingStockReport = Schemas["BookingStockReport"];
export type SharedView = Schemas["SharedView"];
export type SharedFloor = Schemas["SharedFloor"];
export type FloorChoice = Schemas["FloorChoice"];
export type BuildingFlowRequest = Schemas["BuildingFlowRequest"];
export type BuildingFlowResponse = Schemas["BuildingFlowResponse"];
export type LayoutPin = Schemas["LayoutPin"];
export type ProposalOption = "a" | "b";
export type Sightline = Schemas["Sightline"];
export type SightResult = Schemas["SightResult"];

export function shareFloorQuery(pins: LayoutPin[], review = false, includeCad = false, alternative?: LayoutPin, option?: ProposalOption) {
  const query = new URLSearchParams();
  if (review) query.set("review", "1");
  if (includeCad) query.set("include_cad_reference", "1");
  if (alternative) query.set("alternative", `${alternative.layout_id}:${alternative.revision}`);
  if (option) query.set("option", option);
  for (const pin of pins) query.append("include", `${pin.layout_id}:${pin.revision}`);
  return query.size ? "?" + query.toString() : "";
}
export type ExampleSummary = Schemas["ExampleSummary"];
export type ExampleTrial = Schemas["ExampleTrial"];
export type LayoutDoc = Schemas["LayoutDoc"];
export type LayoutRenderState = Schemas["RenderStatus"];
export type TourStop = Schemas["TourStop"];
export type StudioOut = Schemas["StudioOut"];
export type Identity = Schemas["Identity"];
export type TeamMember = Schemas["TeamMember"];
export type PlanTerms = Schemas["PlanTerms"];
export type PublicOffer = Schemas["BillingOffer"];
export type BillingInvoice = Schemas["InvoiceView"];
export type Subscription = Schemas["SubscriptionStatus"];
export type BillingCheckout = Schemas["CheckoutDetails"];
export type WorkspaceUsage = Schemas["WorkspaceUsage"];
export type SimulationUsage = Schemas["SimulationUsage"];
export type ShareBrief = Schemas["ShareBrief"];
export type ReviewInput = Schemas["ReviewInput"];
export type ReviewReceipt = Schemas["ReviewReceipt"];
export type TeamReview = Schemas["TeamReview"];
export type RecentReview = Schemas["RecentReview"];
export type WalkthroughOut = Schemas["WalkthroughOut"];
export type LayoutObject = Schemas["LayoutObject"];
export type Zone = Schemas["Zone"];
export type LayoutReport = Schemas["LayoutReport"];
export type LayoutCommand = Schemas["CommandBatch"]["commands"][number];
export type InstallationLog = Schemas["InstallationLog"];
export type FieldReading = Schemas["FieldReading"];
export type DemandOut = Schemas["DemandOut"];
export type DemandPlan = Schemas["DemandPlan"];
export type OptimizationSpec = Schemas["OptimizationSpec"];
export type DesignStudy = Schemas["DesignStudy"];
export type Alternative = Schemas["Alternative"];
export type OperationsStudy = Schemas["OperationsStudy"];
export type ConfirmedOperationsPlan = Schemas["ConfirmedOperationsPlan"];
export type BatchOut = Schemas["BatchOut"];
export type BatchBrief = Schemas["BatchBrief"];
export type ComparisonOut = Schemas["ComparisonOut"];
export type PrecheckReport = Schemas["PrecheckReport"];
export type EventPlan = Schemas["EventPlan"];
export type PlanPreview = Schemas["PlanPreview"];
export type ScenarioIn = Schemas["ScenarioIn"];
export type Observation = Schemas["Observation"];
export type ActualsOut = Schemas["ActualsOut"];
export type CaptureMode = "field" | "practice";
export type ReceptionCapture = Schemas["ReceptionCaptureOut"];
export type ReceptionSample = Schemas["ReceptionSampleOut"];
export type ReceptionWrite = Schemas["ReceptionSampleWrite"];
export type ReceptionReport = Schemas["ReceptionReport"];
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
// Bind the tab to the team displayed when the page opened. Background identity reads
// must never retarget unsaved work when another tab switches the session.
let displayedWorkspace: string | undefined;

export function setActiveWorkspace(id: string | null) {
  if (typeof window !== "undefined") displayedWorkspace = id ?? "local";
}

function selectedTeam(identity: Identity) {
  setActiveWorkspace(identity.active ?? null);
  return identity;
}

// 큰 파일은 웹 서버 프록시를 거치면 끊기므로 API 서버로 바로 올립니다.
function uploadBase(): string {
  // Team cookies and uploads must follow the same proxy as the active account.
  if (displayedWorkspace && displayedWorkspace !== "local") return BASE;
  if (process.env.NEXT_PUBLIC_API_URL) return `${process.env.NEXT_PUBLIC_API_URL}/v1`;
  const { hostname, protocol } = window.location;
  return protocol === "http:" && ["127.0.0.1", "localhost"].includes(hostname) ? `http://${hostname}:4320/v1` : BASE;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function requestResponse(path: string, init?: RequestInit, base = BASE): Promise<Response> {
  if (displayedWorkspace && path !== "/account" && !path.startsWith("/shared/")) {
    const headers = new Headers(init?.headers);
    headers.set("X-Workspace-Id", displayedWorkspace);
    init = { ...init, headers };
  }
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
  return response;
}

export async function request<T>(path: string, init?: RequestInit, base = BASE): Promise<T> {
  const response = await requestResponse(path, init, base);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

function jsonBody(body: unknown, method: string): RequestInit {
  return { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

function floorQuery(floorId?: string) {
  return floorId ? "?floor_id=" + encodeURIComponent(floorId) : "";
}

function exampleQuery(floorId?: string, trialCm?: number) {
  const query = new URLSearchParams();
  if (floorId) query.set("floor_id", floorId);
  if (trialCm != null) query.set("trial_cm", String(trialCm));
  return query.size ? "?" + query.toString() : "";
}

function renderQuery(panorama:boolean,stop:number) {
  if(!panorama)return "";
  return "?panorama=true"+(stop ? "&stop="+stop : "");
}

export type JoinusState = Schemas["JoinusState"];
export const api = {
  joinusProject:(id:string)=>request<JoinusState>("/joinus/projects/"+encodeURIComponent(id),{cache:"no-store"}),
  saveJoinus:(body:Schemas["JoinusSave"])=>request<JoinusState>("/joinus/projects",jsonBody(body,"POST")),
  runJoinus:(id:string,revision:number)=>request<BatchOut>("/joinus/projects/"+encodeURIComponent(id)+"/runs?revision="+revision,{method:"POST"}),
  layoutRenderStatus: (layoutId: string, revision: number, signal?: AbortSignal, panorama = false, stop=0) =>
    request<LayoutRenderState>(`/layouts/${layoutId}/revisions/${revision}/render${renderQuery(panorama,stop)}`, { cache: "no-store", signal }),
  startLayoutRender: (layoutId: string, revision: number, panorama = false, stop=0) =>
    request<LayoutRenderState>(`/layouts/${layoutId}/revisions/${revision}/render${renderQuery(panorama,stop)}`, { method: "POST" }),
  layoutRenderImage: (layoutId: string, revision: number, panorama = false, stop=0) =>
    `${BASE}/layouts/${layoutId}/revisions/${revision}/render/image${renderQuery(panorama,stop)}`,
  buildingFlowOptions: (layout: string, revision: number) =>
    request<FloorChoice[]>(`/layouts/${layout}/revisions/${revision}/building-flow/options`, { cache: "no-store" }),
  buildingFlow: (layout: string, revision: number, body: BuildingFlowRequest) =>
    request<BuildingFlowResponse>(`/layouts/${layout}/revisions/${revision}/building-flow`, jsonBody(body, "POST")),
  installationLog: (layout: string, revision: number) =>
    request<InstallationLog>(`/layouts/${layout}/revisions/${revision}/installation-checks`, { cache: "no-store" }),
  recordInstallation: (layout: string, revision: number, body: FieldReading) =>
    request<Schemas["CheckReceipt"]>(`/layouts/${layout}/revisions/${revision}/installation-checks`, jsonBody(body, "POST")),
  reviewAccess: (body: DraftReviewRequest) =>
    request<DraftReview>("/studio/rehearsals/access", jsonBody(body, "POST")),
  previewRehearsal: (spec: RehearsalSpec) =>
    request<RehearsalStudy>("/studio/rehearsals/preview", jsonBody(spec, "POST")),
  startRehearsal: (spec: RehearsalSpec, fingerprint: string) =>
    request<RehearsalStudy>("/studio/rehearsals", jsonBody({ spec, fingerprint }, "POST")),
  rehearsal: (id: string, fingerprint?: string) =>
    request<RehearsalStudy | null>("/studio/rehearsals?layout_id=" + encodeURIComponent(id)
      + (fingerprint ? "&fingerprint=" + encodeURIComponent(fingerprint) : ""), { cache: "no-store" }),
  shareRehearsal: (id: string, body: Schemas["ShareRequest"]) =>
    request<Schemas["IssuedShare"]>(`/layouts/${id}/shares`, jsonBody(body, "POST")),
  sharedRenderUrl: (token: string) => `${BASE}/shared/${encodeURIComponent(token)}/render.jpg`,
  projects: () => request<ProjectSummary[]>("/studio/projects", { cache: "no-store" }),
  externalAccess: () => request<ExternalAccess[]>("/studio/external-access", { cache: "no-store" }),
  issueExternalAccess: (body: Schemas["ExternalAccessCreate"]) =>
    request<Schemas["ExternalAccessIssued"]>("/studio/external-access", jsonBody(body, "POST")),
  revokeExternalAccess: (id: string) => request<void>(`/studio/external-access/${id}`, { method: "DELETE" }),
  externalProposals: (id: string) =>
    request<ExternalProposal[]>(`/studio/external-access/${id}/proposals`, { cache: "no-store" }),
  decideExternalProposal: (id: string, proposal: string, decision: "approve" | "reject") =>
    request<Schemas["ExternalDecisionOut"]>(`/studio/external-access/${id}/proposals/${proposal}/${decision}`, jsonBody({}, "POST")),
  placeConversation: (id: string) =>
    request<ConversationOut>("/studio/place-conversations/" + encodeURIComponent(id), { cache: "no-store" }),
  savePlaceConversation: (body: ConversationSave) =>
    request<ConversationReceipt>("/studio/place-conversations", jsonBody(body, "POST")),
  searchPlaces: (query: string) => request<PlaceResults>("/places/search", jsonBody({ query }, "POST")),
  interpretPlace: (body: Schemas["ChatRequest"]) => request<PlaceIntent>("/places/interpret", jsonBody(body, "POST")),
  importPlace: (body: FormData) => request<PlacePreview>("/places/import", { method: "POST", body }),
  refinePlace: (body: Refinement) => request<Schemas["RefinedPreview"]>("/places/refine", jsonBody(body, "POST")),
  applyPlaceAction: (sketch: PlaceSketch, action: DraftAction, keepout?:Point[][]) =>
    request<PlacePreview>("/places/actions", jsonBody({ sketch, action, keepout }, "POST")),
  previewInterior: (sketch: PlaceSketch, action: DraftAction, keepout?:Point[][], signal?:AbortSignal) =>
    request<Schemas["InteriorPreview"]>("/places/interior-preview", {...jsonBody({ sketch, action, keepout }, "POST"), signal}),
  alignLevel: (sketch:PlaceSketch, lower:Floor, turn?:number, scale?:number) => {
    const reference=lower.spaces.filter(s=>s.kind!=="outdoor").map(s=>s.boundary);
    return request<{preview:PlacePreview;turn:number;scale:number}>("/places/align-level",
      jsonBody({sketch,reference,turn,scale},"POST"));
  },
  comparePlaces: (sketch: PlaceSketch) => request<Schemas["LayoutChoice"][]>("/places/alternatives", jsonBody(sketch, "POST")),
  planEvent: (sketch: PlaceSketch, brief: EventBrief) =>
    request<EventComparison>("/places/event-plans", jsonBody({sketch,brief}, "POST")),
  walkPlace: (sketch: PlaceSketch) => request<WalkthroughOut>("/places/walkthrough", jsonBody(sketch, "POST")),
  reconstructPlace: (place: PlaceDraft) => request<PlacePreview>("/places/reconstruct", jsonBody(place, "POST")),
  previewPlace: (body: Schemas["PlaceSketch"]) => request<PlacePreview>("/places/preview", jsonBody(body, "POST")),
  createPlaceProject: (body: PlaceProject) =>
    request<Schemas["StartedProject"]>("/studio/place-projects", jsonBody(body, "POST")),
  renameProject: (venueId: string, expectedName: string, name: string) =>
    request<string>(`/venues/${venueId}/name`, jsonBody({ expected_name: expectedName, name }, "PATCH")),
  planThumbnail: (layout: Pick<ProjectLayout, "id" | "revision">) => `${BASE}/layouts/${layout.id}/revisions/${layout.revision}/plan.png`,
  sharedView: (token: string, option?: ProposalOption) =>
    request<SharedView>(`/shared/${encodeURIComponent(token)}${shareFloorQuery([], false, false, undefined, option)}`, { cache: "no-store" }),
  customerPreview: (layoutId: string, revision: number, pins: LayoutPin[], includeCad = false, alternative?: LayoutPin, option?: ProposalOption) =>
    request<SharedView>(`/layouts/${layoutId}/revisions/${revision}/customer-preview${shareFloorQuery(pins, false, includeCad, alternative, option)}`, { cache: "no-store" }),
  shareOptions: (layoutId: string, revision: number) =>
    request<FloorChoice[]>(`/layouts/${layoutId}/revisions/${revision}/share-options`, { cache: "no-store" }),
  reservedBookingStock: (layoutId: string, revision: number) =>
    request<BookingStockReport>(`/layouts/${layoutId}/revisions/${revision}/booking-stock?use_reserved=true`, { cache: "no-store" }),
  listShares: (layout: string) => request<ShareBrief[]>(`/layouts/${layout}/shares`),
  sharedPanoramaUrl: (token: string) => `${BASE}/shared/${encodeURIComponent(token)}/panorama.jpg`,
  share: (layout: string, revision: number, days: number, allowReview = false, additional_layouts: LayoutPin[] = [], includeCad = false, bookingVersion?: number, alternative?: LayoutPin, includePanorama = false) =>
    request<Schemas["IssuedShare"]>(`/layouts/${layout}/shares`, jsonBody({ revision, days, allow_review: allowReview, additional_layouts, include_cad_reference: includeCad, booking_version: bookingVersion, alternative, include_panorama: includePanorama }, "POST")),
  submitReview: (token: string, body: ReviewInput) =>
    request<ReviewReceipt>(`/shared/${encodeURIComponent(token)}/review`, jsonBody(body, "POST")),
  revisionReviews: (layout: string, revision: number) =>
    request<TeamReview[]>(`/layouts/${layout}/revisions/${revision}/reviews`, { cache: "no-store" }),
  recentReviews: () => request<RecentReview[]>("/design-reviews/recent", { cache: "no-store" }),
  revokeShare: (layout: string, id: string) => request<void>(`/layouts/${layout}/shares/${id}`, { method: "DELETE" }),
  account: () => request<Identity>("/account", { cache: "no-store" }),
  billingOffer: () => request<PublicOffer>("/billing/offer", { cache: "no-store" }),
  subscription: (id: string) => request<Subscription>("/account/workspaces/" + id + "/subscription", { cache: "no-store" }),
  checkout: (id: string, terms: PlanTerms) => request<BillingCheckout>("/account/workspaces/" + id + "/subscription/checkout", jsonBody({ consent: true, terms }, "POST")),
  renewal: (id: string, enabled: boolean, target: string) =>
    request<Subscription>(`/account/workspaces/${id}/subscription/renewal`, jsonBody({ enabled, expected_target: target }, "POST")),
  verifyPayment: (id: string, orderId: string) =>
    request<Subscription>(`/account/workspaces/${id}/subscription/verify`, jsonBody({ order_id: orderId }, "POST")),
  retryPayment: (id: string, orderId: string) =>
    request<Subscription>(`/account/workspaces/${id}/subscription/retry`, jsonBody({ order_id: orderId }, "POST")),
  login: (email: string, password: string, inviteToken?: string) =>
    request<Identity>("/account/login", jsonBody({ email, password, invite_token: inviteToken }, "POST")),
  register: (email: string, password: string, workspace: string, issueRecoveryCode = false, emailCode = "", inviteToken?: string) =>
    request<Schemas["RegisteredIdentity"]>("/account/register", jsonBody({ email, password, workspace_name: workspace,
      issue_recovery_code: issueRecoveryCode, email_code: emailCode, invite_token: inviteToken }, "POST")),
  sendEmailCode: (email: string, purpose: "signup" | "reset" | "verify", inviteToken?: string) =>
    request<void>("/account/email-code", jsonBody({ email, purpose, invite_token: inviteToken }, "POST")),
  verifyEmail: (emailCode: string) => request<Identity>("/account/verify-email", jsonBody({ email_code: emailCode }, "POST")),
  issueRecoveryCode: (password: string) =>
    request<Schemas["IssuedRecoveryCode"]>("/account/recovery-code", jsonBody({ password }, "POST")),
  resetPassword: (email: string, recoveryCode: string, newPassword: string, method: "recovery" | "email" = "recovery") =>
    request<void>("/account/reset-password", jsonBody({ email, recovery_code: recoveryCode, new_password: newPassword, method }, "POST")),
  logout: () => request<void>("/account/logout", { method: "POST" }),
  chooseWorkspace: (id: string) => request<Identity>(`/account/workspaces/${id}/select`, { method: "POST" }).then(selectedTeam),
  teamMembers: (id: string) => request<TeamMember[]>(`/account/workspaces/${id}/members`, { cache: "no-store" }),
  changeTeamRole: (workspace: string, member: string, role: "viewer" | "editor") =>
    request<void>(`/account/workspaces/${workspace}/members/${member}`, jsonBody({ role }, "PATCH")),
  removeTeamMember: (workspace: string, member: string) =>
    request<void>(`/account/workspaces/${workspace}/members/${member}`, { method: "DELETE" }),
  invite: (role: "editor" | "viewer", email?: string) =>
    request<Schemas["InviteOut"]>("/account/invitations", jsonBody({ role, email }, "POST")),
  pendingInvitations: (workspace: string) =>
    request<Schemas["PendingInvitation"][]>(`/account/workspaces/${workspace}/invitations`, { cache: "no-store" }),
  revokeInvitation: (workspace: string, id: string) =>
    request<void>(`/account/workspaces/${workspace}/invitations/${id}`, { method: "DELETE" }),
  acceptInvitation: (token: string) => request<Identity>("/account/invitations/accept", jsonBody({ token }, "POST")).then(selectedTeam),
  examples: () => request<ExampleSummary[]>("/examples"),
  example: (slug: string, floorId?: string, trialCm?: number) => request<Schemas["DesignExample"]>(`/examples/${encodeURIComponent(slug)}${exampleQuery(floorId, trialCm)}`),
  exampleTrial: (slug: string, trialCm?: number) => request<ExampleTrial>(`/examples/${encodeURIComponent(slug)}/trial${exampleQuery(undefined, trialCm)}`),
  exampleBuilding: (slug: string) => request<BuildingTour>(`/examples/${encodeURIComponent(slug)}/building`),
  roofArrivalTrial: () => request<Schemas["ArrivalComparison"]>("/examples/roof-house/arrival-trial"),
  layoutBuilding: (layoutId: string, revision: number) => request<BuildingTour>(`/layouts/${layoutId}/building?revision=${revision}`),
  copyExample: (slug: string, floorId?: string, trialCm?: number) => request<StudioOut>(`/examples/${encodeURIComponent(slug)}/projects${exampleQuery(floorId, trialCm)}`, { method: "POST" }),
  listVenues: () => request<VenueOut[]>("/venues"),
  getVenue: (id: string) => request<VenueOut>(`/venues/${id}`),
  teamProps: () => request<TeamProp[]>("/team-props", { cache: "no-store" }),
  saveStock: (modelKey: string, value: StockValue) =>
    request<StockValue>(`/furniture-stock/${encodeURIComponent(modelKey)}`, jsonBody(value, "PUT")),
  bookingStock: (layoutId: string, revision: number, additionalLayouts: LayoutPin[] = []) =>
    request<BookingStockReport>(`/layouts/${layoutId}/revisions/${revision}/booking-stock${shareFloorQuery(additionalLayouts)}`, { cache: "no-store" }),
  setBookingStock: (layoutId: string, revision: number, body: Schemas["BookingStockChange"]) =>
    request<BookingStockReport>(`/layouts/${layoutId}/revisions/${revision}/booking-stock`, jsonBody(body, "PUT")),
  publishTeamProp: (assetId: string, baseRevision: number, spec: TeamPropSpec, listed: boolean) =>
    request<TeamProp>(`/team-props/${assetId}`, jsonBody({ base_revision: baseRevision, spec, listed }, "PUT")),
  useTeamProp: (venueId: string, prop: TeamProp) =>
    request<AssetOut>(`/venues/${venueId}/team-props/${prop.source_asset_id}`, jsonBody({ revision: prop.revision }, "POST")),
  createVenue: (body: VenueCreate) => request<VenueOut>("/venues", jsonBody(body, "POST")),
  estimateDepth: (frame: Blob, signal: AbortSignal) => {
    const form = new FormData();
    form.append("file", frame, "frame.jpg");
    return request<number[][]>("/studio/photo-depth", { method: "POST", body: form, signal });
  },
  createSizedProject: (body: SizedProjectInput) =>
    request<Schemas["StartedProject"]>("/studio/projects", jsonBody(body, "POST")),
  createVersion: (venueId: string, parentId: string) =>
    request<VersionOut>(`/venues/${venueId}/versions`, jsonBody({ parent_version_id: parentId }, "POST")),
  getVersion: (id: string, floorId?: string) => request<VersionOut>(`/venue-versions/${id}${floorQuery(floorId)}`),
  addFloor: (id: string, revision: number, name: string, elevation_m: number) =>
    request<VersionOut>(`/venue-versions/${id}/floors`, jsonBody({ revision, name, elevation_m }, "POST")),
  saveConnections: (id: string, revision: number, links: VersionOut["vertical_links"], floorId: string) =>
    request<VersionOut>(`/venue-versions/${id}/vertical-links${floorQuery(floorId)}`, jsonBody({ revision, links }, "PUT")),
  saveGeometry: (id: string, revision: number, geometry: Geometry, editor: EditorState, floorId?: string) =>
    request<VersionOut>(`/venue-versions/${id}/geometry${floorQuery(floorId)}`, jsonBody({ revision, geometry, editor }, "PUT")),
  previewSurvey: (version: string, floor: string, boundary: FloorZone["boundary"], points: TerrainSurvey["points"], frame?: SurveyFrame) =>
    request<SurveyPreview>(`/venue-versions/${version}/floors/${encodeURIComponent(floor)}/survey-preview`, jsonBody({boundary, points, frame}, "POST")),
  previewSite: (version: string, floor: string, draft: SiteSurveyDraft) =>
    request<SiteSurveyPreview>(`/venue-versions/${version}/floors/${encodeURIComponent(floor)}/site-preview`, jsonBody(draft, "POST")),
  surveyCsvUrl: (version: string, floor: string, zone: string, crs: SurveyReference["crs"] | "local", height: string, includeBoundary = false) =>
    `${BASE}/venue-versions/${version}/floors/${encodeURIComponent(floor)}/zones/${encodeURIComponent(zone)}/survey.csv?${new URLSearchParams({crs, height, include_boundary: String(includeBoundary)})}`,
  saveMeasurements: (id: string, measurements: Measurement[], floorId?: string) =>
    request<VersionOut>(`/venue-versions/${id}/measurements${floorQuery(floorId)}`, jsonBody({ measurements }, "PUT")),
  importDraft: (id: string, revision: number, assetId: string, floorId?: string) =>
    request<VersionOut>(`/venue-versions/${id}/import-draft${floorQuery(floorId)}`, jsonBody({ asset_id: assetId, revision }, "POST")),
  compile: (id: string, floorId?: string, designPreview = false) => {
    const query = new URLSearchParams();
    if (floorId) query.set("floor_id", floorId);
    if (designPreview) query.set("design_preview", "true");
    return request<CompileOut>(`/venue-versions/${id}/compile${query.size ? "?" + query : ""}`, {method: "POST"});
  },
  approve: (id: string, floorId?: string) => request<VersionOut>(`/venue-versions/${id}/approve${floorQuery(floorId)}`, { method: "POST" }),
  storageUsage: () => request<WorkspaceUsage>("/workspace/storage", { cache: "no-store" }),
  simulationUsage: (previous = false) =>
    request<SimulationUsage>(`/workspace/simulation-usage?previous_month=${previous}`, { cache: "no-store" }),
  setSimulationBudget: (workspace: string, previous: number | null, limit: number | null) =>
    request<void>(`/account/workspaces/${workspace}/simulation-budget`, jsonBody({previous_runs: previous, limit_runs: limit}, "PUT")),
  setUploadBudget: (workspace: string, previous: number | null, limit: number | null) =>
    request<void>(`/account/workspaces/${workspace}/upload-budget`, jsonBody({previous_bytes: previous, limit_bytes: limit}, "PUT")),
  uploadAsset: async (venueId: string, kind: string, file: File) => {
    const room = await request<Schemas["UploadCapacity"]>(`/venues/${venueId}/upload-capacity?kind=${encodeURIComponent(kind)}`, { cache: "no-store" });
    const bytes = (n: number) => n.toLocaleString("ko-KR") + "바이트";
    if (file.size > room.file_limit_bytes) {
      throw new ApiError(413, `파일 하나의 한도는 ${bytes(room.file_limit_bytes)}입니다. 선택한 파일은 ${bytes(file.size)}입니다.`);
    }
    if (room.remaining_bytes != null && file.size > room.remaining_bytes) {
      throw new ApiError(413, `팀 업로드 한도를 초과합니다. 남은 ${bytes(room.remaining_bytes)} · 선택한 파일 ${bytes(file.size)}`);
    }
    const form = new FormData();
    form.append("kind", kind);
    form.append("file", file);
    const uploadId = globalThis.crypto?.randomUUID?.();
    if (uploadId) form.append("upload_id", uploadId);
    const send = () => request<AssetOut>(`/venues/${venueId}/assets`, { method: "POST", body: form, credentials: "include" }, uploadBase());
    try { return await send(); }
    catch (error) {
      // A lost response may follow a committed upload. Replay the same logical request once.
      if (uploadId && (error instanceof TypeError || error instanceof ApiError && [502, 503, 504].includes(error.status))) return send();
      throw error;
    }
  },
  dxf: (assetId: string) => request<DxfPreview>(`/assets/${assetId}/dxf`),
  listEvents: () => request<EventOut[]>("/events"),
  bookingApprovalComparison: (id: string) => request<BookingApprovalComparison>(`/events/${encodeURIComponent(id)}/approval-comparison`, { cache: "no-store" }),
  approvedBookingSources: (eventId: string) => request<ApprovedBookingBrief[]>(`/events/${eventId}/approved-booking-sources`, { cache: "no-store" }),
  approvedBookingSource: (reviewId: string) => request<ApprovedBookingSource>(`/design-reviews/${encodeURIComponent(reviewId)}/booking-source`, { cache: "no-store" }),
  listEventTypes: () => request<EventTypeOut[]>("/event-types"),
  getStarterTimeline: (eventId: string, stageId: string) =>
    request<StarterTimelineOut>(`/events/${eventId}/starter-timeline?stage_id=${encodeURIComponent(stageId)}`),
  getEvent: (id: string) => request<EventOut>(`/events/${id}`),
  createEvent: (body: EventCreate) => request<EventOut>("/events", jsonBody(body, "POST")),
  openStudio: (versionId: string, floorId?: string) => request<StudioOut>(`/venue-versions/${versionId}/studio${floorQuery(floorId)}`, { method: "POST" }),
  createDesignLayout: (versionId: string, name: string, copyFrom: string | null) =>
    request<LayoutBrief>(`/venue-versions/${versionId}/design-layouts`, jsonBody({ name, copy_from_layout_id: copyFrom }, "POST")),
  listDesignLayouts: (versionId: string) => request<LayoutBrief[]>(`/venue-versions/${versionId}/design-layouts`),
  createLayout: (eventId: string, name: string, copyFrom: string | null) =>
    request<LayoutBrief>(`/events/${eventId}/layouts`, jsonBody({ name, copy_from_layout_id: copyFrom }, "POST")),
  previewDesigns: (id: string, spec: OptimizationSpec) =>
    request<DesignStudy>(`/layouts/${id}/optimization/preview`, jsonBody(spec, "POST")),
  runDesigns: (id: string, spec: OptimizationSpec, fingerprint: string) =>
    request<DesignStudy>(`/layouts/${id}/optimization`, jsonBody({ spec, fingerprint }, "POST")),
  designStudy: (id: string, fingerprint?: string) =>
    request<DesignStudy | null>(`/layouts/${id}/optimization${fingerprint ? "?fingerprint=" + encodeURIComponent(fingerprint) : ""}`, { cache: "no-store" }),
  applyDesign: (id: string, batch: string) =>
    request<number>(`/layouts/${id}/optimization/${batch}/apply`, { method: "POST" }),
  getLayout: (id: string) => request<LayoutContext>(`/layouts/${id}`),
  layoutRevision: (id: string, number: number) => request<LayoutRevisionOut>(`/layouts/${id}/revisions/${number}`),
  sendCommands: (id: string, baseRevision: number, commands: LayoutCommand[]) =>
    request<LayoutOut>(
      `/layouts/${id}/commands`,
      jsonBody({ base_revision: baseRevision, dry_run: false, actor: { kind: "user" }, commands }, "POST"),
    ),
  dryRun: (id: string, baseRevision: number, commands: LayoutCommand[], actor: "agent" | "user" = "agent") =>
    request<LayoutOut>(`/layouts/${id}/commands`, jsonBody({ base_revision: baseRevision, dry_run: true, actor: { kind: actor }, commands }, "POST")),
  agentStatus: () => request<AgentStatus>("/agent/status"),
  latestAgentSession: (layoutId: string) => request<AgentSession | null>(`/layouts/${layoutId}/agent/session`),
  createAgentSession: (layoutId: string) => request<AgentSession>(`/layouts/${layoutId}/agent/sessions`, { method: "POST" }),
  sendAgentMessage: (sessionId: string, text: string) => request<AgentSession>(`/agent/sessions/${sessionId}/messages`, jsonBody({ text }, "POST")),
  approveProposal: (id: string, baseRevision: number, option: number | null) =>
    request<AgentApproveOut>(`/agent/proposals/${id}/approve`, jsonBody({ base_revision: baseRevision, option }, "POST")),
  rejectProposal: (id: string) => request<AgentProposal>(`/agent/proposals/${id}/reject`, { method: "POST" }),
  getDemand: (eventId: string) => request<DemandOut>(`/events/${eventId}/demand`, { cache: "no-store" }),
  putDemand: (eventId: string, doc: DemandPlan, revision: string) =>
    request<DemandOut>(`/events/${eventId}/demand?expected_revision=${encodeURIComponent(revision)}`, jsonBody(doc, "PUT")),
  listBatches: (layoutId: string) => request<BatchOut[]>(`/layouts/${layoutId}/simulation-batches`),
  alternatives: (id: string) => request<Alternative[]>(`/simulation-batches/${id}/alternatives`),
  getOperationsStudy: (id: string, signal?: AbortSignal) =>
    request<OperationsStudy>(`/simulation-batches/${id}/operations-study`, { cache: "no-store", signal }),
  runOperationsStudy: (id: string, fingerprint: string) =>
    request<OperationsStudy>(`/simulation-batches/${id}/operations-study`, jsonBody({ fingerprint }, "POST")),
  getOperationsPlan: (eventId: string, version?: number, signal?: AbortSignal) =>
    request<ConfirmedOperationsPlan | null>(`/events/${eventId}/operations-plan${version === undefined ? "" : "?version=" + version}`, { cache: "no-store", signal }),
  confirmOperationsPlan: (eventId: string, body: Schemas["ConfirmOperationsPlan"]) =>
    request<ConfirmedOperationsPlan>(`/events/${eventId}/operations-plan`, jsonBody(body, "PUT")),
  getBatch: (id: string) => request<BatchOut>(`/simulation-batches/${id}`),
  previewBatch: (layoutId: string, scenario: ScenarioIn | null, runCount: number, event_plan: EventPlan) =>
    request<PlanPreview>("/simulation-batches/preview", jsonBody({ layout_id: layoutId, run_count: runCount, scenario, event_plan }, "POST")),
  createBatch: (layoutId: string, scenario: ScenarioIn | null, runCount = 20, event_plan?: EventPlan | null, preview_hash?: string) =>
    request<BatchOut>("/simulation-batches", jsonBody({ layout_id: layoutId, run_count: runCount, scenario, event_plan, preview_hash }, "POST")),
  precheck: (layoutId: string) => request<PrecheckReport>(`/layouts/${layoutId}/precheck`),
  listEventBatches: (eventId: string) => request<BatchBrief[]>(`/events/${eventId}/simulation-batches`),
  compare: (batchA: string, batchB: string) => request<ComparisonOut>("/comparisons", jsonBody({ batch_a: batchA, batch_b: batchB }, "POST")),
  getActuals: (eventId: string) => request<ActualsOut>(`/events/${eventId}/actuals`),
  receptionSamples: (eventId: string, mode: CaptureMode) =>
    request<ReceptionCapture>(`/events/${eventId}/reception-samples?mode=${mode}`, { cache: "no-store" }),
  saveReceptionSample: (eventId: string, id: string, body: ReceptionWrite) =>
    request<ReceptionSample>(`/events/${eventId}/reception-samples/${id}`, jsonBody(body, "PUT")),
  receptionReport: (predictionId: string, mode: CaptureMode) =>
    request<ReceptionReport>(`/predictions/${predictionId}/reception-report?mode=${mode}`, { cache: "no-store" }),
  rerunReception: (predictionId: string, mode: CaptureMode) =>
    request<BatchOut>(`/predictions/${predictionId}/reception-rerun?mode=${mode}`, { method: "POST" }),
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
  venueWalkthrough: (versionId: string, floorId?: string) => request<WalkthroughOut>(`/venue-versions/${versionId}/walkthrough${floorQuery(floorId)}`),
  /** 실내 둘러보기: 배치안 head 리비전 그대로. revision이 head와 다르면 409 */
  layoutWalkthrough: (layoutId: string, revision?: number) => request<WalkthroughOut>(`/layouts/${layoutId}/walkthrough${revision === undefined ? "" : `?revision=${revision}`}`),
  revisionWalkthrough: (layoutId: string, revision: number) => request<WalkthroughOut>(`/layouts/${layoutId}/revisions/${revision}/walkthrough`),
  revisionRoomUrl: (layoutId: string, revision: number) => `${BASE}/layouts/${layoutId}/revisions/${revision}/room.glb`,
  installationDxfUrl: (layoutId: string, revision: number, floorId: string, pins: LayoutPin[] = [], alternative?: LayoutPin, option?: ProposalOption) => {
    const query = new URLSearchParams(shareFloorQuery(pins, false, false, alternative, option));
    query.set("floor_id", floorId);
    return `${BASE}/layouts/${layoutId}/revisions/${revision}/installation.dxf?${query}`;
  },
  sharedDxfUrl: (token: string, floorId: string, option?: ProposalOption) => {
    const query = new URLSearchParams({ floor_id: floorId });
    if (option) query.set("option", option);
    return `${BASE}/shared/${encodeURIComponent(token)}/installation.dxf?${query}`;
  },
};
