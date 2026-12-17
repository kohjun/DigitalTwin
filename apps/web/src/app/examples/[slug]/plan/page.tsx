import { SITE_NAME } from "@/lib/brand";
import TrialPlan from "@/components/venue/TrialPlan";

export const metadata = { title: `실측 배치 체험 · ${SITE_NAME}` };

export default async function TrialPage({ params, searchParams }: {
  params: Promise<{ slug: string }>; searchParams: Promise<{ cm?: string }>;
}) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  return <TrialPlan key={slug} slug={slug} initialCm={query.cm == null ? undefined : Number(query.cm)} />;
}
