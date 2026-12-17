# 공간 프로젝트와 행사 리허설 준비

Phase 1은 미터 단위의 공간과 그 안의 배치 한 판본을 보존하고, 행사 조건이 갖춰지면 보행 엔진용 입력을 생성한다. 조인어스의 전용 표시 좌표나 Blender 모델은 필수 입력이 아니다.

## 50명 예제 실행

저장소 루트의 PowerShell에서 실행한다. 각 출력은 새 폴더를 지정한다. 프로젝트 가상 환경과 로컬 개발 서버가 필요하다.

```powershell
$env:PYTHONUTF8 = "1"
$python = ".venv/Scripts/python.exe"
& $python -m edt_agent.rehearsal_cli --case fixtures/venues/sample_hall --out var/rehearsal/hall-v1
if ($LASTEXITCODE -ne 0) { throw "실행 전 준비 보고서를 확인하세요" }
& $python -m edt_sim.cli --input var/rehearsal/hall-v1/input.json --out apps/web/public/runs/hall-v1
```

[예제 재생](http://localhost:4310/playback?run=hall-v1)에서 시간을 이동해 접수대와 부스의 대기 행렬을 확인한다. 개발용 공개 재생 경로는 공개 가능한 예제에만 사용한다. 고객 공간의 원본과 재생 파일은 공개 폴더에 놓지 않는다.

## 입력과 판본

- 기존 폴더는 venue.json과 layout.json을 읽는다. demand.json이 있으면 해당 수요에 시드 1001을 사용한다.
- 단일 project.json은 schema_version 1.0, project_id, revision, name, environment, units, venue, layout, sources, event를 담는다. 저장 시점에 geometry와 layout을 실제 문서로 고정한다.
- environment는 공간별 kind에 따라 indoor, outdoor, mixed 중 하나다. 여러 층은 모두 보존하며 실행은 layout.floor_id로 지정한 한 층에 한한다.
- sources에는 자료 식별자와 종류, 측정·관찰·도면·추정·기본값 여부를 기록한다. 원본 파일이나 외부 접근 키는 포함하지 않는다.
- 행사를 준비할 때 event에 name, demand 및 중복 없는 seeds 1~50개를 지정한다. 설계만 저장할 때는 event를 null로 둔다. 행사마다 같은 공간 문서를 재사용할 수 있다.
- 기존 project.json을 복사한 후 입력을 바꾸면 revision을 올린다. 다음 명령은 변경 없이 다른 폴더에서 같은 판본을 다시 확인한다.

```powershell
& $python -m edt_agent.rehearsal_cli --project var/rehearsal/hall-v1/project.json --out var/rehearsal/hall-check
```

## 에이전트와 판단 근거

| 순서 | 담당 작업 | 남기는 결과 |
| --- | --- | --- |
| survey | 실내외 유형, 층, 출처 확인 | 선택 층의 도면 |
| operations | 운영 기본값, 서버 행동 보정 및 선택 시나리오 적용 | 확정 배치와 수요, 기본값을 쓴 시설 ID |
| layout | 통행 가능 영역, 문과 가구 배치 점검 | 위치별 오류와 주의 사항 |
| capacity | 시간 구간, 방문 시설, 입장·시설 처리량 점검 | 입구 및 시설별 부하, 운영진 부족 경고 |
| simulation | 앞선 검사를 통과한 결과를 결합 | 워커와 호환되는 SimulationInput |

신뢰된 로컬 함수를 AgentStep에 등록한다. 선행 작업 이름을 needs에 지정하면 실행기가 순환 및 누락을 먼저 검사한다. 작업자는 프로젝트 사본과 직접 의존하는 결과 사본만 받는다. 실패한 작업에 의존하지 않는 검사는 계속한다. 이 실행기는 순차적으로 동작하며 외부 AI 호출, 프로세스 격리, 분산 실행, 자동 수정은 포함하지 않는다.

report.json의 단계별 상태와 SHA-256은 실행 근거를 추적하는 용도다. 인원 분포의 순회 순서도 결과에 영향을 줄 수 있어 키 순서를 유지한다. project_sha256은 공간 문서 자체의 지문이며 서버 보정과 시나리오가 반영된 결과는 단계별 output_sha256으로 비교한다.

- ready(종료 코드 0)이면 input.json이 생성된다. 로컬 재생은 첫 시드 한 회가 기본이며 --seed로 등록된 다른 시드를 고른다. 기존 --case 방식도 지원한다.
- blocked(2)이면 project.json과 report.json만 저장한다. 행사 미연결, 방문 대상 누락, 시각 역전, 배치 오류 등을 보완한 뒤 새 폴더에 재실행한다.
- failed(1)이면 선행 작업 오류가 해결될 때까지 실행을 등록하지 않는다. 읽기·구문·저장 실패는 보고서 생성 전에 종료될 수 있다.

기존 행사 실행 API는 행사 연결과 Standard 등급 확인 후 같은 작업들을 거친다. 성공하면 trust.rehearsal에 요약을 넣고 기존 팀별 사용량 검사, 입력 중복 확인과 워커 대기열을 사용한다. 과거 실행을 재사용하는 경우 해당 실행 당시 기록이 유지된다. 설계 전용 공간과 기존 사전 처리량 조회는 독립적으로 사용할 수 있다.

처리량은 입력한 운영 조건에 따른 추산이다. ready는 계산할 수 있다는 뜻이며 현장 정확도, 법정 수용 인원 또는 대피 안전을 보증하지 않는다.
