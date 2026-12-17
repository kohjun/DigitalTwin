import ValidationPage from "@/components/event/ValidationPage";

export default async function Page({ params, searchParams }: {
  params: Promise<{ eventId: string }>;
  searchParams: Promise<{ mode?: string; view?: string; batch?: string; planVersion?: string | string[] }>;
}) {
  const [{ eventId }, query] = await Promise.all([params, searchParams]);
  const initialMode = query.mode === "practice" ? "practice" : "field";
  const fromPlan = query.planVersion;
  const planVersion = typeof fromPlan === "string" && /^[1-9]\d*$/.test(fromPlan) && Number.isSafeInteger(Number(fromPlan))
    ? Number(fromPlan) : undefined;
  const initialView = query.view === "advanced" ? "advanced" : query.view === "record" ? "record" : query.view === "compare" || query.batch ? "compare" : "record";
  return <ValidationPage key={eventId + initialMode + initialView + (query.batch ?? "")} eventId={eventId}
    initialMode={initialMode} initialView={initialView} initialBatch={query.batch} planVersion={planVersion} />;
}
