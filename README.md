# AI Event Digital Twin

실제 행사장을 실측 기반으로 디지털화하고, 배치안을 가상 참가자로 미리 실행해 혼잡·대기·병목을 수치로 비교하는 웹 플랫폼입니다.

현재 단계는 **M6 도구 구현 완료**입니다. 공간을 등록해 승인하고, 시설별 운영 조건을 넣은 배치안을 20회 반복 시뮬레이션해 대기·혼잡·병목을 범위로 확인하고, 시나리오와 배치안을 비교할 수 있습니다. 행사 전에 예측을 고정하고 행사 후 현장 측정값과 비교해 판정하며, 측정값으로 행동 모델을 보정합니다. 편집기에서 자연어로 지시하면 AI 에이전트가 편집 명령과 실행 요청을 제안하고, 미리보기로 확인한 뒤 승인하면 적용됩니다. 실제 행사 판정과 실제 모델의 골든 평가는 아직 하지 않았습니다.

## 실행

준비물: Python 3.13과 [uv](https://docs.astral.sh/uv/), Node.js와 pnpm, Docker

```bash
uv sync
```

```bash
pnpm install
```

DB를 띄우고 스키마를 적용합니다.

```bash
docker compose -f infra/docker-compose.yml up -d --wait
```

```bash
uv run alembic -c apps/api/alembic.ini upgrade head
```

API 서버(포트 4320)를 실행합니다.

```bash
uv run edt-api
```

다른 터미널에서 웹(포트 4310)을 실행합니다. 공간 등록은 http://localhost:4310, 행사 배치는 http://localhost:4310/events 이고, 현장 검증은 행사 목록의 "현장 검증"에서 엽니다.

```bash
pnpm dev
```

다른 터미널에서 시뮬레이션 작업자를 실행합니다. 코드를 바꾸면 API 서버와 함께 다시 시작해야 합니다.

```bash
uv run edt-worker --concurrency 8
```

회차 하나의 실행 시간 상한은 기본 3,600초이고 `EDT_WORKER_WALL_LIMIT_S`(초)로 바꿉니다. 세션과 머무는 시간이 있는 박람회 행사는 회차당 20분 넘게 걸릴 수 있습니다([docs/05](docs/05-behavior-model-v2.md) 7절).

AI 지시를 쓰려면 API 서버를 실행하는 터미널에 Claude API 자격 증명이 있어야 합니다. `ANTHROPIC_API_KEY`를 설정하거나 `ant auth login`을 실행합니다. 모델은 `EDT_AGENT_MODEL`(기본 `claude-opus-5-5`)로 바꿉니다.

AI 에이전트 골든 평가(지시문 50개)를 실행합니다. 실제 모델을 부르므로 비용이 들고, 결과는 `var/agent-eval`에 저장됩니다.

```bash
uv run edt-agent-eval --limit 5
```

샘플 시뮬레이션 재생 파일을 만듭니다. 재생은 http://localhost:4310/playback 입니다.

```bash
uv run edt-sim
```

검증 시험을 실행합니다. DB가 떠 있어야 하고 몇 분 걸립니다.

```bash
uv run pytest
```

API를 바꾼 뒤에는 프런트엔드 타입을 다시 생성합니다.

```bash
pnpm gen:api
```

## 구조

| 경로 | 내용 |
| --- | --- |
| `packages/domain` | 문서 규격, 검증 규칙, 보행 영역 컴파일러, 실측 대조와 등급, GLB 생성 |
| `packages/sim` | 수요 생성, 행동 모델, JuPedSim 어댑터, 재생 파일 출력 |
| `packages/agent` | AI 에이전트: 도구 정의, 위치 해석, 에이전트 루프, Claude 연결부, 수치 근거 검사, 골든 평가 |
| `packages/api-types` | 서버 스키마에서 생성한 TypeScript 타입 |
| `apps/api` | 공간·행사·실행 API (FastAPI, PostgreSQL) |
| `apps/worker` | 시뮬레이션 작업자 |
| `apps/web` | 공간 등록, 행사 배치 편집기, 3D 재생 화면 (Next.js, React Three Fiber) |
| `apps/web/src/styles`, `apps/web/src/components/ui` | 디자인 시스템: 토큰·컴포넌트 CSS(`.et-`), 얇은 React 컴포넌트, 토스트·확인 모달·툴팁 |
| `design/tokens.json` | 디자인 토큰 원본. `tokens.css`는 여기서 만들며 직접 고치지 않습니다 |
| `fixtures/venues` | 샘플 공간 |
| `infra` | 로컬 DB |
| `spikes` | 일회성 측정 코드 |

## 문서

| 문서 | 내용 |
| --- | --- |
| [프로젝트 계획서](docs/01-project-plan.md) | 범위, 기획 문서 간 충돌 정리, 로드맵, 검증 계획, 리스크 |
| [시스템 아키텍처](docs/02-architecture.md) | 구조, 기술 결정, 공간 파이프라인, 검증 규칙, API, AI 에이전트 |
| [데이터 모델](docs/03-data-model.md) | 엔티티, JSON 문서 규격, 공간 등급, 기획서 항목 커버리지 |
| [시뮬레이션 설계](docs/04-simulation-design.md) | 타당성 측정, 엔진 제약, 행동 모델, 대기열, 지표, 검증, M0 결정 결과 |
