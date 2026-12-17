import { SITE_NAME } from "@/lib/brand";
import ExampleTour from "@/components/venue/ExampleTour";

export const metadata = { title: `공간 예제 둘러보기 · ${SITE_NAME}` };

export default async function ExamplePage({ params, searchParams }: {
  params: Promise<{ slug: string }>; searchParams: Promise<{ floor?: string | string[]; walk?: string; cm?: string }>;
}) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const floorId = typeof query.floor === "string" ? query.floor : undefined;
  const building = query.walk === "building";
  const trialCm = query.cm == null ? undefined : Number(query.cm);
  return <ExampleTour key={JSON.stringify([slug, floorId, building, trialCm])} slug={slug} floorId={floorId} building={building} trialCm={trialCm} />;
}
