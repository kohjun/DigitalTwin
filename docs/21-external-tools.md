# Phase 3D · 프로젝트별 외부 AI 연결

내 프로젝트에 저장한 배치 중 한 공간의 여러 안을 외부 AI에서 읽고 비교할 수 있다. 이동·회전과 기본 가구의 개별 디자인 변경을 먼저 미리 본다. 웹에서 연결을 발급한 사람이 제안을 승인하면 해당 배치에 새 버전이 생긴다. 미리보기와 제안 접수만으로 원본은 바뀌지 않는다.

## 연결하기

1. **내 프로젝트 → 외부 AI 연결**에서 연결 이름을 적고 **토큰 발급**을 누른다. 팀 소유자와 편집자가 사용할 수 있다. 연결은 한 프로젝트에만 적용되며 7일 후 만료된다.
2. 토큰은 발급 직후에만 확인할 수 있다. MCP 클라이언트의 비밀 설정에 저장하고 **보관 완료**를 누른다. 대화창, 저장소, 공유 링크에 토큰을 넣지 않는다.
3. **MCP 연결 방법**을 열고 표시되는 서버 주소와 팀 ID를 확인한다. Python 3.13과 uv를 사용할 수 있는 환경에서 DreyfussLab 저장소 루트를 작업 폴더로 잡고 아래 명령을 실행하는 로컬 stdio 서버를 등록한다. MCP 클라이언트가 별도 필드를 요구할 경우 실행 파일은 `uv`, 인수는 `run`, `--extra`, `mcp`, `python`, `-m`, `edt_agent.mcp_server` 순서다.

```sh
uv run --extra mcp python -m edt_agent.mcp_server
```

| 서버 환경 변수 | 값 |
|---|---|
| `DREYFUSSLAB_API_URL` | 연결 화면의 주소. 로컬 웹 예시는 `http://localhost:4310/api`이며 직접 API 주소도 지원한다. 마지막에 `/v1`을 붙이지 않는다. 로컬 외에는 HTTPS 주소를 사용한다. |
| `DREYFUSSLAB_WORKSPACE_ID` | 연결을 발급한 워크스페이스 UUID |
| `DREYFUSSLAB_TOKEN` | 발급 시 한 번 표시된 토큰 |

