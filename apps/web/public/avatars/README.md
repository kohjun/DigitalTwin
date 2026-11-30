# Custom Blender 3D Avatars (`.glb`)

행사 시뮬레이션의 참가자·스태프 캐릭터는 기본으로 내장된 미니멀 3D 토이 스케일 캐릭터를 사용합니다.
Blender로 직접 모델링한 캐릭터로 바꾸고 싶다면 이 폴더(`apps/web/public/avatars/`)에 아래 파일명으로 `.glb`를 저장하고 `manifest.json`에 등록하세요.

## 권장 내보내기 규칙 (Blender → glTF 2.0 `.glb`)
- **크기**: 높이 `1.68 m` (원점은 발바닥 중앙 `Z = 0`, 전방 `-Y` / glTF `+Y Up`)
- **삼각형 수**: 참가자 1명당 `1,500` 이하 (50~300명 60fps 인스턴싱 권장)
- **마감**: Principled BSDF Roughness `0.55~0.75`의 매트/새틴 톤(Neutral Tone Mapping 최적화)

## `manifest.json` 예시
```json
{
  "participant": "/avatars/participant.glb",
  "staff": "/avatars/staff.glb"
}
```
