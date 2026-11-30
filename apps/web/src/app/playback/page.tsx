import PlaybackApp from "@/components/PlaybackApp";

const ALLOWED_RUN = /^[a-z0-9][a-z0-9_-]{0,40}$/;

export default async function Page({ searchParams }: { searchParams: Promise<{ run?: string; title?: string }> }) {
  const { run, title } = await searchParams;
  const slug = run && ALLOWED_RUN.test(run) ? run : "m0";
  const label = title || (slug === "m0" ? "샘플 시뮬레이션" : "시뮬레이션 재생");
  return <PlaybackApp runUrl={`/runs/${slug}`} title={label} />;
}
