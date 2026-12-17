# Phase 14 · 현장 검증과 운영 심사

[현장 표본 수집](14-joinus-field-validation.md), [비공개 베타](../infra/PRIVATE_BETA.md), [운영 준비](../infra/COMMERCIAL.md), [대관 결제](23-host-rentals.md)의 확인 자료를 모아 단계별로 누락과 불일치를 점검한다. [오프라인 점검 도구](../tools/check_phase14.py)는 지정한 로컬 JSON만 읽는다. 결제사 접속, DB 수정, 발행, 배포는 수행하지 않는다.

## 실행

프로젝트 루트의 PowerShell에서 빈 양식을 출력한다. 각 담당자가 증빙을 검토하고 별도로 관리하는 비식별 JSON에 결과를 기입한다. 샘플, 개인 정보, 주문 원문, 카드 정보, 결제 키나 비밀 키는 저장소에 넣지 않는다.

```powershell
$env:PYTHONUTF8='1'
.\.venv\Scripts\python.exe tools/check_phase14.py --template
.\.venv\Scripts\python.exe tools/check_phase14.py --evidence "C:\검증자료\심사.json" --gate beta
```

`--gate`는 `beta`, `field`, `public`, `payments`, `all` 중에서 선택한다. 기본값은 `all`이다. 보고서는 모든 단계의 누락 검사 항목, 선행 조건, 지표를 표시한다. 종료 코드 0은 선택한 범위의 검토 자료가 갖춰진 상태다. 1은 자료 누락 또는 불일치, 2는 파일이나 입력 형식 오류다.

각 단계의 `checks`에서 실제 기록을 확인한 항목만 `passed`를 참으로 바꾸고 `record`에 내부 시험 기록 번호를 남긴다. `reviewable`은 운영 담당자가 최종 판단할 수 있는 상태다. 도구는 기록 번호에 연결된 원본의 진위를 판정하지 않는다. 실제 행사 결과·기기 성능·결제사 시험 결과·복원 기록은 담당자가 확인해야 한다.

## 단계별 확인 자료

| 단계 | 필요한 기록 | 판단 기준 |
|---|---|---|
| 비공개 베타 | 서로 다른 팀의 프로젝트·발행본 접근 제한, 실제 휴대폰의 저속 연결, 초대와 메일 인증·복구, 업로드 제한, 격리 복원, 이전 발행본 재열기 | 복원한 서비스에서 같은 버전의 3D와 사양서를 열고 복원 시간을 `restore_seconds`에 초 단위로 적는다. |
| 현장 비교 | 실제 관측 시간대, 혼잡 구간 지도, 퇴장 흐름, 오차 검토 | 사전 고정한 배치와 같은 행사·시간대·접수대를 비교한다. 다른 참가자 집단이나 제한된 관찰 시간의 결과를 행사 전체로 확대하지 않는다. |
| 공개 서비스 | 비공개 베타 기록, DB 이전, 도메인과 HTTPS, 로그인·공유 복귀, 백업과 작업 오류 경보 | 예정 도메인 적용 후 실제 서비스 주소로 검증한다. |
| 유료 대관 | 공개 서비스 기록, 시험 상점 복귀, 거절 후 재시도, 중복 콜백, 응답 유실 후 조회, 동시 예약 충돌, 환불 및 정산 대조 | 시험 상점 자료와 내부 주문을 대조한다. 미확정 주문은 조회로 기존 승인 여부를 먼저 확인한다. |

## 현장 비교 자료

`field.mode`에 `field`를 넣고 [접수대 비교 API](../apps/api/src/edt_api/reception_validation.py)의 `GET /v1/predictions/{prediction_id}/reception-report?mode=field` 결과를 `field.reception_report`에 넣는다. 비식별 접수대 코드를 유지하며 이름이나 불필요한 세부 항목은 제외한다. 사용 필드는 다음과 같다.

- `blind`, `synthetic`, `stale`, `run_count`, `excluded_samples`로 사전 고정 여부, 연습 여부, 보정 시점 차이와 완료 회차를 점검한다.
- `stations`의 `station_id`, `wait`와 `service`별 `samples`, `predicted`, `observed`를 사용한다. 대기와 접수 소요는 표본 수가 다를 수 있다. 관측 평균에서 예측 평균을 뺀 초 단위 차이를 표시한다. 입력 평균이 반올림되어 API에서 원본 값으로 계산한 차이와 끝자리가 다를 수 있다.
- `predicted_exit_s`와 `observed_exit_s`는 행사 종료 기준 시각부터 같은 관찰 대상의 퇴장 완료까지의 시간이다. `predicted_congestion_areas`와 `observed_congestion_areas`에는 같은 도면 기준의 혼잡 구역 코드 목록을 넣는다. 실제로 혼잡이 없었다면 빈 배열, 관측하지 못했다면 빈칸인 null로 둔다. 이 두 지표는 현장 담당자가 별도로 입력한다.

관측이 부족하면 해당 항목은 보류한다. 검증 결론에는 관찰 범위, 제외된 표본, 합의한 허용 오차와 재측정할 조건을 함께 기록한다.

## 결제 대조 자료

`payments.mode`는 시험 상점인 `test`로 한정한다. `provider`와 `reservations`에는 각각 시험 상점과 내부 예약의 **주문별 최종 상태**를 정리한다. 동일한 일회성 가명 주문 코드를 양쪽에 사용한다. 한 주문의 여러 부분 환불은 합산한다.

| 필드 | 의미 |
|---|---|
| `order`, `status` | 가명 번호와 대조용 상태. 잔액이 있으면 `paid`, 전액 환불했으면 `refunded`를 쓴다. 미확정 주문은 `pending`으로 남겨 심사를 보류한다. |
| `amount_krw`, `refund_krw`, `net_krw` | 승인 원금, 누적 환불액, 수수료 차감 전 잔액을 원 단위 정수로 적는다. |
| `space`, `starts_at`, `ends_at` | 유효한 예약의 가명 공간 코드와 시간대가 포함된 ISO 8601 시각. 같은 장소에서 종료 시각과 다음 시작 시각이 일치하는 경우는 허용한다. |

실제 상점 정산금과 수수료, 환불 처리 책임자, 호스트별 지급 내역은 별도 대조하고 `refund_and_settlement_review`에 확인 기록을 연결한다. 위 상태 값은 검토용으로 정리한 상태다. [현재 대관 승인 코드](../apps/api/src/edt_api/rental_payments.py)는 단일 상점의 일회성 승인을 처리한다. 실제 환불과 호스트별 정산은 운영 지원 범위를 결정하고 별도 구현·검증해야 한다.

## 네트워크가 필요 없는 회귀 검사

```powershell
$env:PYTHONUTF8='1'
.\.venv\Scripts\python.exe -m pytest tools/test_check_phase14.py apps/api/tests/test_rental_payments.py::test_payment_mode_is_separate_from_billing_and_defaults_to_off apps/api/tests/test_rental_payments.py::test_mismatched_receipt_never_books
```

[검사 자료](../tools/test_check_phase14.py)는 합성 사례다. 연습 및 사후 고정 예측, 누락된 지표, 미확정·중복·금액 차이, 시간대가 다른 예약 충돌, 선행 조건 누락을 시험한다. [결제 검사](../apps/api/tests/test_rental_payments.py)는 모의 응답으로 결제 기본값과 불일치 처리만 확인한다. 실제 파일럿·운영·결제사 검증은 남아 있다.
