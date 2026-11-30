# 실내 둘러보기 본체 통합 (Phase 4)

`spikes/indoor_lookdev`에서 검증한 3시점 둘러보기(1인칭·3인칭·돌하우스, 포인터 락, 원-선분 충돌)를 본체(`apps/web`, `apps/api`, `packages/domain`)로 옮기는 설계입니다. 스파이크 Phase 0–3은 `spike/indoor-lookdev` 브랜치에 있고, 이 작업은 거기서 딴 `feat/indoor-walkthrough`에서 단계별로 검수받으며 진행합니다. 고화질 에셋은 1단계 정적 번들 방식으로 시작합니다.

## 1. 구성

`apps/web/src/components/walkthrough/` 아래에 스파이크 코드를 옮기고, 기존 파일에는 진입점만 붙입니다.

| 파일 | 내용 |
| --- | --- |
| `collision.ts`, `collision.test.ts` | 스파이크 그대로. `node --test`로 시험(`test:walk` 스크립트, `allowImportingTsExtensions`) |
| `WalkthroughView.tsx` | 진입점. `source`, `initialMode`, `onClose`. 캔버스, 시점 상태, 포인터 락, HUD |
| `Player.tsx`, `Dollhouse.tsx`, `pointerLock.ts`, `input.ts` | 1·3인칭(스프링 암, 막히면 카메라를 올려 내려다봄), 돌하우스 궤도·탑뷰 |
| `isolate.ts` | GLTF 격리 복제, 재질 분류, 가구 재질별 합치기(3절) |
| `profiles/baked.ts` | 라이트맵 셰이더 패치, AgX Medium High Contrast, 환경광, 핵심 스폿 3 + 반구광, 발광 글로우 |
| `profiles/whitebox.ts` | 기존 조명(ambient + directional) 그대로, 셰이더 패치 없음 |
| `WalkHud.tsx` | 앱 디자인 토큰으로 다시 그린 HUD. 디버그 패널은 개발 모드에서만 |

```ts
type WalkSource = {
  glb: { static: string; props?: string }
  manifest?: LightmapManifest   // 있으면 baked, 없으면 whitebox
  config?: ViewerConfig         // 스폰·사진 시점·환경광 발광체
  walk: WalkthroughDoc          // API: 충돌 다각형 + 스폰 + 경계 + 지오메트리 해시
  layout?: LayoutDoc            // 있으면 배치 시설물 박스를 그림(충돌은 walk에 이미 반영)
}
```

`GlbPreview`에는 "모델 확인 / 둘러보기" 전환을 붙입니다. 기존 궤도 보기가 기본이고, 둘러보기는 `next/dynamic`(ssr: false)으로 필요할 때만 불러옵니다.

## 2. 화이트박스 폴백

manifest가 없거나 manifest의 노드에 UV1이 없으면 whitebox로 내려갑니다. 조명·톤은 기존 `GlbPreview`와 같고, 환경광·스폿·글로우·가구 합치기는 끕니다. 도메인 GLB 노드 이름(`walls`, `columns`, `ceiling`)이 스프링 암 대상 정규식 `^(wall|col|ceiling)`과 돌하우스 천장 숨김 규칙에 그대로 맞습니다. 스폰·경계는 API가 주고, API가 실패하면 가장 큰 공간 중심과 GLB 바운딩 박스로 시작하며 HUD에 안내합니다.

## 3. LayoutScene과 캐시 격리

- 처음 계획은 `LayoutScene.tsx`를 바꾸지 않는 것이었지만, 4-4 이후 "3D 렌더" 보기(고화질 번들을 편집 화면에 얹음)와 공용 소품 모델(`components/three/PropModels.tsx`) 때문에 `LayoutScene`도 바뀌었습니다. 편집 기능(1.4m 컷어웨이, Slab, 끌어 옮기기)은 그대로입니다. 둘러보기 진입점은 `LayoutEditor` 시점 전환 옆 "현재 배치 그대로 둘러보기" 버튼입니다.
- 둘러보기 중에는 `LayoutEditor`가 같은 자리에 `LayoutScene` 대신 `WalkthroughView`를 렌더합니다. WebGL 컨텍스트가 하나뿐이라 같은 객체를 두 캔버스가 다투지 않습니다.
- `isolate(gltf)`: `gltf.scene`을 직접 올리지 않고 `scene.clone(true)` 후 재질을 중복 없이 `clone()`합니다. 복제 재질은 `clippingPlanes = null`, `side`는 `gltf.parser.associations`로 찾은 원본 glTF `doubleSided`, 모든 노드 `visible = true`로 되돌립니다. 지오메트리·텍스처는 읽기 전용으로만 공유하고, 언마운트 때 복제 재질과 합친 지오메트리만 해제합니다. 개발 모드에서 원본 재질이 바뀌면 경고합니다.
- **배치안에서 들어갈 때(`layout`이 있을 때) 고화질 번들의 기본 가구(`room_props.glb`)는 숨긴 채 시작합니다.** 사용자가 배치한 `layout.objects`와 겹치지 않게 하려는 것입니다. HUD에는 "기존 가구 표시" 토글만 둡니다. 가구 접촉 그림자도 가구를 켤 때만 굽습니다.

## 4. 충돌 경계 데이터 흐름 (4-1 구현)

