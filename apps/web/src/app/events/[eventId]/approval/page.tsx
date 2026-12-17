import BookingApprovalReport from "@/components/event/BookingApprovalReport";

export default async function Page({ params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  return <BookingApprovalReport key={eventId} eventId={eventId} />;
}
