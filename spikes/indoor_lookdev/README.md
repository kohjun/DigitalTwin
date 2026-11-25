# indoor_lookdev: 고화질 실내 3D 온라인 답사 스파이크

도면, 1분 원테이크 영상, 참고 사진을 받아 로컬 PC에서 1인칭·3인칭·전체 보기로 둘러보는 실내 3D 뷰어를 만듭니다. DB·API·워커 없이 3D 품질과 뷰어를 먼저 검증하고, 승인되면 `apps/web`(`GlbPreview`, `LayoutScene`)에 옮깁니다.

## 규칙

- Phase 0–3 동안 코드와 산출물은 이 폴더에만 둡니다. `apps/api`, `apps/worker`, 마이그레이션, `packages/sim`, `packages/agent`, 기존 테스트는 고치지 않습니다. `edt_domain`, `edt_api`는 읽기 전용으로 import합니다.
- 공간 원본은 `venue.json` v1.0(`packages/domain/src/edt_domain/schema.py`) 하나입니다. 도면에 없는 값은 추측해 고정하지 않고 `config/manual_overrides.json`에서 사람이 채웁니다. 마감재·조명은 `config/style_spec.json`에 둡니다.
- 도면 기하는 알고리즘(벡터 파싱, 영상 처리)으로만 뽑습니다. 비전 모델로 도면을 읽지 않습니다.
- 단위는 1.0 = 1 m. 좌표: venue `[x, y]` + 높이 h → Blender Z-up `(x, y, h)` → glTF·Three.js Y-up `(x, h, -y)`. 변환은 `pipeline/common.py` 한곳에만 있습니다.
- 메시 이름: 고정 뼈대 `floor_*`, `wall_*`, `ceiling_*`(기존 뷰어가 `ceiling` 포함 여부로 숨김), `col_*`, `fix_*`와 가변 가구 `prop_*`를 나눕니다. 라이트맵을 구울 때 `prop_*`는 숨깁니다.
- 공개 저장소입니다. `input/`, `output/`, 실제 공간의 `config/*.json`은 커밋되지 않습니다(`.gitignore`). 템플릿 `config/*.example.json`만 커밋합니다.
- 단계마다 산출물을 검수받은 뒤 다음 단계로 넘어갑니다.

## 구조

| 경로 | 내용 | 커밋 |
| --- | --- | --- |
| `input/` | 원본: 도면, 영상, `photos/` | 안 함 |
| `config/*.example.json` | `manual_overrides`, `style_spec`, `alignment` 템플릿 | 함 |
| `config/*.json` | 실제 공간용 설정(템플릿을 복사해 채움) | 안 함 |
| `pipeline/` | uv Python 3.13 스크립트(`edt_domain`, `edt_api` import) | 함 |
| `blender/` | Blender 4.3.2 내장 Python 3.11 스크립트(bpy와 JSON만 사용). Phase 2 | 함 |
| `gs/` | 3DGS(COLMAP + Brush) 실행 스크립트. 트랙 A 채택 시 | 함 |
| `viewer/` | Vite + React + R3F 3시점 뷰어(`apps/web`과 같은 버전). Phase 3 | 함 |
| `output/` | 모든 생성물 | 안 함 |

## 입력 파일

| 파일 | 경로 | 비고 |
| --- | --- | --- |
| CAD 도면 | `input/plan.dxf` | DWG는 CAD에서 DXF로 내보내 주세요. mm 단위 권장 |
| 도면 PDF | `input/plan.pdf` | CAD에서 내보낸 벡터 PDF. 스캔본(래스터) PDF와 이미지 도면 경로는 아직 없음 |
| 원테이크 영상 | `input/walkthrough.mp4`(또는 `.mov`) | 원본 그대로(재인코딩·HDR 변환하지 않음) |
| 참고 사진 | `input/photos/*.jpg` | 원본 해상도. 파일 이름 순서는 상관없음 |

