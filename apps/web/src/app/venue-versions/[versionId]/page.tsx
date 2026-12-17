import Tracer from "@/components/venue/Tracer";

export default async function Page({ params, searchParams }: {
  params: Promise<{ versionId: string }>; searchParams: Promise<{ floor?: string | string[] }>;
}) {
  const [{ versionId }, query] = await Promise.all([params, searchParams]);
  const floorId = typeof query.floor === "string" ? query.floor : undefined;
  return <Tracer key={JSON.stringify([versionId, floorId])} versionId={versionId} floorId={floorId} />;
}
