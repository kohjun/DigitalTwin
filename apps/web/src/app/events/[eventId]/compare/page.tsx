import CompareBatches from "@/components/event/CompareBatches";

export default async function Page({ params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  return <CompareBatches eventId={eventId} />;
}