이름이 `plan.*`·`walkthrough.*`가 아니어도 `input/` 바로 아래에 그 종류 파일이 하나뿐이면 그 파일을 씁니다.

### 벡터 PDF 경로

CAD PDF는 레이어가 없고 글자가 윤곽선으로 바뀌어 있는 경우가 많아, 선 굵기·색·채움 조합(스타일)으로 벽·치수·글자를 나눕니다.

| 파일 | 내용 |
| --- | --- |
| `pipeline/pdf_plan.py` | PDF 경로(선·곡선·채움)를 스타일과 함께 페이지 좌표로 읽기 |
| `pipeline/pdf_extract.py` | 스타일 역할 추정, 축척 잠금, 문 호(경첩·문설주), 가구 분리, 벽 덩어리와 실, 문 없는 개구부, 열린 경계, 글자 덩어리 |
| `pipeline/pdf_venue.py` | venue.json 조립: 실 이름(OCR), 문, 기둥, 고정 시설, 무대 단차, 사무실 접근 제한, 소품 참고, 도면 치수 대조 |
| `pipeline/ocr.py` | 로컬 Tesseract(`C:\Program Files\Tesseract-OCR`, 언어 데이터 `var/tessdata`). 글자 윤곽만 다시 그려 읽음. 2026-11-25 사용자 허락 |

- 축척: `pdf.reference_dims_mm`(기준 치수)와 OCR로 읽은 치수를 `값 = k × 치수선 길이 + c`로 맞춥니다. c는 치수선이 끝 표시 자리만큼 짧게 그려진 상수입니다.
- 글자는 이름·종류를 붙이는 데만 쓰고, 위치·치수는 벡터에서만 가져옵니다.
- 자동으로 만든 닫는 선(`gp_*` 문 없는 개구부, `os_*` 열린 경계)은 `pdf.disable_cuts`로 끄고, 열린 경계 종류는 `partitions.<id>.type`(open·glass·wall)으로 정합니다.
- 도면에 그려진 가구는 venue.json에 넣지 않고 `output/props_reference.json`에 남깁니다(Phase 2 `prop_*` 배치 참고).

## Phase 1 실행

저장소 루트에서 실행합니다.

```powershell
uv run python spikes/indoor_lookdev/pipeline/p1_venue.py
```

```powershell
uv run python spikes/indoor_lookdev/pipeline/p1_floorplan_debug.py
```

```powershell
uv run python spikes/indoor_lookdev/pipeline/p1_frames.py
```

- `p1_venue.py`: `input/plan.dxf`(또는 `--source`)를 `output/venue.json`으로 바꿉니다. `output/venue_report.json`에 실측 대조, 미확인·경고, 필드별 출처가 남고, `output/manual_overrides.todo.json`에 이 도면 기준으로 채울 항목이 만들어집니다. 미확인 중 blocking이 있으면 Phase 2로 넘어가지 않습니다.
- `p1_floorplan_debug.py`: 원본 도면 선 위에 추출한 실·벽·문·기둥·치수(m)와 둘러보기 충돌 경계를 겹친 `output/floorplan_debug.png`를 만듭니다.
- `p1_frames.py`: 영상에서 흔들림이 적은 프레임 120–180장(`output/frames/sharp/`, 3DGS용)과 키프레임 15–25장(`output/frames/key/`, 재질·조명 분석용), 접촉 시트 `output/keyframes_sheet.png`를 만듭니다.
- `p1_style_probe.py`: 키프레임·사진의 바닥·벽·천장 영역 평균색과 광원 색온도 추정을 `output/style_probe.json`에 남깁니다. `config/style_spec.json` 초안의 보조 근거입니다.

미확인 값을 채우는 순서:

1. `config/manual_overrides.example.json`을 `config/manual_overrides.json`으로 복사합니다(또는 `output/manual_overrides.todo.json`을 복사).
2. `floorplan_debug.png`의 ID를 보며 `null`을 채웁니다.
3. `p1_venue.py`와 `p1_floorplan_debug.py`를 다시 실행합니다.