[로컬 연결 프로그램](../packages/agent/src/edt_agent/mcp_server.py)은 [공식 Python SDK 1.x](https://github.com/modelcontextprotocol/python-sdk/tree/v1.x)를 사용한다. 도구의 입력에는 토큰, 계정 비밀번호, 브라우저 쿠키를 넣지 않는다. 클라이언트별 자동 등록이나 원격 MCP 호스팅은 제공하지 않는다.

## 첫 작업

외부 AI에 다음과 같이 요청해 볼 수 있다.

> 이 공간의 배치 두 개를 비교해 줘. 첫 번째 안의 입구 쪽 의자 하나를 X 방향으로 40cm 옮겼을 때 어느 물품이 겹치는지 먼저 알려 줘. 오류가 없으면 검토할 제안으로 보내 줘.

1. `list_layouts`로 해당 프로젝트의 배치와 현재 버전을 확인한다. `inspect_layout`에서 물품 ID와 중심 좌표, 통로와 좌석 진단을 본다. 화면의 지시 대상이 모호하면 물품 ID를 먼저 확인한다.
2. `compare_layouts`는 두 안의 좌석 수, 접근 가능한 좌석, 보행 면적 등의 차이를 두 번째 안에서 첫 번째 안을 뺀 값으로 반환한다. `same_floor_version`이 거짓이면 서로 다른 공간 버전이나 층이다.
3. `preview_changes`에 한 번에 물품 1~20개를 지정한다. `dx_m`, `dy_m`은 평면 기준 상대 이동 거리이고 `rotation_deg`는 상대 회전 각도다. 같은 물품의 이동과 회전을 한 항목에 넣는다. 직사각형은 이동과 회전, 원형은 이동을 지원한다. 다각형은 편집 대상에서 제외한다.
4. `report.blocked`가 참이면 `report.issues`에서 사유를 확인하고 다시 미리 본다. 오류가 없고 사용자가 요청했다면 미리보기의 입력을 유지하고 `preview_id`, `request_id`를 붙여 `submit_proposal`로 보낸다.
5. 웹에서 **내 프로젝트 → 외부 AI 연결 → 제안 새로고침**을 선택한다. 배치 이름과 기준 버전, 각 물품의 위치와 회전 변경, 진단을 확인하고 **승인하고 저장** 또는 **거절**을 누른다. 외부 도구에서는 `proposal_status`로 결과를 확인한다. 상태는 `pending`, `approved`, `rejected` 중 하나다.

## Phase 13 · 기본 가구의 디자인 제안

`inspect_layout`에서 `can_customize`가 참인 가구만 디자인을 바꿀 수 있다. `furniture_design`에는 현재 개별 설정이 있는 경우에만 해당 값이 표시된다. 직접 업로드한 모델과 다각형 가구는 제외한다.

예를 들어 의자 한 개를 40cm 옮기며 스타일·재질·본체 색상을 바꾸는 요청은 `changes` 배열에 아래 항목을 넣는다.

```json
{
  "object_id": "chair",
  "dx_m": 0.4,
  "furniture_design": {"style": "modern", "material": "oak", "color": "#CCAA88"}
}
```

디자인만 바꿀 때는 `dx_m`을 생략한다. 기존 재질과 색상을 유지하고 싶다면 `style`만 보낸다. 개별 설정은 미리보기와 웹의 승인 화면에서 변경 전후를 확인할 수 있다. 이미 발행한 사양서는 그대로 남는다.

| 필드 | 지원 값 |
|---|---|
| `style` | `natural`, `modern`, `lounge`, `gallery` |
| `material` | `oak`, `linen`, `stone`, `concrete`, `metal`, `leather` |
| `color` | `#RRGGBB` |

[설정 규격](../packages/domain/src/edt_domain/schema.py)과 [지원 가구 검사](../packages/domain/src/edt_domain/commands.py)는 웹과 외부 도구에서 공유한다. [연동 시험](../apps/api/tests/test_external_tools.py)은 실제 로컬 MCP 클라이언트가 가구를 이동하면서 디자인을 제안하고 승인 후 다시 조회하는 경로를 포함한다.

## HTTP API

[외부 API](../apps/api/src/edt_api/external_tools.py)는 모든 호출에 `Authorization: Bearer <token>`과 `X-Workspace-Id: <workspace_id>`를 요구한다. POST 본문은 JSON이다.

| 경로 | 입력 |
|---|---|
| GET `/v1/external/layouts` | 없음 |
| POST `/v1/external/inspect` | `layout_id`, `base_revision` |
| POST `/v1/external/compare` | 위 두 필드를 담은 `first`, `second` |
| POST `/v1/external/preview` | `layout_id`, `base_revision`, `changes` |
| POST `/v1/external/proposals` | 미리보기 입력과 `preview_id`, 호출자가 만든 UUID `request_id`. MCP에서는 미리보기가 UUID를 생성한다. |
| GET `/v1/external/proposals/{request_id}` | 같은 연결에서 발급된 요청 ID |

미리보기 본문의 예시는 다음과 같다. 배치 ID와 버전, 물품 ID를 조회 결과로 바꿔서 보낸다.

```json
{
  "layout_id": "00000000-0000-0000-0000-000000000001",
  "base_revision": 1,
  "changes": [{"object_id": "chair", "dx_m": 0.4}]
}
```

연결 오류 후 제안을 재시도할 때는 같은 요청 ID와 본문을 유지한다. 동일한 제안은 기존 처리 결과를 반환한다. 다른 내용에 같은 ID를 쓰거나 배치가 바뀌면 409가 반환된다. 최신 버전을 다시 조회하고 미리보기부터 새로 진행한다. 승인할 때도 공간 버전과 검증 결과를 대조한다. 웹 편집과 [같은 명령과 배치 검증](../apps/api/src/edt_api/events.py)을 사용하며 승인 결과와 새 리비전은 함께 저장된다.

## 접근 범위와 운영

- 외부에는 배치 이름, 버전, 공간 범위, 가구 ID·이름·위치·치수·개별 디자인, 좌석과 통로 진단 등이 전달된다. 이름에 개인 정보를 담았다면 연결 전에 확인한다. 사진, 영상, 도면 원본, 대화 내역, 내부 세션, 모델 파일은 도구 응답에서 제외한다.
- 토큰으로 직접 승인하거나 공개 링크를 만들거나 유료 시뮬레이션을 실행할 수 없다. **연결 해지**를 누르면 토큰과 해당 연결의 검토 기록을 삭제한다. 이미 승인해 저장한 배치는 유지된다. 열람 전용 전환과 팀원 삭제도 연결을 철회한다.
- [등록 및 권한 확인](../apps/api/src/edt_api/external_access.py)과 [등록부 마이그레이션](../apps/api/migrations/versions/f84ca0d31b6e_external_access.py)을 함께 적용한다. 리비전은 `f84ca0d31b6e`다. 기존 서버는 운영 반영 전 대상 DB와 백업을 확인하고 마이그레이션을 적용해야 한다.
- [실제 stdio 통합 시험](../apps/api/tests/test_external_tools.py)은 선택 의존성 `mcp`와 격리된 PostgreSQL 테스트 DB가 있는 환경에서 실행한다. 같은 의자를 웹과 MCP로 이동해 좌표와 충돌 진단을 대조하고, 사용자가 승인한 뒤 결과와 접근 철회를 확인한다.
