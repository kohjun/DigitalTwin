# 데이터 모델

> 상태: 초안 v0.1 (2026-11-09)
> 연결 문서: [프로젝트 계획서](01-project-plan.md) · [시스템 아키텍처](02-architecture.md) · [시뮬레이션 설계](04-simulation-design.md)

## 1. 세 개의 경계

| 경계 | 소유자 | 수명 | 내용 |
| --- | --- | --- | --- |
| Venue | 호스트 | 한 번 등록, 여러 행사가 재사용 | 공간 구조, 치수, 고정 시설, 실측 기록 |
| Event | 기획자 | 행사마다 새로 생성 | 일정, 수요, 배치안, 운영진, 시나리오 |
| Simulation | 시스템 | 실행마다 생성, 불변 | 고정된 입력, 회차별 지표, 집계 결과 |

행사는 공간의 특정 버전을 참조합니다. 호스트가 공간을 수정해도 기존 행사와 결과는 바뀌지 않습니다.

## 2. 엔티티 관계

```mermaid
erDiagram
  VENUE ||--o{ VENUE_ASSET : has
  VENUE ||--o{ VENUE_VERSION : has
  VENUE_VERSION ||--o{ MEASUREMENT : verifies
  VENUE_VERSION ||--o{ DERIVED_ARTIFACT : builds
  VENUE_VERSION ||--o{ EVENT : pins
  EVENT ||--|| DEMAND_PLAN : has
  EVENT ||--o{ LAYOUT : has
  LAYOUT ||--o{ LAYOUT_REVISION : has
  EVENT ||--o{ ACTUAL_OBSERVATION : records
  LAYOUT_REVISION ||--o{ SIMULATION_BATCH : runs
  BEHAVIOR_MODEL ||--o{ SIMULATION_BATCH : uses
  SIMULATION_BATCH ||--o{ SIMULATION_RUN : contains
```

기획서의 엔티티와의 대응은 다음과 같습니다.

| 기획서 | 이 설계 |
| --- | --- |
| Venue, VenueVersion, Event | 동일 |
| VenueObject | `venue_version.geometry` 문서 내부 |
| EventObject, StaffAssignment | `layout_revision.doc` 문서 내부 |
| ParticipantProfile | `demand_plan.doc` 문서 내부 |
| Simulation | `simulation_batch`(묶음)와 `simulation_run`(회차)으로 분리 |
| SimulationResult | `simulation_run.metrics`와 `simulation_batch.aggregate` |
| (없음) | `layout`, `layout_revision`, `behavior_model`, `actual_observation` 추가. 시나리오는 실행 묶음에 함께 저장 |

## 3. 테이블

모든 ID는 UUID이고 모든 테이블에 `created_at`이 있습니다.

| 테이블 | 주요 컬럼 |
| --- | --- |
| `venue` | `owner_id`, `name`, `venue_type`, `address`, `declared_area_m2`, `floor_count`, `declared_capacity`, `permitted_uses[]` |
| `venue_asset` | `venue_id`, `kind`, `uri`, `mime`, `sha256`, `meta` |
| `venue_version` | `venue_id`, `number`, `status`, `parent_version_id`, `revision`, `geometry` (JSONB), `editor` (JSONB, 도면 배율과 호스트 확인), `fidelity_tier`, `quality_report` (JSONB), `approved_by`, `approved_at` |
| `measurement` | `venue_version_id`, `target_ref`, `kind`, `measured_m`, `modelled_m`, `method`, `measured_at` |
| `derived_artifact` | `venue_version_id`, `kind`, `compiler_version`, `input_sha256`, `uri` |
| `event` | `owner_id`, `venue_version_id`, `name`, `event_type`, `event_date`, `starts_at`, `ends_at`, `expected_participants`, `staff_count`, `flow_mode`, `used_space_ids[]` |
| `demand_plan` | `event_id`, `doc` (JSONB) |
| `layout` | `event_id`, `name`, `head_number` |
| `layout_revision` | `layout_id`, `number`, `doc` (JSONB), `commands` (JSONB), `actor` |
| `behavior_model` | `version`, `event_type`, `params` (JSONB), `notes`, `synthetic`, `calibrated_from_event_id`, `calibrated_from_prediction_id` |
| `simulation_batch` | `layout_id`, `layout_revision_id`, `scenario_name`, `scenario_ops` (JSONB), `representative_run_id`, `behavior_model_version`, `engine_version`, `compiler_version`, `run_count`, `input_uri`, `input_sha256`, `status`, `defaults_used`, `aggregate` (JSONB), `trust` (JSONB), `cpu_seconds` |
| `simulation_run` | `batch_id`, `seed`, `status`, `attempts`, `progress`, `heartbeat_at`, `finished_at`, `metrics` (JSONB), `trajectory_uri`, `stuck_ratio`, `error` |
| `actual_observation` | `event_id`, `position`, `kind`, `target_ref`, `t_start`, `t_end`, `value`, `method` |
| `prediction` | `event_id`, `batch_id`, `input_sha256`, `blind`, `note`, `rerun_batch_id` |
| `agent_session` | `layout_id`, `model`, `transcript` (JSONB, 덧붙이기만 함), `usage` (JSONB, 토큰 합계), `turns` (JSONB, 화면용 턴 기록) |
| `agent_proposal` | `session_id`, `layout_id`, `turn`, `base_revision`, `summary`, `options` (JSONB, 선택지별 명령과 검증 요약), `simulate` (JSONB), `status`, `chosen_option`, `applied_revision`, `batch_id` |

