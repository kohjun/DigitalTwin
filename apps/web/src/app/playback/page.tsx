import PlaybackApp from "@/components/PlaybackApp";
import { redirect } from "next/navigation";
import playbackCases from "./cases.json";

const ALLOWED_RUN = /^[a-z0-9][a-z0-9_-]{0,40}$/;
const cases = new Map(Object.entries(playbackCases));

export default async function Page({ searchParams }: { searchParams: Promise<{ run?: string; title?: string }> }) {
  const { run, title } = await searchParams;
  const slug = run && ALLOWED_RUN.test(run) ? run : "m0";
  const reference = cases.get(slug);
  if (process.env.NODE_ENV === "production") redirect(reference?.publicPath ?? "/examples/hall-terrace");
  const label = title || reference?.title || (slug === "m0" ? "샘플 시뮬레이션" : "시뮬레이션 재생");
  return <PlaybackApp runUrl={`/runs/${slug}`} title={label} tourObjectIds={reference?.tourObjectIds}
    presetDefaults={reference?.presetDefaults} />;
}
