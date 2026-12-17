"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { TextInput } from "@/components/ui/Form";
import { parseScreenVideo } from "@/lib/screenVideo";
import "./screen-video.css";

export function ScreenVideoForm({ saved, busy, webgl, save, play }: {
  saved?: string | null;
  busy: boolean;
  webgl: boolean;
  save: (link: string | null) => Promise<boolean>;
  play: () => void;
}) {
  const [value, setValue] = useState(saved ?? "");
  const [error, setError] = useState("");
  const link = value.trim();
  const changed = link !== (saved ?? "");
  const video = parseScreenVideo(link);
  async function submit() {
    if (!video) {
      setError("YouTube 영상 주소나 HTTPS로 시작하는 MP4·WebM 파일 주소를 입력하세요.");
      return;
    }
    if (changed && !(await save(link))) return;
    if (webgl) play();
  }
  return <form className="screen-link" aria-label="빔프로젝터 영상" onSubmit={e => { e.preventDefault(); void submit(); }}>
    <TextInput label="영상 링크" name="video_url" inputMode="url" autoComplete="off" spellCheck={false}
      value={value} maxLength={2048} placeholder="https://youtu.be/…" error={error}
      onChange={e => { setValue(e.target.value); setError(""); }}
      help="YouTube 또는 MP4·WebM 직접 링크를 붙여 넣으세요. 링크는 배치 이력에 저장됩니다." />
    {error && <span className="screen-link-alert" role="alert">{error}</span>}
    <div className="screen-link-actions">
      <Button variant="primary" type="submit" disabled={busy || (!webgl && !changed)}>
        {webgl ? changed ? "저장 후 재생" : "스크린 재생" : "링크 저장"}
      </Button>
      {changed && webgl && <Button disabled={busy} onClick={() => {
        if (video) void save(link);
        else setError("유효한 YouTube 또는 MP4·WebM 링크를 입력하세요.");
      }}>저장만</Button>}
      {saved && <Button disabled={busy} onClick={() => void save(null)}>연결 해제</Button>}
    </div>
    {video?.kind === "youtube" && <small>퍼가기가 제한된 영상은 <a href={link} target="_blank" rel="noopener noreferrer">YouTube에서 열기 ↗</a></small>}
    {!webgl && <small>스크린 재생에는 WebGL이 필요합니다.</small>}
  </form>;
}
