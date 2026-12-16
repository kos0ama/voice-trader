# スマホから使うときだけ Cloudflare クイックトンネルを起動/停止する。
#   .\scripts\share.ps1        トンネルを起動してスマホ用 URL を表示（URL はクリップボードへコピー）
#   .\scripts\share.ps1 -Stop  トンネルを停止
#
# 前提: ローカルの分離サーバー（npm start）が動いていること。
param([switch]$Stop)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$tmp = Join-Path $root 'tmp'
$stateFile = Join-Path $tmp 'share-tunnel.json'
$logFile = Join-Path $tmp 'cloudflared.log'

$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')

if ($Stop) {
  if (-not (Test-Path $stateFile)) { Write-Host 'トンネルは起動していません。'; exit }
  $state = Get-Content $stateFile -Raw | ConvertFrom-Json
  $proc = Get-Process -Id $state.pid -ErrorAction SilentlyContinue
  if ($proc -and $proc.ProcessName -eq 'cloudflared') { Stop-Process -Id $state.pid -Force }
  Remove-Item $stateFile -Force
  Write-Host 'トンネルを停止しました。'
  exit
}

# すでに起動済みなら再利用する
if (Test-Path $stateFile) {
  $state = Get-Content $stateFile -Raw | ConvertFrom-Json
  if (Get-Process -Id $state.pid -ErrorAction SilentlyContinue) {
    Write-Host "トンネルは起動済みです: $($state.url)"
    Write-Host "スマホ用: https://kos0ama.github.io/voice-trader/?api=$($state.url)"
    exit
  }
}

# ローカルサーバーが動いているか確認
try {
  Invoke-WebRequest -UseBasicParsing 'http://localhost:5173/' -TimeoutSec 3 | Out-Null
} catch {
  Write-Host 'ローカルサーバーが起動していません。先に npm start を実行してください。'
  exit 1
}

New-Item -ItemType Directory -Force $tmp | Out-Null
Remove-Item $logFile, "$logFile.err" -ErrorAction SilentlyContinue
$proc = Start-Process -FilePath 'cloudflared' `
  -ArgumentList @('tunnel', '--url', 'http://localhost:5173', '--no-autoupdate', '--metrics', '127.0.0.1:20242') `
  -RedirectStandardOutput $logFile -RedirectStandardError "$logFile.err" `
  -WindowStyle Hidden -PassThru

# ログからトンネルの URL を取り出す
$url = $null
for ($i = 0; $i -lt 40 -and -not $url; $i++) {
  Start-Sleep -Milliseconds 500
  foreach ($file in @($logFile, "$logFile.err")) {
    if (-not (Test-Path $file)) { continue }
    $text = [string](Get-Content $file -Raw)
    $match = [regex]::Match($text, 'https://[a-z0-9-]+\.trycloudflare\.com')
    if ($match.Success) { $url = $match.Value; break }
  }
}
if (-not $url) {
  Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
  Write-Host 'トンネルの URL を取得できませんでした。tmp\cloudflared.log を確認してください。'
  exit 1
}

@{ pid = $proc.Id; url = $url } | ConvertTo-Json | Set-Content $stateFile
$phone = "https://kos0ama.github.io/voice-trader/?api=$url"
Write-Host ''
Write-Host "トンネル: $url"
Write-Host "スマホ用 : $phone"
Set-Clipboard $phone
Write-Host '（スマホ用 URL をクリップボードにコピーしました）'
Write-Host 'URL は起動のたびに変わります。DNS の反映に少し時間がかかることがあります。'
