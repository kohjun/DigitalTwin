import { SITE_NAME } from "@/lib/brand";
import { notFound } from "next/navigation";
import SharedTour from "@/components/workspace/SharedTour";

export const metadata = { title: `고객 화면 미리보기 · ${SITE_NAME}`, robots: { index: false, follow: false } };

function layoutPin(value: string) {
  const match = /^([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}):(\d+)$/i.exec(value);
  if (!match || !Number.isSafeInteger(Number(match[2]))) notFound();
  return { layout_id: match[1], revision: Number(match[2]) };
}

export default async function PreviewPage({ params, searchParams }: {
  params: Promise<{ layoutId: string; revision: string }>;
  searchParams: Promise<{ review?: string; include?: string | string[]; include_cad_reference?: string; include_panorama?: string; alternative?: string | string[]; option?: string | string[] }>;
}) {
  const { layoutId, revision } = await params;
  if (!/^\d+$/.test(revision) || !Number.isSafeInteger(Number(revision))) notFound();
  const { review, include, include_cad_reference, include_panorama, alternative, option } = await searchParams;
  if (typeof alternative !== "string" && alternative !== undefined) notFound();
  if (option !== undefined && option !== "a" && option !== "b") notFound();
  if (option === "b" && !alternative) notFound();
  const values = typeof include === "string" ? [include] : include ?? [];
  return <SharedTour key={JSON.stringify([layoutId, revision, values, include_cad_reference, include_panorama, alternative, option, review])} initialOption={option} preview={{
    includePanorama: include_panorama === "1" && !values.length && !alternative,
    layoutId, revision: Number(revision), allowReview: review === "1", includeCad: include_cad_reference === "1",
    pins: values.map(layoutPin), alternative: alternative !== undefined ? layoutPin(alternative) : undefined,
  }} />;
}