`actual_observation.kind`: `checkin_count`(구간 입장 인원), `queue_count`(시각별 줄 선 인원, 개방형은 머무는 인원), `service_time`, `wait_time`(1인 소요 시간 초), `visitor_count`(시설 이용 인원), `zone_count`(시각별 구역 안 인원), `booth_exposed`·`booth_stopped`(부스 앞을 지나며 본·멈춘 인원), `session_count`(시각별 세션장 인원), `stay_time`(1인 체류 분, 유형 지정 가능), `group_size`(일행 인원). `method`: `checkin_log`, `manual_count`, `video_count`, `stopwatch`, `synthetic`. 개인을 식별하는 값은 저장할 자리가 없습니다.

`agent_proposal.status`: `pending` → `approved` / `rejected` / `stale`(새 지시나 리비전 변경으로 낡음). 승인한 명령은 `layout_revision.actor`에 `{"kind": "agent", "id": 대화 ID, "proposal_id"}`로 남습니다.

`prediction.blind`는 행사 시작 전에, 측정값이 하나도 없을 때 고정했는지입니다. 고정한 예측은 바꾸지 않고 실측 입력 재실행만 연결합니다.

`venue_asset.kind`: `floor_plan`, `video_overview`, `video_wall`, `video_ceiling`, `video_floor`, `video_door`, `video_fixture`, `model_glb`.

`venue_version.status`: `draft` → `in_review` → `approved` → `superseded`.

## 4. 공간 구조 문서

좌표 규칙

- 단위는 미터이고 저장 시 1mm로 반올림합니다.
- 평면은 XY, 높이는 Z입니다. 원점은 공간별로 정하고 `origin_note`에 기록합니다.
- 폴리곤은 닫는 점을 반복하지 않으며 반시계 방향입니다.
- 문의 위치는 `edge_index`(꼭짓점 i에서 i+1로 가는 변)와 `offset_m`(변의 시작점에서 문 시작까지 거리)으로 지정합니다.

