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

## 단계

| 단계 | 내용 | 검수 산출물 |
| --- | --- | --- |
| Phase 1 | 도면 → venue.json, 프레임 선별, style_spec 초안 | `floorplan_debug.png`, `keyframes_sheet.png`, `style_spec.json` |
| Phase 2 | 트랙 B: Blender 실측 메시, UV0·UV1, 라이트맵 베이크, GLB. 트랙 A(선택): 3DGS | 4방향 테스트 렌더, 검증 스크립트 결과, 3DGS 비교 컷 |
| Phase 3 | 3시점 뷰어(1인칭: 드래그 회전 기본 + 포인터 락 토글, 3인칭 스프링 암, 돌하우스·탑뷰), `collision.ts` 시험 | 뷰어 동작 |
| Phase 4 | `apps/web` 통합 | 승인 후 |

둘러보기 충돌 경계는 시뮬레이션과 같은 `compile_space()`의 보행 영역에서 외부 출입문 바깥 2m 완충 구역을 벽 두께까지 잘라 씁니다(`common.walkthrough_region`).
