import LayoutOptimizer from "@/components/event/LayoutOptimizer";

export default async function Page({ params }: { params: Promise<{ layoutId: string }> }) {
  const { layoutId } = await params;
  return <LayoutOptimizer layoutId={layoutId} />;
}
