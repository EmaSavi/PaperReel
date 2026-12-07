<#
.SYNOPSIS
  Start PaperReels locally with one command.

.DESCRIPTION
  1. Installs dependencies if needed (uv sync, npm install).
  2. Runs the ingest pipeline into web/public/data (skipped if data exists, unless -Refresh).
  3. Starts the API (FastAPI on 127.0.0.1:8000, if api/ exists; skip with -NoApi).
  4. Starts the Vite dev server on the LAN so a phone on the same Wi-Fi can open it
     (Vite proxies /api to the API, so the phone needs only port 5173).

.EXAMPLE
  ./scripts/dev.ps1
  ./scripts/dev.ps1 -Refresh -Journals jacs,angew,chemsci,natchem -Days 14
  ./scripts/dev.ps1 -Sample        # UI only, with generated sample data (no network)
#>
param(
  [switch]$Refresh,
  [switch]$Sample,
  [switch]$NoApi,
  [string]$Journals = "all",
  [int]$Days = 7
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$pipeline = Join-Path $root "pipeline"
$web = Join-Path $root "web"
$data = Join-Path $web "public\data"

foreach ($tool in "uv", "npm") {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "$tool not found in PATH" }
}

if (-not (Test-Path (Join-Path $web "node_modules"))) {
  Write-Host "==> npm install" -ForegroundColor Cyan
  Push-Location $web; npm install; Pop-Location
}

if ($Sample) {
  Write-Host "==> Starting web app with sample data" -ForegroundColor Cyan
  Push-Location $web; try { npm run dev:sample } finally { Pop-Location }
  return
}

Push-Location $pipeline
try {
  Write-Host "==> uv sync" -ForegroundColor Cyan
  uv sync --quiet
  if ($Refresh -or -not (Test-Path (Join-Path $data "index.json"))) {
    if (-not $env:CONTACT_EMAIL) {
      Write-Host "    (tip: set `$env:CONTACT_EMAIL for the Crossref polite pool)" -ForegroundColor DarkGray
    }
    Write-Host "==> Ingesting $Journals (last $Days days) into web/public/data" -ForegroundColor Cyan
    uv run python -m paperreels_pipeline.ingest --out $data --journals $Journals --days $Days
    if ($LASTEXITCODE -ne 0) { throw "ingest failed" }
  } else {
    Write-Host "==> Using existing data (pass -Refresh to update)" -ForegroundColor Cyan
  }
} finally { Pop-Location }

$ip = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
  Where-Object { $_.IPAddress -notlike "127.*" -and $_.IPAddress -notlike "169.254.*" -and $_.PrefixOrigin -ne "WellKnown" } |
  Select-Object -First 1).IPAddress
$api = Join-Path $root "api"
$apiProc = $null
if ((Test-Path (Join-Path $api "pyproject.toml")) -and -not $NoApi) {
  Write-Host "==> Starting API on http://127.0.0.1:8000 (proxied by the web app at /api)" -ForegroundColor Cyan
  # Native wheels (pydantic-core, cryptography, psycopg) fail to load from very deep Windows paths
  # (MAX_PATH): keep the API's virtualenv in a short location in that case.
  if (-not $env:UV_PROJECT_ENVIRONMENT -and $api.Length -gt 100) {
    $env:UV_PROJECT_ENVIRONMENT = Join-Path $env:LOCALAPPDATA "PaperReels\api-venv"
    Write-Host "    (deep path: using virtualenv $env:UV_PROJECT_ENVIRONMENT)" -ForegroundColor DarkGray
  }
  Push-Location $api
  try {
    uv sync --quiet
    $apiProc = Start-Process -FilePath "uv" -ArgumentList "run", "uvicorn", "app.main:app", "--port", "8000" `
      -WorkingDirectory $api -NoNewWindow -PassThru
  } finally { Pop-Location }
}

Write-Host "==> Starting web app" -ForegroundColor Cyan
if ($ip) { Write-Host "    On your phone (same Wi-Fi): http://${ip}:5173" -ForegroundColor Green }
Push-Location $web
try { npm run dev }
finally {
  Pop-Location
  if ($apiProc -and -not $apiProc.HasExited) {
    Write-Host "==> Stopping API" -ForegroundColor Cyan
    # uv starts uvicorn as a child process: stop the whole tree.
    taskkill /PID $apiProc.Id /T /F | Out-Null
  }
}
