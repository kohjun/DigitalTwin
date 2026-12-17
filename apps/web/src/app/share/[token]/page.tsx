import { SITE_NAME } from "@/lib/brand";
import { notFound } from "next/navigation";
import SharedTour from "@/components/workspace/SharedTour";

export const metadata = { title: `공유 공간 둘러보기 · ${SITE_NAME}`, robots: { index: false, follow: false }, referrer: "no-referrer" as const };

export default async function SharePage({ params, searchParams }: {
  params: Promise<{ token: string }>; searchParams: Promise<{ option?: string | string[] }>;
}) {
  const { token } = await params;
  const { option } = await searchParams;
  if (option !== undefined && option !== "a" && option !== "b") notFound();
  return <SharedTour key={token + (option ?? "")} token={token} initialOption={option} />;
}
