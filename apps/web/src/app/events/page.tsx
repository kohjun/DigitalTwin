import EventList from "@/components/event/EventList";

export default async function Page({ searchParams }: { searchParams: Promise<{ approved?: string | string[] }> }) {
  const { approved } = await searchParams;
  const source = Array.isArray(approved) ? approved[0] : approved;
  return <EventList key={source ?? "events"} initialApproval={source} />;
}
