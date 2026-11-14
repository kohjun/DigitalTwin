import Tracer from "@/components/venue/Tracer";

export default async function Page({ params }: { params: Promise<{ versionId: string }> }) {
  const { versionId } = await params;
  return <Tracer versionId={versionId} />;
}