```json
{
  "schema_version": "1.0",
  "units": "m",
  "origin_note": "메인 홀 남서쪽 내부 모서리",
  "floors": [
    {
      "id": "fl_1",
      "name": "1F",
      "elevation_m": 0.0,
      "spaces": [
        {
          "id": "sp_hall",
          "name": "메인 홀",
          "kind": "hall",
          "boundary": [[0, 0], [20, 0], [20, 15], [0, 15]],
          "ceiling_m": 5.0,
          "clear_height_m": 4.4,
          "source": "measured"
        },
        {
          "id": "sp_lobby",
          "name": "로비",
          "kind": "corridor",
          "boundary": [[-4, 6], [-0.2, 6], [-0.2, 9], [-4, 9]],
          "ceiling_m": 2.7,
          "clear_height_m": 2.5,
          "source": "drawing"
        }
      ],
      "openings": [
        {
          "id": "op_street",
          "kind": "door",
          "space_id": "sp_lobby",
          "edge_index": 3,
          "offset_m": 0.5,
          "width_m": 2.0,
          "height_m": 2.2,
          "connects_to": "outside",
          "roles": ["main_entrance"],
          "passable": true,
          "swing": { "hinge": "start", "direction": "out_of_space", "leaves": 2 },
          "source": "measured"
        },
        {
          "id": "op_main",
          "kind": "door",
          "space_id": "sp_hall",
          "edge_index": 3,
          "offset_m": 6.5,
          "width_m": 2.0,
          "height_m": 2.2,
          "connects_to": "sp_lobby",
          "roles": ["entrance"],
          "passable": true,
          "swing": { "hinge": "start", "direction": "into_space", "leaves": 2 },
          "source": "measured"
        },
        {
          "id": "op_exit_e",
          "kind": "door",
          "space_id": "sp_hall",
          "edge_index": 1,
          "offset_m": 6.0,
          "width_m": 2.0,
          "height_m": 2.2,
          "connects_to": "outside",
          "roles": ["exit", "emergency_exit"],
          "passable": true,
          "swing": { "hinge": "end", "direction": "out_of_space", "leaves": 2 },
          "source": "measured"
        },
        {
          "id": "op_win_1",
          "kind": "window",
          "space_id": "sp_hall",
          "edge_index": 0,
          "offset_m": 4.0,
          "width_m": 3.0,
          "height_m": 1.5,
          "sill_m": 0.9,
          "passable": false,
          "source": "drawing"
        }
      ],
      "columns": [
        {
          "id": "col_1",
          "footprint": { "shape": "rect", "center": [10, 7.5], "size": [0.6, 0.6], "rotation_deg": 0 },
          "source": "measured"
        }
      ],
      "fixed_objects": [
        {
          "id": "fx_counter",
          "kind": "counter",
          "footprint": { "shape": "rect", "center": [18.5, 13.5], "size": [2.4, 0.7], "rotation_deg": 0 },
          "height_m": 1.1,
          "mobility": "fixed",
          "source": "drawing"
        }
      ],
      "floor_zones": [
        {
          "id": "fz_step",
          "kind": "step",
          "boundary": [[0, 12], [4, 12], [4, 15], [0, 15]],
          "level_m": 0.3,
          "walkable": false,
          "source": "estimated"
        }
      ],
      "overhead_obstructions": [
        {
          "id": "oh_beam",
          "kind": "beam",
          "footprint": { "shape": "rect", "center": [10, 7.5], "size": [20, 0.5], "rotation_deg": 0 },
          "bottom_m": 4.4,
          "source": "estimated"
        }
      ],
      "no_go_zones": [
        {
          "id": "ng_storage",
          "boundary": [[16, 0], [20, 0], [20, 1.5], [16, 1.5]],
          "reason": "창고 앞 통행 금지"
        }
      ],
      "safety_assets": [
        { "id": "sa_1", "kind": "extinguisher", "position": [0.3, 10.0] }
      ]
    }
  ],
  "vertical_links": [],
  "inventory": [
    { "kind": "table", "size": [1.8, 0.6], "count": 12 },
    { "kind": "chair", "size": [0.45, 0.45], "count": 60 }
  ]
}
```

- 공통 `footprint`: `rect`(`center`, `size`, `rotation_deg`), `circle`(`center`, `radius_m`), `polygon`(`points`).
- `mobility`: `fixed`, `movable`, `confirm`(호스트 확인 필요). 이동 가능 시설은 기본 배치에 넣지 않고 `inventory`로 관리합니다.
- `vertical_links`: 계단, 경사로, 엘리베이터를 층 사이 연결로 저장합니다. 폭, 단 높이, 단 수를 포함하며 MVP는 저장만 합니다.
- `roles`: `main_entrance`, `entrance`, `exit`, `emergency_exit`.
- 휠체어 접근 경로는 경사로와 단차 데이터로 이후 계산합니다.

## 5. 행사 문서

### 5.1 배치안 (`layout_revision.doc`)

`zones`는 혼잡도를 따로 보는 영역이며 현장에서 인원을 세는 단위입니다. 겹쳐도 되고, 없으면 공간(홀, 로비)을 구역으로 씁니다.