## Phase 2 실행 (트랙 B: Blender + Cycles 라이트맵)

```powershell
uv run python spikes/indoor_lookdev/pipeline/p2_room_parts.py
```

```powershell
& 'C:\tools\blender-4.3.2\blender.exe' -b --factory-startup --python spikes/indoor_lookdev/blender/build_room.py
```

```powershell
uv run python spikes/indoor_lookdev/pipeline/p2_check_uv1.py
```

```powershell
& 'C:\tools\blender-4.3.2\blender.exe' -b spikes/indoor_lookdev/output/blender/room_source.blend --python spikes/indoor_lookdev/blender/lookdev_renders.py -- --samples 256 --exposure 2.5
```

```powershell
uv run python spikes/indoor_lookdev/pipeline/p2_lookdev_sheet.py
```

- `p2_room_parts.py`: venue.json → `output/room_parts.json`(벽 띠·문 구멍·인방·걸레받이·문틀·바닥·천장·기둥·BAR·카운터·무대 단면, 덕트·레일·에어컨, 조명, 사진 맞춤 카메라, 가구 매개변수)과 `output/collision.json`(compile_space 보행 영역을 실내 기준으로 자른 충돌 경계). 천장 설비·조명·카메라는 사진을 보고 정한 추정 배치입니다.
- `blender/build_room.py`: `output/blender/room_source.blend`. 컬렉션 `static/*`(UV_Albedo 1 UV = 1 m 박스 투영 + UV_Lightmap), `props/prop_*`(베이크 때 숨김), `lights/*`(조명과 `lamp_*` 기구 메시), `cameras`.
  - 라이트맵 아틀라스 두 장: A(큰 면, 2048px)와 B(걸레받이·문틀·덕트·레일·LED 등 작은 마감재, 1024px).
  - UV1: Smart UV Project(여백 0)로 섬을 나누고 pack_islands를 아틀라스 대비 비율 여백(A 0.002, B 0.0035)으로. 섬마다 여백이 붙어 섬 사이 간격은 그 2배(A 약 8px, B 약 7px).
  - 보이지 않는 면(바닥판 아랫면·옆면, 천장판 윗면, 땅에 닿은 아랫면)은 지웁니다.
- `p2_check_uv1.py`: 아틀라스마다 객체 간 포함 겹침, 0–1 밖 UV, 섬 사이 최소 간격(px). Blender `uv.select_overlap` 결과도 함께 표시합니다.
- `blender/lookdev_renders.py`: 참고 사진 시점 4장(576×768) + 돌하우스. 대표 컷은 AgX와 Khronos PBR Neutral 두 장. `--only cam_photo1,cam_photo3`처럼 고를 수 있습니다. `p2_lookdev_sheet.py`로 비교 시트.

라이트맵 베이크와 웹 내보내기:

```powershell
& 'C:\tools\blender-4.3.2\blender.exe' -b spikes/indoor_lookdev/output/blender/room_source.blend --python spikes/indoor_lookdev/blender/bake_lightmaps.py -- --samples 512
```

```powershell
& 'C:\tools\blender-4.3.2\blender.exe' -b spikes/indoor_lookdev/output/blender/room_source.blend --python spikes/indoor_lookdev/blender/bake_textures.py
```

```powershell
& 'C:\tools\blender-4.3.2\blender.exe' -b spikes/indoor_lookdev/output/blender/room_source.blend --python spikes/indoor_lookdev/blender/export_glb.py
```

```powershell
uv run python spikes/indoor_lookdev/pipeline/p2_validate_glb.py
```

