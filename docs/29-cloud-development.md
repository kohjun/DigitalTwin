# 클라우드 개발과 개인 자료 보존

코드는 Git으로 옮기고, DB와 원본 자료는 접근 권한이 제한된 별도 저장소에 보관합니다. 클라우드에서는 빈 개발 DB로 시작할 수 있습니다. 로컬 백업 명령은 네트워크로 자료를 전송하거나 원본을 정리하지 않습니다.

## 클라우드에서 시작하기

변경한 설정 파일이 포함된 커밋을 선택합니다. 새 환경에 운영용 비밀번호, 결제 키, 고객 자료를 등록하지 마세요.

- [GitHub Codespaces](https://docs.github.com/en/codespaces/developing-in-a-codespace/creating-a-codespace-for-a-repository)에서 이 저장소와 브랜치를 선택합니다. [개발 컨테이너](../.devcontainer/devcontainer.json)는 [Node 24 이미지](https://github.com/devcontainers/images/tree/main/src/javascript-node)를 사용하며 생성 후 설치 명령을 자동 실행합니다.
- [Codex Cloud](https://developers.openai.com/codex/cloud/)에서 **Work in → Cloud**를 선택하고 이 저장소를 연결합니다. Debian 또는 Ubuntu 기반 환경에서 Node 24, npm, 패키지 설치 권한과 설치 중 인터넷 연결이 필요합니다. [환경 설정](https://developers.openai.com/codex/cloud/environments/)에서 사용자 지정 설치와 캐시 재사용 시 유지보수 명령을 지원하면 양쪽에 아래 명령을 지정합니다. 수동 설치나 의존성 변경 뒤에도 같은 명령을 사용합니다.

~~~bash
bash scripts/cloud-dev.sh setup
~~~

저장소 루트에서 다음 명령으로 개발용 PostgreSQL, 마이그레이션, API, 작업 처리기, 웹을 시작합니다.

~~~bash
bash scripts/cloud-dev.sh start
~~~

[포트 목록](https://docs.github.com/en/codespaces/developing-in-a-codespace/forwarding-ports-in-your-codespace)에서 **4310**만 비공개로 열고 미리보기 주소를 사용하세요. 웹이 API를 중계합니다. DB는 전용 Unix 소켓으로만 연결합니다. 종료는 Ctrl+C입니다. 서버를 중지한 뒤 아래 명령으로 점검합니다.

~~~bash
bash scripts/cloud-dev.sh check
bash scripts/cloud-dev.sh exec python -m pytest apps/api/tests/test_project_sync.py
~~~

설치 시 잠금 파일을 사용합니다. 도구와 개발 저장소는 작업 공간의 `var/cloud-dev`에 둡니다. Linux root 세션은 PostgreSQL 데이터만 시스템 postgres 계정의 전용 경로에 둡니다. 새 환경으로 개발 DB가 자동 이전되지는 않습니다. 개인 GLB가 없으면 기본 가구를 사용합니다. 비공개 둘러보기와 시뮬레이션 결과도 Git에 포함되지 않습니다. 해당 공간이 필요하면 사용 권한이 있는 모델과 실행 자료만 검증된 복원본에서 같은 상대 경로로 옮긴 뒤 개발 서버를 재시작하세요. 웹 공개 디렉터리에는 전체 아카이브나 DB를 두지 마세요.

## Windows PC에서 백업과 복원 검증을 한 번에 실행하기

- 기존 프로젝트의 Python 3.13 가상환경과 PostgreSQL 18 도구를 사용합니다. 가상환경이 없는 새 사본에서는 저장소 루트에서 `uv sync --locked --all-packages`를 실행합니다. `pg_ctl`, `initdb`, `psql`, `pg_dump`, `pg_restore`가 PATH에 있어야 합니다.
- 로컬 Docker 엔진을 켜고 프로젝트의 DB, API, 워커와 에셋 편집을 정상 종료하세요. DB 볼륨은 그대로 보존합니다. [파일 단위 백업](https://www.postgresql.org/docs/18/backup-file.html)은 해당 클러스터가 중지된 상태에서 진행합니다. Docker의 원본 DB 볼륨은 읽기 전용으로 열며, 로컬에 이미 있는 프로젝트용 `postgres:17-alpine` 이미지로 격리된 복사본만 기동합니다.
- 백업과 복원본을 동시에 보관할 공간을 확보합니다. 출력 위치는 저장소 밖의 새 폴더여야 합니다. 기존 경로는 덮어쓰지 않습니다.

~~~powershell
$env:PYTHONUTF8 = '1'
.\.venv\Scripts\python.exe -m tools.cloud_backup inventory
.\.venv\Scripts\python.exe -m tools.cloud_backup run
~~~

첫 명령은 원본 목록과 용량을 확인합니다. 실행 전 집계에는 나중에 복사하는 Docker 파일이 포함되지 않습니다. 두 번째 명령은 대상 검색, 백업, 새 폴더로 복원, 무결성 대조를 순서대로 실행합니다. 기본 위치는 사용자 홈 아래 `DreyfussLab-Backups\yyyyMMdd-HHmmss`입니다. 다른 디스크에 직접 쓰려면 아래처럼 지정합니다. 같은 실행을 반복할 때마다 새 경로를 사용합니다.

~~~powershell
$run = Join-Path 'E:\DreyfussLab-Backups' (Get-Date -Format 'yyyyMMdd-HHmmss')
.\.venv\Scripts\python.exe -m tools.cloud_backup run --destination $run
if ($LASTEXITCODE -ne 0) { throw '백업 또는 복원 검증 실패' }
Get-Content -LiteralPath "$run\restored\verified.json" -Encoding UTF8
~~~

### 수집 범위

| 대상 | 보존 및 검증 방법 |
| --- | --- |
| Docker | [대상 Compose 프로젝트](../tools/cloud_docker.py)의 개발·베타·파일럿·리허설 볼륨을 확인합니다. 템플릿을 제외한 모든 DB를 덤프하고 파일 볼륨, API에 연결된 저장소와 카탈로그를 수집합니다. 다른 프로젝트의 DB는 열지 않습니다. |
| 로컬 PostgreSQL | 프로젝트 var 폴더의 중지된 데이터 디렉터리를 물리 백업합니다. 복원 시 같은 운영체제와 PostgreSQL 주 버전에서 각 복사본의 복구 및 기동을 확인합니다. 조인어스 서버는 별도 논리 덤프도 만듭니다. |
| 논리 덤프 | 각 DB에서 동일 스냅샷으로 덤프와 테이블별 행 수를 구합니다. 새 로컬 서버에 복원해서 스키마·테이블·행 수를 대조하고 서버를 종료합니다. 원래 서버의 역할과 권한을 재현하지 않습니다. |
| SQLite 및 3D 자료 | [수집 경로와 필터](../tools/cloud_assets.py)에 따라 장소 색인, 업로드, 발행본, GLB, Blender 원본, 텍스처, 도면, 영상, 실행 결과 및 둘러보기 자료 등을 복사합니다. SQLite는 온라인 백업 후 무결성을 검사합니다. 활성 카탈로그 GLB, 파일 목록, 크기와 SHA-256을 대조합니다. |
| 이전 통합 백업 | var 아래 기존 복구 명세에 등록된 덤프·카탈로그·저장 파일을 보존하고 복사 전후 체크섬을 확인합니다. 과거 각 덤프를 개별 기동한 결과는 아닙니다. |

외부 에셋은 `--extra '이름=D:\Assets'`로 추가합니다. 다른 로컬 DB는 연결 문자열을 인수에 쓰지 말고 `--database-env EDT_DATABASE_URL`처럼 환경변수 이름을 넘깁니다. 이때 지정한 DB 하나만 추가합니다. 별도 에셋 경로 변수는 `EDT_STORAGE_DIR`, `EDT_PROP_CATALOG_DIR`, `EDT_PLACE_INDEX`를 확인합니다. 환경 파일은 자동으로 읽지 않습니다. Docker가 없는 PC에서만 `--no-docker`를 선택하며 이 경우 결과에 Docker 제외가 기록됩니다. 시스템 PostgreSQL, 다른 이름의 Compose 프로젝트, 브라우저에만 저장된 초안, 임의의 외부 폴더와 암호 관리자는 별도로 확인하세요.

## 보관 및 재검증

1. 종료 코드 0과 **restored/verified.json**을 모두 확인합니다. 실패 시 이미 생성된 파일은 그대로 두므로 새 위치를 사용해 다시 시도하세요. **archive/index.json**만으로 복원 성공을 판단하지 않습니다.
2. **archive** 폴더 전체가 보관 단위입니다. **scratch**는 작업 중 복사본, **restored**는 검증용입니다. 복원된 DB에는 실제 세션과 고객 데이터가 남을 수 있으므로 웹·워커·외부 서비스에 연결하지 마세요. 이 도구에는 암호화나 외부 업로드 기능이 없습니다. 별도 디스크나 접근이 제한된 암호화 저장소에 보관하고 검증 보고서의 인덱스 SHA-256은 별도 위치에 기록하세요.
3. 새 저장소에서 신뢰하는 백업을 다시 내려받아 인덱스 해시를 비교하고 아래 명령을 실행합니다. 예시는 같은 Windows 환경의 별도 드라이브를 사용합니다.

~~~powershell
$archive = 'E:\DreyfussLab-Backups\가져온백업\archive'
Get-FileHash -Algorithm SHA256 -LiteralPath "$archive\index.json"
.\.venv\Scripts\python.exe -m tools.cloud_backup verify $archive
.\.venv\Scripts\python.exe -m tools.cloud_backup restore $archive --destination 'D:\새복원검사'
~~~

**verify**는 목록과 파일을 읽어 확인합니다. **restore**는 실제로 새 경로에 복원합니다. 신뢰하지 않는 덤프는 실행하지 마세요. 복원본의 **assets** 안에 저장소 기준 상대 경로가 보존되며 Docker 자료는 **assets/external/docker-files**에 있습니다. 실제 서비스 이전 시에는 별도의 비공개 환경에서 권한·로그인·공유 링크 등을 다시 설정하고 주요 프로젝트가 열리는지 확인하세요. 별도 저장소의 복구 확인 전에는 PC의 원본을 보존하세요.