```json
{
  "schema_version": "1.0",
  "zones": [{ "id": "zone_a1", "label": "입구 쪽", "polygon": [[0, 7.6], [6.4, 7.6], [6.4, 14.9], [0, 14.9]] }],
  "objects": [
    {
      "id": "reception_1",
      "type": "reception",
      "label": "접수대",
      "footprint": { "shape": "rect", "center": [5.0, 8.5], "size": [2.4, 0.7], "rotation_deg": 0 },
      "height_m": 1.0,
      "blocks_walking": true,
      "service": {
        "mode": "servers",
        "units": 2,
        "capacity_per_unit": 1,
        "service_time_s": { "dist": "triangular", "min": 20, "mode": 30, "max": 60 },
        "turnover_s": { "dist": "fixed", "value": 3 },
        "hours": [{ "start": "13:30", "end": "15:00" }],
        "staff_required": 2,
        "access_point": [5.0, 7.7],
        "queue": { "path": [[5.0, 7.2], [2.0, 7.2]], "spacing_m": 0.6, "on_full": "wait_outside" },
        "source": "estimated"
      }
    },
    {
      "id": "booth_a",
      "type": "booth",
      "label": "게임 부스 A",
      "footprint": { "shape": "rect", "center": [4.5, 4.0], "size": [3.0, 2.0], "rotation_deg": 0 },
      "height_m": 2.4,
      "blocks_walking": true,
      "service": {
        "mode": "batch",
        "units": 1,
        "capacity_per_unit": 4,
        "min_start": 2,
        "service_time_s": { "dist": "triangular", "min": 240, "mode": 300, "max": 420 },
        "turnover_s": { "dist": "fixed", "value": 30 },
        "hours": [{ "start": "14:00", "end": "18:00" }],
        "staff_required": 1,
        "access_point": [4.5, 2.7],
        "queue": { "path": [[4.5, 2.2], [9.5, 2.2]], "spacing_m": 0.6, "on_full": "balk" },
        "source": "estimated"
      }
    },
    {
      "id": "booth_b",
      "type": "booth",
      "label": "체험 부스 B",
      "footprint": { "shape": "rect", "center": [13.5, 4.0], "size": [3.0, 2.0], "rotation_deg": 0 },
      "height_m": 2.4,
      "blocks_walking": true,
      "service": {
        "mode": "servers",
        "units": 2,
        "capacity_per_unit": 1,
        "service_time_s": { "dist": "triangular", "min": 120, "mode": 180, "max": 300 },
        "turnover_s": { "dist": "fixed", "value": 10 },
        "hours": [{ "start": "14:00", "end": "18:00" }],
        "staff_required": 2,
        "access_point": [13.5, 2.7],
        "queue": { "path": [[13.5, 2.2], [18.5, 2.2]], "spacing_m": 0.6, "on_full": "balk" },
        "source": "default"
      }
    },
    {
      "id": "stage_1",
      "type": "stage",
      "label": "메인 무대",
      "footprint": { "shape": "rect", "center": [13.0, 13.5], "size": [8.0, 2.5], "rotation_deg": 0 },
      "height_m": 0.6,
      "blocks_walking": true,
      "service": {
        "mode": "open",
        "area": [[9, 8.5], [17, 8.5], [17, 12], [9, 12]],
        "density_target_pm2": 1.5,
        "dwell_time_s": { "dist": "triangular", "min": 300, "mode": 900, "max": 1800 },
        "hours": [{ "start": "14:30", "end": "17:30" }],
        "staff_required": 1,
        "source": "default"
      }
    }
  ],
  "staff": [
    {
      "id": "st_1",
      "role": "reception",
      "assigned_object": "reception_1",
      "position": [5.0, 9.2],
      "shift": { "start": "13:00", "end": "15:00" }
    },
    {
      "id": "st_2",
      "role": "safety",
      "zone": [[0, 5], [6, 5], [6, 10], [0, 10]],
      "position": [1.5, 6.0],
      "shift": { "start": "13:00", "end": "18:00" }
    }
  ],
  "door_states": [
    { "opening_id": "op_exit_e", "passable": true, "use": ["exit"] }
  ]
}
```

시설 유형: `booth`, `stage`, `table`, `chair_row`, `reception`, `gate`, `food`, `photo_zone`, `screen`, `signage`, `hq`, `queue_area`, `rest_area`.

처리 방식(`service.mode`)