- `bake_lightmaps.py`: 가구를 숨기고 DIFFUSE(직접+간접, 색 제외)를 float로 굽고, 컴포지터 Denoise(OIDN)로 디노이즈합니다. 섬 안 픽셀의 상위 99.9%가 1.0이 되도록 scale을 곱해 sRGB 8비트 WebP로 저장합니다. Three.js에서는 `lightMapIntensity = π / scale`, `colorSpace = SRGB`, `channel = 1`, `flipY = false`.
- `bake_textures.py`: 절차 재질(플랭크·도장)을 UV0 반복 타일(basecolor, orm, normal)로 굽습니다. 타일 크기는 무늬 주기의 정수배입니다.
- `export_glb.py`: `output/web/`에 `room_static.glb`(공간별 바닥·벽·천장, 기둥, BAR, 카운터, 무대는 요소별, 작은 마감재·천장 설비·조명 기구는 묶음), `room_props.glb`(컬렉션별 빈 노드 아래 가구), 라이트맵, `collision.json`, `lightmap_manifest.json`.
- `p2_validate_glb.py`: TEXCOORD_1, 천장 노드·이름 규칙, 아틀라스 지표, venue.json 대비 바운딩 박스(1mm), 총 용량(15MB). 결과는 `output/web/validation.json`.
- `blender/preview_lightmap.py`: 내보낸 GLB를 다시 불러와 '알베도 × 라이트맵 ÷ scale'만으로 렌더해 Cycles와 비교합니다(UV1·이미지 방향 확인). 결과는 `output/lookdev/`(웹 폴더에는 두지 않음).
- `build_room.py`는 면 법선을 정리한 뒤 연결 성분마다 부호 있는 부피를 재서 안팎이 뒤집힌 성분을 바로잡고 `build_report.json`의 `normals_flipped_outward`에 남깁니다. 렌더는 양면이라 티가 안 나지만 베이크는 법선 쪽 빛만 굽기 때문입니다(홀–사무실 칸막이가 검게 구워졌던 원인).

## Phase 3 실행 (로컬 웹 뷰어)

뷰어 설정(스폰·사진 시점·환경광 발광체·가구 보조광)을 만들고 뷰어를 띄웁니다. 뷰어는 `output/web/`을 그대로 정적 파일로 서빙합니다.

```powershell
uv run python spikes/indoor_lookdev/pipeline/p3_viewer_config.py
```

```powershell
pnpm --dir spikes/indoor_lookdev/viewer install --ignore-workspace
```

```powershell
pnpm --dir spikes/indoor_lookdev/viewer dev
```

브라우저에서 http://127.0.0.1:4330 을 엽니다. 검증은 `test`(node --test, collision.ts), `typecheck`(tsc --noEmit), `build`(tsc + vite build, 결과는 `viewer/dist/`, 무시 대상)입니다.

```powershell
pnpm --dir spikes/indoor_lookdev/viewer test
```

```powershell
pnpm --dir spikes/indoor_lookdev/viewer build
```

