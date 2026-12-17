[CmdletBinding()]
param(
  [Parameter(Mandatory)]
  [ValidateSet('prepare', 'install', 'start', 'status', 'invite-owner', 'revoke-owner-invite', 'stop')]
  [string]$Action,
  [string]$OwnerEmail
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$data = Join-Path $root 'var\joinus-beta'
$python = Join-Path $root '.venv\Scripts\python.exe'
$plan = Join-Path $data 'joinus.json'
$handoff = Join-Path $data 'handoff'
$compose = @('compose', '-p', 'groundplan-joinus-beta',
  '-f', 'infra/compose.pilot.yml', '-f', 'infra/compose.beta.yml', '-f', 'infra/compose.beta.local.yml')

function Invoke-JoinusCompose {
  param([string[]]$Arguments)
  & docker @compose @Arguments
  if ($LASTEXITCODE -ne 0) { throw "Docker Compose failed ($LASTEXITCODE)" }
}

function Invoke-JoinusPython {
  param([string[]]$Arguments)
  & $python @Arguments
  if ($LASTEXITCODE -ne 0) { throw "Local preparation failed ($LASTEXITCODE)" }
}

# Keep the local installation independent of the pilot and any caller's project defaults.
$settings = @{
  GROUNDPLAN_RELEASE='joinus-private-v1'
  GROUNDPLAN_HOST='joinus.localhost:8443'
  GROUNDPLAN_BIND='127.0.0.1'
  GROUNDPLAN_DATABASE='groundplan'
  GROUNDPLAN_STORAGE_MOUNT='files'
  GROUNDPLAN_SECRETS_DIR='../var/joinus-beta/secrets'
  GROUNDPLAN_BACKUP_DIR='../var/joinus-beta/backups'
  PYTHONUTF8='1'
}
$saved = @{}
Push-Location $root
try {
  foreach ($key in $settings.Keys) {
    $saved[$key] = [Environment]::GetEnvironmentVariable($key)
    [Environment]::SetEnvironmentVariable($key, $settings[$key])
  }
  if ($Action -eq 'prepare') {
    foreach ($dir in @($data, $handoff, (Join-Path $data 'backups'))) {
      if (-not (Test-Path -LiteralPath $dir -PathType Container)) {
        New-Item -Path $dir -ItemType Directory | Out-Null
      }
    }
    if (-not (Test-Path -LiteralPath (Join-Path $data 'secrets'))) {
      Invoke-JoinusPython @('-c', 'from infra.prepare_pilot import init_secrets; init_secrets()')
    }
    Invoke-JoinusPython @('-m', 'edt_api.joinus_beta', '--output', $plan)
    Invoke-JoinusCompose @('--profile','backup','config','--quiet')
    return
  }
  if ($Action -eq 'stop') {
    Invoke-JoinusCompose @('--profile','backup','stop')
    return
  }
  if ($Action -eq 'install') {
    if (-not (Test-Path -LiteralPath $plan -PathType Leaf)) { throw 'Run prepare first.' }
    Invoke-JoinusCompose @('build','api','web')
    Invoke-JoinusCompose @('up','-d','--no-build','--wait')
    Invoke-JoinusCompose @('run','--rm','--no-deps','-T','--volume',"${plan}:/input/joinus.json:ro",
      'api','python','-m','edt_api.beta','reserve','--plan','/input/joinus.json')
  }
  if ($Action -in @('install','start')) {
    Invoke-JoinusCompose @('--profile','backup','up','-d','--no-build','--wait')
  }
  if ($Action -eq 'invite-owner') {
    if ([string]::IsNullOrWhiteSpace($OwnerEmail)) { throw 'Specify -OwnerEmail.' }
    $file = 'owner-' + [guid]::NewGuid().ToString('N') + '.txt'
    Invoke-JoinusCompose @('run','--rm','--no-deps','-T','--volume',"${handoff}:/handoff",
      'api','python','-m','edt_api.beta','invite-owner','--email',$OwnerEmail,'--output',"/handoff/$file")
    Write-Output ('Private link saved to ' + (Join-Path $handoff $file))
    return
  }
  if ($Action -eq 'revoke-owner-invite') {
    Invoke-JoinusCompose @('exec','-T','api','python','-m','edt_api.beta','revoke-owner-invite')
    return
  }
  Invoke-JoinusCompose @('--profile','backup','ps','-a')
  Invoke-JoinusCompose @('exec','-T','api','python','-m','edt_api.beta','status')
  Invoke-JoinusCompose @('--profile','backup','exec','-T','backup','python','-m','edt_api.backup_job','/archive','--check')
  Write-Output 'https://joinus.localhost:8443/account'
} finally {
  foreach ($key in $saved.Keys) { [Environment]::SetEnvironmentVariable($key, $saved[$key]) }
  Pop-Location
}
