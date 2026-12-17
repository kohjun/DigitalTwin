import OperationsPlanPage from "@/components/event/OperationsPlanPage";

type Props = {
  params: Promise<{ eventId: string }>;
  searchParams: Promise<{ version?: string | string[] }>;
};

export default async function Page({ params, searchParams }: Props) {
  const [{ eventId }, { version: value }] = await Promise.all([params, searchParams]);
  const version = typeof value === "string" && /^[1-9]\d*$/.test(value) ? Number(value) : undefined;
  const invalid = value !== undefined && (!version || !Number.isSafeInteger(version));
  return <OperationsPlanPage key={`${eventId}-${value ?? "latest"}`} eventId={eventId} version={version} invalid={invalid} />;
}
