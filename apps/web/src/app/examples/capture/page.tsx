import { SITE_NAME } from "@/lib/brand";
import CaptureViewer from "./CaptureViewer";

export const metadata = { title: `실촬영 공간 체험 · ${SITE_NAME}` };

export default async function CapturePage({ searchParams }: { searchParams: Promise<{ scene?: string }> }) {
  const joinus = process.env.NODE_ENV === "development" && (await searchParams).scene === "joinus";
  return <CaptureViewer key={String(joinus)} joinus={joinus} />;
}
