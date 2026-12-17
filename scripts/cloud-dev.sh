#!/usr/bin/env bash
# GitHub Codespaces and Codex Cloud use separate setup and runtime shells.
set -euo pipefail
cd -- "$(dirname -- "$0")/.."
if [[ "$(uname -s)" != Linux ]]; then
  echo "이 명령은 Linux 클라우드 개발 컨테이너 전용입니다." >&2
  exit 2
fi

state="$PWD/var/cloud-dev"
if [[ -L var || -L "$state" ]]; then
  echo "클라우드 개발 전용 경로에 심볼릭 링크를 사용할 수 없습니다." >&2
  exit 2
fi
export PATH="$state/tools/node_modules/.bin:$state/tools/uv/bin:$PATH"
export UV_PROJECT_ENVIRONMENT="$state/venv" UV_LINK_MODE=copy UV_NO_ENV_FILE=1
export NEXT_TELEMETRY_DISABLED=1 EDT_SKIP_CLEANUP=1 PYTHONUTF8=1

if [[ "${1:-}" == setup ]]; then
  # The JavaScript devcontainer and Codex images ship with Node and npm.
  node -e 'const [major, minor] = process.versions.node.split(".").map(Number); if (major < 22 || major === 22 && minor < 18) {console.error("Node.js 22.18 이상 또는 24가 필요합니다.");process.exit(1)}'
  # Keep package installs and the project venv separate from local toolchains.
  if ! compgen -G '/usr/lib/postgresql/*/bin/initdb' >/dev/null || ! dpkg -s python3-venv libgomp1 >/dev/null 2>&1; then
    root=()
    if (( EUID != 0 )); then root=(sudo -n); fi
    "${root[@]}" apt-get update
    "${root[@]}" env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      python3-venv libgomp1 postgresql postgresql-client
  fi
  if [[ ! -x "$state/tools/uv/bin/uv" ]]; then
    python3 -m venv "$state/tools/uv"
    "$state/tools/uv/bin/python" -m pip install --disable-pip-version-check uv==0.11.16
  fi
  if [[ ! -x "$state/tools/node_modules/.bin/pnpm" ]]; then
    npm install --prefix "$state/tools" --no-save --no-package-lock --no-audit --no-fund --ignore-scripts \
      "$(node -p 'require("./package.json").packageManager')"
  fi
  hash -r
  uv sync --locked --all-packages --inexact
  pnpm install --frozen-lockfile
  echo "설치 완료. bash scripts/cloud-dev.sh start 로 시작하세요."
  exit 0
fi

if [[ ! -x "$state/venv/bin/python" || ! -x "$state/tools/node_modules/.bin/pnpm" ]]; then
  echo "먼저 bash scripts/cloud-dev.sh setup 을 실행하세요." >&2
  exit 2
fi
export PATH="$state/venv/bin:$PATH"
exec "$state/venv/bin/python" scripts/cloud_dev.py "$@"
