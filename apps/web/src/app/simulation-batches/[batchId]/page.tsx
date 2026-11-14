import BatchResult from "@/components/event/BatchResult";

export default async function Page({ params }: { params: Promise<{ batchId: string }> }) {
  const { batchId } = await params;
  return <BatchResult batchId={batchId} />;
}