| 방식 | 적용 대상 | 처리량 계산 |
| --- | --- | --- |
| `servers` | 접수대, 게이트, 음식 배부대 | `units × 3600 ÷ (T + τ)` 명/시간 |
| `batch` | 게임 부스, 포토존 | `units × capacity × 3600 ÷ (T + τ)` 명/시간 |
| `open` | 무대 관람, 휴게 공간, 좌석 | 영역 정원, 체류 시간으로 계산 |

`T`는 평균 서비스 시간, `τ`는 교체 시간입니다. 기획서의 예시(5분, 4명)는 교체 시간이 0일 때 시간당 48명이고, 교체 30초를 넣으면 약 43.6명입니다.

`service`가 없는 시설은 장애물로만 동작합니다. `blocks_walking: false`인 시설(바닥 표시, 게이트 라인)은 보행 영역에서 빼지 않습니다.

`queue.on_full`: `balk`(다른 목적지 선택), `wait_outside`(대기 위치가 빌 때까지 입구 밖 또는 인접 대기 구역에서 대기).

### 5.2 수요 계획 (`demand_plan.doc`)

```json
{
  "schema_version": "1.0",
  "total_participants": 100,
  "arrival": {
    "gate_open": "13:30",
    "official_start": "14:00",
    "mode": "free",
    "bins": [
      { "start": "13:30", "end": "13:40", "count": 20 },
      { "start": "13:40", "end": "13:50", "count": 28 },
      { "start": "13:50", "end": "14:00", "count": 25 },
      { "start": "14:00", "end": "14:10", "count": 17 },
      { "start": "14:10", "end": "14:20", "count": 7 },
      { "start": "14:20", "end": "14:30", "count": 3 }
    ],
    "group_size": { "1": 0.4, "2": 0.4, "3": 0.1, "4": 0.1 },
    "reentry_allowed": false,
    "source": "estimated"
  },
  "departure": {
    "mode": "bins",
    "bins": [
      { "start": "17:00", "end": "17:30", "count": 30 },
      { "start": "17:30", "end": "18:00", "count": 70 }
    ],
    "source": "estimated"
  },
  "profiles": [
    {
      "id": "general",
      "share": 1.0,
      "speed_mps": { "dist": "normal", "mean": 1.2, "sd": 0.2, "min": 0.6, "max": 1.8 },
      "visit_probability": { "booth_a": 0.7, "booth_b": 0.4, "stage_1": 0.8 },
      "revisit_probability": 0.1,
      "rest_probability": 0.3,
      "patience_s": { "dist": "triangular", "min": 300, "mode": 900, "max": 1800 },
      "source": "default"
    }
  ],
  "itinerary": { "prefix": ["reception_1"], "free_visit": true, "suffix": [] },
  "programs": [
    { "object_id": "stage_1", "start": "15:00", "end": "15:30", "attendance": 0.6, "source": "estimated" }
  ]
}
```

- `flow_mode`(행사 테이블): `free`(자유 이동), `routed`(지정 순서), `team`(팀별 이동, MVP는 `routed`로 근사).
- `visit_probability`는 시설별 독립 확률이므로 합이 1을 넘어도 됩니다.
- `group_size`는 입장 시점 묶음에만 사용합니다. MVP에서 동행 이동은 하지 않습니다.
- 행사 유형별 템플릿이 프로필의 기본값을 채웁니다. 템플릿이 채운 값의 `source`는 `default`입니다.

### 5.3 시나리오 (`simulation_batch.scenario_ops`)

시나리오는 수요 계획과 배치안을 복사하지 않고 변경 연산만 저장합니다. 실행할 때 요청에 포함되어 그 묶음에 고정됩니다.

```json
[
  { "op": "scale_participants", "factor": 1.3 },
  { "op": "reshape_arrival", "share": 0.7, "within_minutes": 10, "anchor": "14:00" },
  { "op": "set_visit_probability", "object_id": "booth_a", "value": 0.95 },
  { "op": "scale_service_time", "object_type": "reception", "factor": 2.0 },
  { "op": "close_opening", "opening_id": "op_exit_e" },
  { "op": "concentrate_departure", "share": 1.0, "within_minutes": 10, "anchor": "18:00" }
]
```

실측 입력 재실행은 아래 두 연산을 씁니다. 사용자 시나리오 목록에는 나오지 않습니다.

