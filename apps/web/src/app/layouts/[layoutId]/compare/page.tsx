import { SITE_NAME } from "@/lib/brand";
import DesignComparison from "@/components/venue/DesignComparison";
import { notFound } from "next/navigation";

export const metadata = { title: `배치안 비교 · ${SITE_NAME}` };

export default async function ComparisonPage({ params, searchParams }: {
  params: Promise<{ layoutId: string }>; searchParams: Promise<{ revision?: string | string[] }>;
}) {
  const { layoutId } = await params;
  const { revision } = await searchParams;
  if (revision !== undefined && (typeof revision !== "string" || !/^\d+$/.test(revision) || !Number.isSafeInteger(Number(revision)))) notFound();
  return <DesignComparison key={layoutId + ":" + (revision ?? "latest")} layoutId={layoutId} initialRevision={revision === undefined ? undefined : Number(revision)} />;
}
