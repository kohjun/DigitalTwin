# DreyfussLab 고객용 배포

정식 도메인은 `DreyfussLab.com`으로 계획하고 있습니다. 도메인을 연결할 때 `GROUNDPLAN_HOST` 값을 `dreyfusslab.com`으로 지정하고 로그인, 공유 링크, 결제 복귀 주소를 확인합니다. 기존 배포와 호환되도록 환경 변수 이름은 유지합니다.

조인어스 전용 서버를 이 PC에서 관리하려면 [비공개 베타 운영 안내](PRIVATE_BETA.md)를 확인하세요.

프로젝트 루트에서 실행합니다. 내부 시연, 결제사 테스트, 운영 환경의 호스트와 데이터베이스, 파일 저장소, 키를 분리하세요. 서로 다른 Compose 프로젝트 이름을 사용하고 기존 프로젝트를 업데이트할 때는 같은 이름을 유지합니다.

## 배포 전 준비

1. [기본 설치](README.md#첫-실행)에 따라 카탈로그와 DB 암호 파일을 준비합니다. 기존 DB를 업그레이드할 때는 복구 가능한 백업부터 확인합니다. 원본을 다시 초기화하지 않습니다.
2. `GROUNDPLAN_HOST`에 HTTPS로 서비스할 호스트 이름을 지정하고 `GROUNDPLAN_BIND`를 배포 환경에 맞게 설정합니다. 외부 공개 시 DNS와 인증서 발급, 80·443 포트 연결을 먼저 확인합니다. API와 DB 포트는 직접 공개하지 않습니다.
3. `GROUNDPLAN_BACKUP_DIR`에 애플리케이션 저장소와 분리된 백업 디렉터리의 절대 경로를 지정합니다. 미리 생성한 뒤 컨테이너 실행 계정에 접근 권한을 부여합니다. [백업 및 복구](README.md#자동-백업)에 따라 암호화한 원격 복제본과 외부 경보를 구성합니다.
4. `EDT_SMTP_HOST`, `EDT_SMTP_USER`, `EDT_SMTP_SENDER`를 설정합니다. 발신자는 검증된 주소만 입력합니다. `EDT_SMTP_PORT` 기본값은 587이며 STARTTLS를 사용합니다. 465는 연결부터 TLS를 사용합니다. 비밀번호는 `GROUNDPLAN_SECRETS_DIR` 아래 `smtp-password` 파일에 보관합니다. 기본 디렉터리는 `var/release/secrets`입니다.
5. [구독 운영](README.md#팀-구독-운영)에서 요금과 무료·유료 한도, 토스페이먼츠 상점 키, 결제 암호화 키를 설정합니다. 판매 전 요금과 이용 조건, 환불 및 개인정보 처리 안내, 고객 문의 경로를 운영 주체가 확정합니다.

## 실행

아래 명령은 메일 인증, 구독, 자동 백업을 함께 사용합니다. 결제를 열지 않는 환경에서는 모든 명령에서 `-f infra/compose.billing.yml`만 제거합니다. 공개 가입 서버에서는 메일 설정을 유지하세요. 메일 설정 없이 기본 파일럿만 실행하면 이메일 소유 여부를 확인하지 않습니다.

```sh
docker compose -f infra/compose.pilot.yml -f infra/compose.mail.yml -f infra/compose.billing.yml --profile backup config --quiet
docker compose -f infra/compose.pilot.yml -f infra/compose.mail.yml -f infra/compose.billing.yml --profile backup build api web
docker compose -f infra/compose.pilot.yml -f infra/compose.mail.yml -f infra/compose.billing.yml --profile backup up -d --no-build --wait
docker compose -f infra/compose.pilot.yml -f infra/compose.mail.yml -f infra/compose.billing.yml --profile backup ps -a
```

## 공개 전 인수 검사

- 신규 계정에서 인증번호 없이 가입이 차단되고 실제 메일함에서 받은 8자리 번호로 가입되는지 확인합니다. 인증번호는 10분간 유효합니다. 재전송은 1분 후 가능하며 5회 잘못 입력하면 새 번호가 필요합니다.
- 기존 파일럿 계정은 로그인 후 계정 설정에서 이메일 인증을 마쳐야 이메일로 비밀번호를 변경할 수 있습니다. 기존 복구 코드 경로도 유지됩니다. 비밀번호 재설정 후 이전 세션이 만료되는지 두 기기에서 확인합니다.
- 같은 주소에서 로그인과 복구 코드 발급을 합쳐 연속 6회 비밀번호가 틀리면 마지막 실패부터 1분간 확인을 제한합니다. 이때 비밀번호 재설정은 계속 가능합니다. 외부 게이트웨이의 요청량 제한과 실패율 경보는 별도로 설정합니다.
- 서로 다른 두 팀에서 공간과 파일, 시뮬레이션 결과가 분리되는지 확인합니다. 초대 수락과 취소, 열람자 전환, 접근 회수도 확인합니다.
- 테스트 상점에서 가입, 첫 결제, 조회, 해지와 재개, 실패 후 재결제 및 한도 변경을 확인합니다. 결제 결과가 불분명하면 먼저 조회합니다. 복원 후에는 결제사 내역과 대조하기 전 재청구하지 않습니다.
- 최신 백업을 별도 DB와 빈 파일 저장소에 복원해 서비스가 기동되는지 확인합니다. 복원본에서는 세션과 초대 링크, 이메일 인증번호 및 이전 복구 코드가 폐기됩니다. 미인증 계정의 복구 방안도 사전에 준비합니다.
- 운영 도메인에서 메일 수신, 결제 콜백, 업로드, 작업 큐, 오류 및 백업 경보를 최종 확인한 뒤 가입을 엽니다.
