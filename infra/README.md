# 시설팀 파일럿 배포

팀 가입을 공개하거나 정기결제를 시작하기 전에 [고객용 배포 절차](COMMERCIAL.md)에서 이메일 인증과 백업 설정을 확인하세요.

프로젝트 루트에서 실행합니다. Docker Compose v2, Python 3와 활성 카탈로그의 GLB가 필요합니다. 새 체크아웃에서는 [프로젝트 안내](../README.md)의 Blender 명령으로 자작 소품을 먼저 생성합니다.

## 첫 실행

```sh
python infra/prepare_pilot.py --init
docker compose -f infra/compose.pilot.yml build api web
docker compose -f infra/compose.pilot.yml up -d --no-build --wait
docker compose -f infra/compose.pilot.yml ps -a
```

첫 명령은 활성 소품의 헤더·파일 크기를 확인해 웹과 API용 공통 카탈로그를 묶고, 새 디렉터리에 DB 암호 두 개를 만듭니다. 암호는 기본적으로 Git에서 제외된 `var/release/secrets`에 저장됩니다. Windows에서는 이 폴더의 NTFS 접근 권한을 운영자 계정으로 제한합니다. 기존 설치에 새 버전을 올릴 때는 `--init`을 생략해 같은 암호를 사용합니다.

