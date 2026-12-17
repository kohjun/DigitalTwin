import { SITE_NAME } from "@/lib/brand";
import RehearsalStudio from "@/components/rehearsal/RehearsalStudio";

export const metadata = { title: `행사 리허설 · ${SITE_NAME}` };

export default async function Page({ params }: { params: Promise<{ layoutId: string }> }) {
  const { layoutId } = await params;
  return <RehearsalStudio key={layoutId} layoutId={layoutId} />;
}
