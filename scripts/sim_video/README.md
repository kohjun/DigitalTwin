# Live 3D Event Simulation Video Renderer (Nyxera-Style 1080p 60fps MP4)

행사 시뮬레이션 재생 화면(`/simulations/<runId>` 또는 `/playback`)을 **단일 아이소메트릭 카메라(컷 없음, 아크 글라이드)** + **소프트웨어 커서 클릭 연출** + **코드 합성 `-14 LUFS` 오디오 트랙**이 포함된 1920×1080 60fps H.264 MP4 브리핑 영상으로 자동 렌더링합니다.

## 최초 1회 설치
```powershell
Set-Location scripts/sim_video
npm install
```
*(시스템에 설치된 Chrome 또는 Edge를 그대로 사용하므로 별도 300MB 브라우저 다운로드가 필요 없습니다.)*

## 사용 예시
```powershell
# 파티룸 60명 행사 30초 60fps 1080p MP4 + 컨택트 시트 생성
node scripts/sim_video/render_video.mjs `
  --url http://localhost:4310/simulations/<runId> `
  --out output/party_briefing.mp4 `
  --duration 30 --fps 60 --mood saas

# 빠른 20초 30fps 프리뷰
node scripts/sim_video/render_video.mjs `
  --url http://localhost:4310/playback `
  --out output/sample_preview.mp4 `
  --duration 20 --fps 30 --mood saas
```

## 옵션
- `--url`: 시뮬레이션 재생 URL (`/simulations/<runId>` 또는 `/playback`)
- `--out`: 출력 MP4 경로 (`<out>_contact_sheet.png` 3×3 요약 시트도 함께 생성)
- `--duration`: 영상 길이(초, 기본 `30`)
- `--fps`: 프레임 속도(기본 `60`)
- `--mood`: `saas` (모던 신스 패드 + UI 클릭 + 글라이드 스웰, `-14 LUFS`), `minimal` (UI 클릭·글라이드만), `silent` (무음)