기본 주소는 [로컬 파일럿](https://localhost)입니다. API와 워커는 전용 DB와 파일 볼륨을 함께 사용합니다. DB 마이그레이션이 성공해야 두 서비스를 시작합니다. `ps -a`에서 `migrate`의 정상 종료 상태는 `Exited (0)`입니다. 다른 기기에서 접속할 주소는 아래 호스트 설정을 사용합니다.

## 주소와 인증서

기본 구성은 루프백의 80·443번 포트에 바인딩합니다. Caddy가 발급한 로컬 인증서는 이 설치에서만 사용하는 인증 기관에 연결됩니다. 테스트 클라이언트에서 이 주소를 검증하려면 **공개** 루트 인증서를 복사한 뒤 해당 요청에 지정합니다.

```sh
docker compose -f infra/compose.pilot.yml cp edge:/data/caddy/pki/authorities/local/root.crt var/release/pilot-root.crt
curl --cacert var/release/pilot-root.crt https://localhost/api/v1/health
```

브라우저에서 로컬 주소를 신뢰하려면 관리자가 공개 루트 인증서의 출처와 지문을 확인한 뒤 테스트 기기의 인증서 정책에 맞게 추가합니다. 인증서 볼륨에는 비공개 키도 있으므로 접근을 제한합니다.

외부 시설팀에 제공할 때는 운영자가 관리하는 도메인의 DNS를 배포 호스트로 연결합니다. Compose를 실행하는 환경의 `GROUNDPLAN_HOST`에는 호스트 이름, `GROUNDPLAN_BIND`에는 요청을 받을 인터페이스의 IP를 설정합니다. 방화벽과 라우터에서 80·443번 포트를 연결한 뒤 Compose를 다시 적용합니다. Caddy가 공개 인증서를 발급하고 갱신할 수 있어야 합니다. 배포 후 실제 고객 기기에서 인증서와 공유 링크를 확인합니다. [Caddy HTTPS 운영 안내](https://caddyserver.com/docs/automatic-https)

## 외부 팀 인계 확인

운영자가 팀별 원본 업로드에 공통 상한을 적용할 때는 Compose 환경 변수 `EDT_WORKSPACE_UPLOAD_LIMIT_BYTES`를 바이트 단위로 지정합니다. 생략하면 팀 소유자의 예산 설정을 사용하고, 둘 다 지정하면 낮은 값이 적용됩니다. 예를 들어 1 GiB는 1073741824입니다. 미리보기·공유 사본과 시뮬레이션 파일은 계정의 파일 저장소 합계에서 확인합니다. 이 파일들의 증가량과 디스크 여유 공간은 운영 측에서 함께 확인합니다.

1. 예제 목록에서 호텔 연회장을 열고 팀 계정을 만듭니다. 예제를 복제해 원탁 지름을 1.50m로 저장하고 GLB 한 개를 업로드합니다.
2. **비교·설치 자료**에서 해당 리비전의 링크를 발행합니다. 다음 리비전의 원탁 지름을 1.40m로 수정합니다.
3. 로그인하지 않은 휴대폰에서 기존 링크를 엽니다. 3D 투어가 열리고 설치 CSV에는 발행 당시 지름인 1.50m가 남아 있어야 합니다.
4. 보행 시뮬레이션을 실행하고 완료된 회차의 재생을 엽니다. 새 버전 적용 후 같은 링크에서 모델·설치표·재생 파일을 다시 확인합니다.

## 업데이트와 복구

### 팀 구독 운영

공개 요금표는 `/pricing`, 소유자의 구독 및 결제 내역은 `/billing`에서 확인합니다. 기본 파일럿은 유료 판매가 꺼져 있습니다. 토스페이먼츠 자동결제용 상점 계약과 테스트·운영 키는 각각 준비합니다. 테스트 상점과 운영 상점에는 독립적인 DB와 비밀 키를 사용합니다. [토스페이먼츠 카드 자동결제 연동](https://docs.tosspayments.com/guides/v2/billing/integration)

| 운영 설정 | 값 |
| --- | --- |
| `EDT_BILLING_MODE`, `EDT_TOSS_CLIENT_KEY` | 상점 환경 `test` 또는 `live`와 이에 대응하는 클라이언트 키 |
| `EDT_BILLING_PLAN_NAME`, `EDT_BILLING_MONTHLY_KRW` | 고객에게 표시할 요금제 이름과 월 최종 청구액(원) |
| `EDT_BILLING_STORAGE_BYTES`, `EDT_BILLING_MONTHLY_RUNS` | 유료 팀의 원본 업로드 바이트와 월간 시뮬레이션 회차 |
| `EDT_BILLING_FREE_STORAGE_BYTES`, `EDT_BILLING_FREE_MONTHLY_RUNS` | 무료 팀에 제공할 같은 두 항목 |
| `toss-secret`, `billing-vault` | `GROUNDPLAN_SECRETS_DIR` 아래 상점 시크릿 키 파일과 별도의 Fernet 키 파일. Fernet 키는 암호학적 난수 32바이트의 URL-safe Base64 인코딩을 사용 |

팀이 합의한 가격과 한도를 입력한 뒤 다음 명령으로 API와 청구 워커를 시작합니다. 구독 첫 결제와 월 갱신에는 동의 당시 금액을 적용합니다. 운영자가 새 가격을 게시하면 새 신청에 반영됩니다. 기존 구독을 유지하면서 신규 판매를 중지하려면 요금제 이름을 비운 뒤 같은 구성으로 API를 갱신합니다. 클라이언트와 데이터 복구 계정에는 결제 시크릿을 제공하지 않습니다.

```sh
docker compose -f infra/compose.pilot.yml -f infra/compose.billing.yml config --quiet
docker compose -f infra/compose.pilot.yml -f infra/compose.billing.yml up -d --no-build --wait
```

유료 플랜은 무료 플랜보다 용량이나 회차가 커야 하며 운영 상한 안에 들어야 합니다. 팀 소유자가 더 낮은 예산을 정하면 그 예산이 먼저 적용됩니다. 업로드 원본은 한 번만 계산합니다. 시뮬레이션 회차는 한국 시간 매월 1일에 새로 집계하고 결제는 구독일을 기준으로 한 달마다 진행합니다. 해지를 예약한 팀은 결제한 기간까지 기존 한도를 쓰며, 만료 후에도 저장한 도면·GLB와 완료된 작업을 열 수 있습니다.

결과를 알 수 없는 청구는 같은 주문으로 조회합니다. 카드사가 확정 거절하면 다음 시도는 소유자가 요청합니다. `billing-worker`는 시뮬레이션과 별도로 실행됩니다. 운영 확인에는 상점 관리자에서 주문과 청구 내역을 대조합니다. 암호화 키와 상점 키는 DB 백업과 별도 경로에 보관합니다.

결제 중인 DB를 복원하면 복원본은 자동 갱신을 멈추고 기존 카드 참조를 제거합니다. 확인된 결제 기간은 원래 종료 시각까지 유지됩니다. 서비스 전환 전 백업 이후의 승인·해지와 미확정 주문을 상점 기록과 대조하고, 기존 청구 워커가 정지했는지 확인합니다. 복원본에서 다음 결제는 팀 소유자가 새로 동의해 카드를 등록한 뒤 진행합니다. 미확정 거래가 남은 팀은 운영자가 먼저 정산합니다.

복원된 미확정 주문은 원래 상점 설정에서 아래 명령으로 조회합니다. 승인 일시와 금액이 확인되면 해당 이용 기간과 명세를 복원하고 자동 갱신은 중지 상태로 둡니다. 결제사가 주문을 찾지 못하면 미확정으로 보존합니다. 운영자가 상점에서 미승인을 별도로 확인한 주문에만 같은 명령 끝에 `--merchant-confirmed-no-payment`를 추가합니다. 조회 결과도 주문 없음일 때 해당 시도를 종료합니다.

```sh
docker compose -f infra/compose.pilot.yml -f infra/compose.billing.yml run --rm --no-deps billing-worker python -m edt_api.billing_worker --reconcile-restored ORDER_ID
```

### 자동 백업

운영 환경에서는 `GROUNDPLAN_BACKUP_DIR`에 시설 자료를 보관할 비공개 디렉터리의 절대 경로를 지정합니다. 설치별로 빈 경로를 준비하고, 컨테이너 사용자(UID 10001)가 이 위치에 쓸 수 있도록 설정합니다. 운영 DB와 다른 저장소에 마운트합니다.

```sh
docker compose -f infra/compose.pilot.yml --profile backup config --quiet
docker compose -f infra/compose.pilot.yml --profile backup up -d --no-build --wait
docker compose -f infra/compose.pilot.yml --profile backup exec -T backup python -m edt_api.backup_job /archive --check
```

첫 실행과 이후 24시간마다 DB와 참조 파일을 같은 시점으로 백업합니다. 새 백업의 파일 크기와 SHA-256을 재검사한 뒤 `auto-…Z` 폴더로 발행하고 최근 자동 백업 7개를 보관합니다. 수동 백업은 별도 이름으로 저장합니다. 실패하면 5분 뒤 재시도하며, 최근 26시간 안에 완료한 백업이 없으면 상태 검사가 실패합니다. 운영 모니터링에서 `backup` 컨테이너의 상태와 저장소 여유 용량을 확인합니다.

메일·결제를 함께 운영할 때는 배포에 사용한 모든 `-f` 옵션을 위 명령에도 적용합니다. 마지막 명령을 호스트 모니터링에서 5분마다 실행하고 종료 코드가 0이 아니거나 확인 결과가 끊기면 담당자에게 알리도록 설정합니다. 서비스가 멈추면 컨테이너 안의 상태 검사도 중단되므로 외부 감시가 필요합니다. 검증된 백업은 별도의 암호화된 저장소에 복제하고, 정기적으로 복제본을 복원해 봅니다.

아래의 `<백업명>`을 보관한 디렉터리 이름으로 바꾸면 DB 접속 없이 복사본을 검사할 수 있습니다. 복구 시에는 검증한 디렉터리를 다음 절의 `pilot-01` 위치에 사용합니다.

```sh
docker compose -f infra/compose.pilot.yml --profile backup exec -T backup python -m edt_api.recovery verify "/archive/<백업명>"
```

### 백업과 별도 호스트 복구

새 마이그레이션을 적용하기 전에 현재 DB와 비공개 모델·재생 파일을 함께 백업합니다. [팀 공간 백업과 복원](../README.md#팀-공간-백업과-복원)의 도구가 백업한 시점의 파일 참조를 기록합니다. 별도 호스트에 백업을 보관하고 복구 시간을 측정합니다. 평소 API와 워커가 사용하는 DB 역할은 새 DB를 만드는 권한이 없으므로 복구 작업에 별도의 유지보수 역할을 사용합니다.

릴리스마다 `GROUNDPLAN_RELEASE`에 새 태그를 설정하고 아래 명령을 같은 환경에서 순서대로 실행합니다. 기존 DB와 파일은 Compose의 이름 있는 볼륨에 저장됩니다. 이전 릴리스에서 사용한 비밀 파일과 프로젝트 이름 `groundplan-pilot`을 유지합니다.

```sh
python infra/prepare_pilot.py
docker compose -f infra/compose.pilot.yml build api web
docker compose -f infra/compose.pilot.yml up -d --no-build --wait
```

### 백업에서 별도 설치 복구

실행 중인 API에서 새 백업을 만들고 컨테이너 밖으로 복사합니다. 아래의 `pilot-01`은 매회 새 이름으로 바꿉니다. 백업은 팀 도면과 계정 정보를 포함하므로 운영자가 접근을 제한한 저장소로 옮깁니다.

```sh
docker compose -f infra/compose.pilot.yml exec -T api python -m edt_api.recovery backup /tmp/pilot-01
docker compose -f infra/compose.pilot.yml cp api:/tmp/pilot-01 var/release/pilot-01
```

**새 호스트의 PowerShell 예시**입니다. 백업을 `var/release/pilot-01`에 두고 당시와 같은 릴리스의 소스에서 시작합니다. 백업에 포함된 공개 카탈로그를 사용하면 Blender로 소품을 다시 생성할 필요가 없습니다. 준비 도구가 카탈로그와 각 활성 GLB의 체크섬을 확인합니다.

```powershell
python infra/prepare_pilot.py --init --from-backup var/release/pilot-01
docker compose -f infra/compose.pilot.yml build api web
docker compose -f infra/compose.pilot.yml up -d --no-build --wait db
New-Item -ItemType Directory -Path var/recovered
docker compose -f infra/compose.pilot.yml run --rm --no-deps -T `
  -v "${PWD}/var/release/secrets/db-admin-password:/run/secrets/restore_password:ro" `
  -v "${PWD}/var/release/pilot-01:/archive:ro" -v "${PWD}/var/recovered:/recovered" `
  -e EDT_DATABASE_URL=postgresql+psycopg://postgres@db:5432/postgres `
  -e EDT_DATABASE_PASSWORD_FILE=/run/secrets/restore_password `
  api python -m edt_api.recovery restore /archive --database groundplan_recovered --owner groundplan --destination /recovered/set01
$env:GROUNDPLAN_DATABASE = 'groundplan_recovered'
$env:GROUNDPLAN_STORAGE_MOUNT = (Resolve-Path var/recovered/set01/storage).Path
docker compose -f infra/compose.pilot.yml up -d --no-build --wait
```

새 DB를 만드는 일회성 복원 컨테이너만 DB 관리자 암호를 받습니다. 복구한 DB·테이블의 소유자는 서비스 역할 `groundplan`입니다. Linux에서 호스트 디렉터리를 바인드 마운트할 때는 컨테이너의 UID 10001이 복원 출력 디렉터리에 쓸 수 있게 설정합니다. 변경한 두 환경 변수는 다음 배포에도 적용되도록 설치 설정에 보관합니다.

복원 시 이전 로그인 세션, 초대 링크, 메일 인증 코드와 계정 복구 코드는 폐기합니다. 팀 자료를 공개하기 전에 백업 뒤에 철회한 공유 링크·권한과 변경된 비밀번호를 반영합니다. 운영자가 다시 로그인해 새 배치안을 저장하고, 기존 고객 링크의 도면과 수량표를 점검한 뒤 서비스 주소를 전환합니다.