- 시점: `1` 1인칭(눈높이 1.65 m), `2` 3인칭(1.75 m 아바타, 카메라 거리 2.5–3.0 m 휠 조절, 벽·기둥·천장 광선 스프링 암, 막히면 위로 올려 내려다봄), `3` 전체 보기(천장·조명 기구 노드 숨김, 45° 댐핑 궤도, `T` 2D 직교 탑뷰). `R`은 입구로, 사진 시점 버튼 1–4는 LookDev 카메라 위치로 순간 이동.
- 마우스(FPS/TPS 방식): 1·3인칭에서 화면을 클릭하면 포인터 락(가능하면 OS 가속 없는 원시 입력)에 들어가 마우스 이동으로 시점(1인칭)·카메라 궤도(3인칭)를 돌립니다. ESC로 해제, `3`으로 가면 자동 해제. 락 밖에서는 드래그로도 돌릴 수 있고(짧은 클릭 = 락, 끌기 = 드래그), 감도는 HUD 슬라이더. 이동은 WASD·방향키(Shift 달리기), 1인칭은 시선 기준, 3인칭은 카메라 방위 기준이며 아바타가 이동 방향을 부드럽게 봅니다.
- 충돌: `src/collision.ts`. `collision.json`(venue 좌표) 위 반경 0.35 m 원-선분 슬라이딩, 서브스텝(반경 × 0.5 이하), 서브스텝마다 3회 반복, 지름보다 좁은 틈·영역 이탈은 그 서브스텝 취소.
- 색 관리: AgX, 노출 `toneMappingExposure`(manifest 2.83). 기본 룩은 THREE.AgXToneMapping에 Blender "AgX - Medium High Contrast" 대비(중간 회색 기준 스톱 간격 1.2배)를 더한 CustomToneMapping이고, HUD에서 순수 AgX로 바꿀 수 있습니다.
- 이중 조명 방지: 구운 메시(manifest.meshes)는 라이트맵만 난반사로 쓰고 환경광 난반사·스폿 난반사·반구광을 셰이더에서 뺍니다. 환경광(PMREM Lightformer)은 반사로만, 바닥·시설은 핵심 스폿의 반사 하이라이트만 받습니다.
- 실시간 광원은 핵심 스폿 3개(전력 큰 조명 묶음, 한 공간 최대 2개) + 반구광 1개뿐이고 그림자 맵은 없습니다. 가구 발광면(아케이드·다트)은 베이크 때 숨겨져 라이트맵에 없으므로, 광원 대신 바닥·주변 벽에 얹는 가산 블렌딩 방사형 글로우 평면(전부 합쳐 드로우콜 1)으로 번짐을 냅니다.
- 가구: 환경광(난반사+반사) + 핵심 스폿 + 반구광 + 접촉 그림자(`frames=1`로 한 번만 굽고 가구만, 정적 메시는 레이어 1). 움직이지 않으므로 재질별로 합쳐 그립니다(드로우콜 118 → 16). 아바타 발밑은 원형 그림자 메시 하나.
- 성능: `dpr` 상한 1.5. 환경광·접촉 그림자·광원 구성 요소는 memo로 감싸 시점 전환·포인터 락·슬라이더로 부모가 다시 그려질 때 다시 굽지 않습니다. 드로우콜은 화면에 따라 26–67입니다(1280×800 기준).
- HUD 왼쪽 아래: 실시간 FPS(0.5초 창), 드로우콜, 삼각형, DPR·렌더 해상도, `WEBGL_debug_renderer_info`의 실제 GPU 이름. 내장 그래픽이면 Windows 그래픽 설정에서 브라우저를 고성능 GPU로 지정하라는 안내가 뜹니다.
- HUD 오른쪽 "톤 조절(디버그)": 마우스 감도·룩·노출·라이트맵 배율·반사·스폿·반구광·발광 세기·글로우를 조절하고 "값 복사"로 JSON을 넘길 수 있습니다(브라우저 localStorage에 저장).
- 개발 서버에서만 `window.__viewer`로 장면 상태를 볼 수 있습니다(자동 점검용).

## 단계

| 단계 | 내용 | 검수 산출물 |
| --- | --- | --- |
| Phase 1 | 도면 → venue.json, 프레임 선별, style_spec 초안 | `floorplan_debug.png`, `keyframes_sheet.png`, `style_spec.json` |
| Phase 2 | 트랙 B: Blender 실측 메시, UV0·UV1, 라이트맵 베이크, GLB. 트랙 A(선택): 3DGS | 4방향 테스트 렌더, 검증 스크립트 결과, 3DGS 비교 컷 |
| Phase 3 | 3시점 뷰어(1인칭: 드래그 회전 기본 + 포인터 락 토글, 3인칭 스프링 암, 돌하우스·탑뷰), `collision.ts` 시험 | 뷰어 동작 |
| Phase 4 | `apps/web` 통합 | 승인 후 |

둘러보기 충돌 경계는 시뮬레이션과 같은 `compile_space()`의 보행 영역에서 외부 출입문 바깥 2m 완충 구역을 벽 두께까지 잘라 씁니다(`common.walkthrough_region`).