```
LayoutEditor(doc, revision)
  → GET /v1/layouts/{id}/walkthrough?revision=N
      compile_space(venue, head_doc)        # blocks_walking 시설물·door_states 반영
      → walkthrough_region(venue, compiled) # 외부 문 완충 구역을 벽 두께까지 자름
      → WalkthroughDoc
  → collision.ts createWorld() + LayoutObjects(doc.objects, 클릭 불가)
```

- `LayoutObjects`는 편집기와 같은 소품 모델(`PropModels` 프리셋, 카탈로그 GLB, 사용자 업로드 GLB)로 그리고, 그 메시를 충돌체로 넘깁니다. 바닥 구역(`blocks_walking: false`이고 높이 5cm 이하)은 반투명으로만 그리고 충돌에서 뺍니다.

- 도메인 `edt_domain/walkthrough.py`: `build_walkthrough(venue, layout=None) -> WalkthroughDoc`, `walkthrough_region`, `spawn_hint`, `geometry_digest`.
  - `polygons`: `[{outer, holes}]`, venue (x, y) 미터, 고리는 닫지 않음(스파이크 `collision.json`과 같은 형식).
  - `spawn`: 주 출입구로 들어와 그 공간이 20㎡ 미만이면 이어진 가장 큰 공간의 문을 1.2m 들어선 위치(벽에서 0.5m 이상), 문 안쪽 ±75°에서 시야 부채꼴 평균 거리가 가장 긴 방향. 배치안에서 닫힌 문은 지나가지 않습니다.
  - 공간 구조 오류(G-*)만 막고, 배치안 검증 오류(L-*)는 막지 않습니다. 입구에서 닿지 않는 영역은 compile_space 규칙대로 빠집니다.
- API(읽기 전용, DB 변경 없음): `GET /v1/venue-versions/{id}/walkthrough`(배치 없음), `GET /v1/layouts/{id}/walkthrough?revision=N`(head와 다르면 409). 응답은 `{ revision, walkthrough }`, 구조 오류는 422.
- 충돌 반경 0.35m는 뷰어 원이 맡습니다. compile_space 보행 영역은 여유 폭을 빼지 않은 영역입니다.

## 5. 고화질 에셋 단계

| | 1단계: 정적 번들(지금) | 2a: 번들 업로드 | 2b: 워커 자동 베이크 |
| --- | --- | --- | --- |
| 방식 | 스파이크 `output/web` → `apps/web/public/walkthrough/<slug>/`, `index.json`이 `venue_version_id → slug` | 오프라인 결과 zip을 `VenueAsset kind="walk_bundle"`로 업로드, API가 검증 후 풀어 둠 | 워커가 Blender(GPU)로 build → bake → export → validate, `DerivedArtifact kind="walk_bundle"` |
| DB·워커 | 변경 없음 | 마이그레이션 없음(kind가 문자열), 업로드·파일 제공 엔드포인트 | 작업 상태 테이블(마이그레이션), GPU 워커 |
| 한계 | 수동, 인증 없음, 이 PC 전용 | 사람이 파이프라인을 돌림 | 베이크 3–5분, style_spec 입력 UI 필요 |

**번들 일치 확인**: `bundle.json`에 번들을 만든 venue 지오메트리의 `geometry_digest`를 넣고, 본체 버전의 `walkthrough.geometry_sha256`과 다르면 경고 후 화이트박스로 내려갑니다. `geometry_digest`는 키를 정렬하고 모든 실수를 1mm 단위 정수로 반올림한 뒤 해시하며, 서술용 키(`name`, `label`, `origin_note`, `note(s)`, `description`, `source`)는 뺍니다. 그래서 JSON 키 순서, `20` vs `20.0`, 1e-5m 수준 오차, 이름 변경으로는 폴백되지 않고, 2mm 이동이나 천장 높이 변경은 다르게 나옵니다. 1mm 경계(x.xxx5)에 걸친 값은 아주 작은 오차로도 반올림 방향이 바뀔 수 있습니다. `public/walkthrough/`는 `public/runs/`처럼 gitignore합니다.

## 6. 진행 순서

| 단계 | 내용 | 상태 |
| --- | --- | --- |
| 4-1 | `edt_domain/walkthrough.py` + 읽기 전용 GET 2개 + 시험 + openapi 타입 | 완료 (7346ed5) |
| 4-2 | `components/walkthrough/` 이식, `collision.ts` 시험, 개발용 `/walkthrough?bundle=` 페이지. `apps/web/tsconfig.json`에 `allowImportingTsExtensions`를 넣은 뒤 `pnpm --filter web build`(Next 프로덕션 빌드)까지 확인 | 완료 (bd0b630) |
| 4-3 | `GlbPreview` 둘러보기(화이트박스 폴백 검증) | 완료. 3D 소품 카탈로그·편집기 렌더 보기와 한 커밋 |
| 4-4 | `LayoutEditor` "현재 배치 그대로 둘러보기"(배치 소품·충돌, 기본 가구 숨김 + "기존 가구 표시" 토글) | 완료. `LayoutScene`은 3절대로 바뀜 |
| 4-5 | 고화질 번들 1단계(내보내기 스크립트, `index.json`, `bundle.json` 지오메트리 해시 비교) | 진행 중. 웹 조회(`resolveVenueBundle`)는 4-3·4-4와 함께 커밋, 실제 공간 번들 등록 스크립트는 실측값이 들어 있어 로컬에만 둠(gitignore) |