```json
[
  { "op": "set_arrival_bins", "bins": [{ "start": "13:30", "end": "13:35", "count": 12 }] },
  { "op": "set_service_time", "object_id": "booth_a", "distribution": { "dist": "triangular", "min": 40, "mode": 55, "max": 110 } }
]
```

기획서의 8개 시나리오 중 "시설 변경"은 시나리오가 아니라 배치안을 복제해 수정합니다. 나머지 7개는 위 연산의 조합이거나 기본 상태입니다.

## 6. 공간 등급과 출처

### 등급 산정

호스트가 고르지 않고 시스템이 계산합니다.

| 등급 | 조건 | 허용 기능 |
| --- | --- | --- |
| Basic | 전체 가로·세로 실측(안쪽 변 실측 또는 바깥 전체 치수), 주 출입구 위치 | 3D 보기, 단순 배치. 혼잡·대기 수치 비제공 |
| Standard | Basic + 천장 높이, 사용 출입구 위치·폭, 기둥·고정 시설, 주요 통로 폭, 비상구 위치, 제어 치수 대조 통과 | 동선, 혼잡, 대기열 분석 |
| Precision | Standard + 레이저·LiDAR 측량 또는 검증된 도면, 잔차 기준 충족 | 정밀 보행 분석 (MVP 범위 밖) |

### 제어 치수 참조 (`measurement.target_ref`)

| 형식 | 대상 |
| --- | --- |
| `space/{id}/edge/{i}` | 공간 경계의 i번째 변 길이 |
| `space/{id}/ceiling` | 천장 높이 |
| `opening/{id}/width` | 문 폭 |
| `column/{id}/size/{0 또는 1}` | 기둥 가로 또는 세로 |
| `span/{x1},{y1},{x2},{y2}` | 두 점 사이 거리 (통로 폭, 도면 전체 치수) |

가로·세로 실측은 가장 큰 공간에서 평행하지 않은 두 방향이 있으면 충족합니다. 한 방향은 그 공간의 변 실측이거나, 공간 전체를 가로지르는 `span`이면 됩니다. 도면의 전체 치수는 벽 바깥면 사이 길이라 안쪽 변과 다르기 때문입니다. `span`이 다음을 모두 만족해야 그 방향으로 인정합니다.

- 공간을 그 방향으로 투영한 범위를 양 끝 5cm 이내로 덮습니다.
- 덮고 남는 길이가 1.0m 이하입니다(양쪽 벽 두께). 옆 실까지 덮는 치수는 제외합니다.
- 치수선이 공간 경계에서 1.0m 안에 있습니다.

`span`의 대조값은 두 점 사이 거리라서, 도면 치수 글자를 덮어써 실제 길이와 다르면 잔차 초과(G-04)로 드러납니다.

모델 값은 저장해 두지 않고 대조할 때마다 현재 구조에서 계산합니다. 승인 시점의 값만 `modelled_m`에 고정합니다.

### 값의 출처

| `source` | 의미 | 신뢰 순서 |
| --- | --- | --- |
| `measured` | 현장 실측 | 높음 |
| `observed` | 과거 행사 실측 | 높음 |
| `drawing` | 도면에서 읽음 | 중간 |
| `estimated` | 사람의 추정 | 낮음 |
| `default` | 시스템 기본값 또는 템플릿 | 낮음 |

## 7. 시뮬레이션 입력과 결과

### 고정 입력 (객체 저장소의 `input_uri`)

```json
{
  "schema_version": "1.0",
  "venue_version_id": "7f1f3a52-0000-0000-0000-000000000001",
  "layout_revision_id": "7f1f3a52-0000-0000-0000-000000000002",
  "scenario_id": null,
  "behavior_model_version": "template-festival-0.1",
  "engine": {
    "name": "jupedsim",
    "version": "1.4.2",
    "model": "CollisionFreeSpeedModel",
    "dt_s": 0.025,
    "behavior_tick_s": 1.0
  },
  "compiler_version": "0.1.0",
  "compiled_space_sha256": "a3f1c0",
  "seeds": [1001, 1002, 1003],
  "resolved_layout": {},
  "resolved_demand": {}
}
```

시나리오 연산을 모두 적용한 최종 값을 `resolved_*`에 넣습니다. 재실행에는 이 파일만 있으면 됩니다.

