import PlaybackApp from "@/components/PlaybackApp";

export default async function Page({ params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params;
  return <PlaybackApp runUrl={`/api/v1/simulation-runs/${runId}/playback`} title="시뮬레이션 결과" missingHint="재생 파일을 찾을 수 없습니다. 실행이 끝났는지 확인하세요." />;
}
