import { SITE_NAME } from "@/lib/brand";
import ReconstructionViewer from "./ReconstructionViewer";

export const metadata = { title: `여러 구간 둘러보기 · ${SITE_NAME}` };

export default async function ReconstructionPage({ searchParams }: { searchParams: Promise<{ scene?: string }> }) {
  const joinus = process.env.NODE_ENV === "development" && (await searchParams).scene === "joinus";
  return <ReconstructionViewer key={String(joinus)} joinus={joinus} />;
}
