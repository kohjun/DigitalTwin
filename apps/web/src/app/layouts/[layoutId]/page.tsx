import LayoutEditor from "@/components/event/LayoutEditor";

export default async function Page({ params }: { params: Promise<{ layoutId: string }> }) {
  const { layoutId } = await params;
  return <LayoutEditor key={layoutId} layoutId={layoutId} />;
}
