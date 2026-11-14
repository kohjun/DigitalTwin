import ValidationPage from "@/components/event/ValidationPage";

export default async function Page({ params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  return <ValidationPage eventId={eventId} />;
}