### 집계 결과 (`simulation_batch.aggregate`, `trust`)

지표 값은 항상 범위로 저장합니다. 정의는 [시뮬레이션 설계](04-simulation-design.md#8-지표-정의)에 있습니다.

```json
{
  "run_count_effective": 20,
  "global": {
    "entry_complete_s": { "mean": 3720, "p10": 3540, "p90": 3900 },
    "exit_complete_s": { "mean": 1260, "p10": 1140, "p90": 1380 },
    "peak_density_pm2": { "mean": 2.1, "p10": 1.8, "p90": 2.6 }
  },
  "objects": {
    "booth_a": {
      "wait_mean_s": { "mean": 480, "p10": 390, "p90": 600 },
      "wait_p90_s": { "mean": 840, "p10": 720, "p90": 960 },
      "queue_peak": { "mean": 12, "p10": 9, "p90": 15 },
      "utilization": { "mean": 0.82, "p10": 0.77, "p90": 0.88 }
    }
  },
  "bottlenecks": [
    {
      "polygon": [[2, 6.5], [4, 6.5], [4, 8.5], [2, 8.5]],
      "occurrence_rate": 0.85,
      "delay_person_s": { "mean": 1500, "p10": 1100, "p90": 1900 }
    }
  ],
  "series": {
    "origin": "13:30",
    "step_s": 300,
    "entered": [{ "mean": 0, "p10": 0, "p90": 0 }, { "mean": 14, "p10": 11, "p90": 17 }],
    "queues": { "booth_a": [{ "mean": 0, "p10": 0, "p90": 0 }, { "mean": 2.4, "p10": 1, "p90": 4 }] },
    "zones": { "zone_a1": [{ "mean": 0, "p10": 0, "p90": 0 }, { "mean": 6.1, "p10": 4, "p90": 8 }] }
  },
  "zones": {
    "zone_a1": {
      "label": "입구 쪽", "area_m2": 39.2, "from_space": false,
      "peak_count": { "mean": 13, "p10": 12, "p90": 15 },
      "peak_density_pm2": { "mean": 0.33, "p10": 0.3, "p90": 0.39 },
      "peak_time_s": { "mean": 1620, "p10": 1500, "p90": 1740 },
      "mean_count": { "mean": 4.2, "p10": 3.9, "p90": 4.6 },
      "crowded_s": { "mean": 0, "p10": 0, "p90": 0 }
    }
  }
}
```

`series`는 개장 시각부터 5분마다의 누적 입장 인원, 시설별 대기 인원(개방형은 머무는 인원), 구역별 인원입니다. 현장 측정과 같은 시각끼리 비교하는 데 씁니다 (M5). `zones`의 면적은 구역 중 사람이 설 수 있는 부분입니다. JSONB는 키 순서를 보존하지 않으므로 구역 순서는 화면에서 정렬합니다.

위 수치는 형식을 보여주는 가상 값입니다.

```json
{
  "venue_fidelity": "standard",
  "max_measurement_residual_m": 0.04,
  "input_sources": { "measured": 6, "drawing": 3, "estimated": 14, "default": 9 },
  "assumptions": ["행동 모델은 행사 유형 템플릿이며 현장 보정 전입니다"],
  "behavior_model_validated": false,
  "behavior_model": null,
  "run_count": 20,
  "excluded_analyses": ["emergency_evacuation", "legal_capacity"]
}
```

## 8. 버전 규칙

| 규칙 | 내용 |
| --- | --- |
| 공간 승인 후 불변 | 수정하려면 새 초안을 만듦 (`parent_version_id`로 연결) |
| 행사는 버전 고정 | 새 공간 버전은 자동 적용하지 않고, 기획자가 "업그레이드"를 실행하면 배치안을 재검증 |
| 배치안 리비전 | 명령 적용마다 불변 스냅샷 생성 |
| 수요 계획 | 수정 가능, 실행 시점 값이 고정 입력에 복사됨 |
| 스키마 버전 | 문서마다 `schema_version`, 읽을 때 코드로 상향 변환 |

## 9. 명세 항목 커버리지

기획서의 입력·출력 항목이 모두 어디에 저장되는지 확인하기 위한 표입니다.

### 호스트 입력

| 기획서 항목 | 저장 위치 | 시점 |
| --- | --- | --- |
| 공간 이름, 유형, 면적, 층수, 수용 인원, 주소, 용도 | `venue` 컬럼 | M1 |
| 가로·세로, 벽 위치 | `spaces[].boundary` | M1 |
| 벽 두께 | 인접 공간 간격 또는 기본값 (렌더링용) | M1 |
| 출입구 위치·폭·높이, 개방 방향 | `openings[]` | M1 |
| 창문 | `openings[]` (`kind: window`) | M1 |
| 기둥 | `columns[]` | M1 |
| 계단, 경사로, 엘리베이터 | `vertical_links[]` | M1 저장, 시뮬레이션은 이후 |
| 천장 높이, 사용 가능 높이 | `spaces[].ceiling_m`, `clear_height_m` | M1 |
| 바닥 단차·측량 지형 | `floor_zones[]` | 수평면은 `level_m`, 직선 경사는 `slope`, 여러 실측점은 `survey`에 저장합니다. `survey.points`는 로컬 X·Y와 층 기준 Z(m), `faces`는 반시계 방향 삼각형의 점 번호 세 개입니다. 지형 전체가 하나의 설치 기준면 ID를 쓰며 발행본은 점과 삼각형 연결을 함께 보존합니다. |
| 고정 조명, 보, 배관 | `overhead_obstructions[]` | M1 |
| 고정·이동 시설물 | `fixed_objects[]`, `inventory[]` | M1 |
| 주 출입구, 비상구 | `openings[].roles` | M1 |
| 복도·통로 폭 | 컴파일러가 계산, 실측은 `measurement` | M1 |
| 소화기, 소화전 | `safety_assets[]` | M1 |
| 통행 금지 구역 | `no_go_zones[]` | M1 |
| 휠체어 경로 | 경사로·단차에서 계산 | 이후 |
| 도면, 사진, 영상, 3D 파일 | `venue_asset` | M1 |
| 입력 등급 | `venue_version.fidelity_tier` | M1 |

### 기획자 입력

| 기획서 항목 | 저장 위치 | 시점 |
| --- | --- | --- |
| 행사 유형, 일정, 참가자 수, 운영진 수, 진행 방식, 사용 범위 | `event` 컬럼 | M2 |
| 입장 시작·종료, 입장 방식, 시간대별 인원, 동반 입장, 재입장 | `demand.arrival` | M3–M4 |
| 퇴장 시간 | `demand.departure` | M3–M4 |
| 목적지, 선호도, 평균 체류, 휴식, 재방문 | `demand.profiles[]`, `service` | M4 |
| 방문 순서, 이동 방식 | `demand.itinerary`, `event.flow_mode` | M4 |
| 부스, 무대, 테이블, 의자, 접수대, 식음료, 대기 공간, 안내판, 스크린, 운영본부 | `layout.objects[]` | M2 |
| 방문 목적지 여부, 처리 인원, 서비스 시간, 대기열 생성, 출입 방향, 운영 시간 | `objects[].service` | M4 |
| 운영진 수, 역할, 담당 구역, 근무 시간 | `layout.staff[]` | M4 |
| 시나리오 | `simulation_batch.scenario_ops`, 배치안 복제 | M4 |

### 분석 결과

| 기획서 항목 | 저장 위치 | 시점 |
| --- | --- | --- |
| 위치별 밀도, 이동 궤적 | 격자 파일, 대표 회차 궤적 | M3 |
| 병목 구간 | `aggregate.bottlenecks` | M4 |
| 구역별 대기 인원, 평균·최대 대기시간 | `aggregate.objects` | M4 |
| 입장·퇴장 완료 시각 | `aggregate.global` | M3 |
| 구역 혼잡도, 피크 시간대 | `aggregate.zones`, `aggregate.series.zones` | M5 |
| 공간 활용률 (미구현, 시설 가동률로 대체), 운영진 효과 | `aggregate.objects`, 배치안 비교 | M4 |
| 입력 출처, 공간 정확도, 가정, 회차 수, 변동 범위, 미검증 항목 | `simulation_batch.trust`, `aggregate` | M4 |
| 예측 대 실측 비교, 보정된 행동 모델 | `prediction`, `actual_observation`, `behavior_model` | M5 |
