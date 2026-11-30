# Полный тест лаунчера на своём компьютере, не трогая боевой сайт и твои настоящие данные:
#   1) поднимает копию сервера сайта (с новым кодом) на 127.0.0.1:3990, с тестовым аккаунтом сайта (Премиум),
#   2) открывает лаунчер с отдельной папкой данных (твои настоящие сборки/аккаунты не затрагиваются; игры и библиотеки берутся из общего кэша),
#   3) когда закроешь окно лаунчера, останавливает тестовый сервер.
# Запуск:  powershell -ExecutionPolicy Bypass -File scripts\local-test.ps1      (-Fresh — начать с чистого листа)
param([switch]$Fresh, [switch]$Hidden, [switch]$NoLogin)  # -NoLogin: лаунчер открывается с окном входа (никто не вошёл)
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$desktop = Split-Path -Parent (Split-Path -Parent $project)
$serverSrc = Join-Path $desktop 'packer 06.10.26\server'
if (-not (Test-Path (Join-Path $serverSrc 'server.js'))) { throw "Не найден сервер сайта: $serverSrc" }
$electron = Join-Path $project 'node_modules\electron\dist\electron.exe'
if (-not (Test-Path $electron)) { throw 'Нет node_modules: запусти npm install' }
$work = Join-Path $env:TEMP 'eternal-localtest'
$port = 3990
if ($Fresh -and (Test-Path $work)) { Get-ChildItem $work -Force | Where-Object { $_.Name -ne 'server' } | Remove-Item -Recurse -Force }
New-Item -ItemType Directory -Force (Join-Path $work 'server'), (Join-Path $work 'userdata') | Out-Null

# 1) сервер
$serverDir = Join-Path $work 'server'
Get-ChildItem $serverSrc -Force | Where-Object { $_.Name -notin @('node_modules', 'data', '.env') } | ForEach-Object { Copy-Item $_.FullName $serverDir -Recurse -Force }
if (-not (Test-Path (Join-Path $serverDir 'node_modules'))) { Push-Location $serverDir; npm ci --omit=dev --no-audit --no-fund | Out-Null; Pop-Location }
$env:PORT = "$port"; $env:HOST = '127.0.0.1'; $env:DB_PATH = Join-Path $work 'data.db'
$env:JWT_SECRET = 'local-test-secret-local-test-secret-12345'; $env:ADMIN_USER = 'localadmin'; $env:ADMIN_PASS = 'Local-admin-pass-12345-very-long-xx'; $env:ADMIN_PATH = '/local-admin-path'
$env:SKINS_PUBLIC_URL = "http://127.0.0.1:$port"
# сам сайт (страницы регистрации, кабинета) тоже отдаём с этого сервера — можно зарегистрироваться и проверить ники как на настоящем сайте
# ключ подписи лицензий для тестового сервера (свой, не боевой): сервер выдаёт им лицензии, лаунчер (только в npm start) проверяет ими
$keyFile = Join-Path $work 'license-key.json'
if (-not (Test-Path $keyFile)) { node -e "const c=require('crypto');const k=c.generateKeyPairSync('ed25519');require('fs').writeFileSync(process.argv[1],JSON.stringify({priv:k.privateKey.export({type:'pkcs8',format:'der'}).toString('base64'),pub:k.publicKey.export({type:'spki',format:'pem'})}))" $keyFile }
$licKey = Get-Content $keyFile -Raw | ConvertFrom-Json
$env:LAUNCHER_SIGN_KEY = $licKey.priv; $env:ETERNAL_LICENSE_PUBLIC_KEY = $licKey.pub
$siteDir = Join-Path $work 'site'
if (Test-Path $siteDir) { Remove-Item $siteDir -Recurse -Force }
New-Item -ItemType Directory -Force $siteDir | Out-Null
Get-ChildItem (Split-Path -Parent $serverSrc) -Force | Where-Object { $_.Name -ne 'server' } | ForEach-Object { Copy-Item $_.FullName $siteDir -Recurse -Force }
$env:STATIC_DIR = '../site'
$server = Start-Process node -ArgumentList "`"$(Join-Path $serverDir 'server.js')`"" -WorkingDirectory $serverDir -PassThru -WindowStyle Hidden -RedirectStandardOutput (Join-Path $work 'server.out') -RedirectStandardError (Join-Path $work 'server.err')
try {
  $up = $false
  for ($i = 0; $i -lt 40 -and -not $up; $i++) { Start-Sleep -Milliseconds 500; try { $up = (Invoke-WebRequest "http://127.0.0.1:$port/api/skins" -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200 } catch { } }
  if (-not $up) { throw "Тестовый сервер не запустился, смотри $work\server.err" }
  $tokenFile = Join-Path $work 'site-token.txt'
  $env:TOKEN_FILE = $tokenFile
  node (Join-Path $PSScriptRoot 'local-test-seed.js')
  if ($LASTEXITCODE -ne 0) { throw 'Не удалось создать тестовый аккаунт сайта' }
  # запасной ключ Премиума: им можно активировать подписку у нового аккаунта, чтобы войти им в лаунчер
  Push-Location $serverDir
  $spare = node -e "const db=require('./db');const {generateKey}=require('./keys');const k=generateKey();db.insertKey({key:k,plan:'premium',note:'local test spare',durationDays:30});console.log(k)"
  Pop-Location
  Write-Host "Запасной ключ Премиума: $spare" -ForegroundColor Cyan

  # 2) лаунчер: общий кэш игр (junction) в отдельной папке данных
  $ud = Join-Path $work 'userdata'
  $realMeta = Join-Path $env:APPDATA 'EternalLauncher\meta'
  $metaLink = Join-Path $ud 'meta'
  if ((Test-Path $realMeta) -and -not (Test-Path $metaLink)) { New-Item -ItemType Junction -Path $metaLink -Target $realMeta | Out-Null }
  $env:LOCALTEST_USERDATA = $ud; $env:LOCALTEST_PORT = "$port"; $env:LOCALTEST_TOKEN_FILE = $tokenFile
  $env:LOCALTEST_DEBUG = 'C:\ProgramData\EternalLauncher-localtest.log'
  if ($Hidden) { $env:LOCALTEST_HIDDEN = '1' }
  if ($NoLogin) { $env:LOCALTEST_NOLOGIN = '1' } else { $env:LOCALTEST_NOLOGIN = $null }
  Write-Host ''
  Write-Host 'Тестовый сайт:   http://127.0.0.1:3990  (аккаунт testplayer, Премиум активен; можно зарегистрировать новый)' -ForegroundColor Cyan
  Write-Host 'Лог агента игры: C:\ProgramData\EternalLauncher-localtest.log' -ForegroundColor Cyan
  Write-Host 'Открываю лаунчер. Закрой его окно, чтобы остановить тестовый сервер.' -ForegroundColor Cyan
  Start-Process 'http://127.0.0.1:3990/' | Out-Null
  $app = Start-Process $electron -ArgumentList "`"$(Join-Path $PSScriptRoot 'local-test-main.js')`"" -WorkingDirectory $project -PassThru
  $app.WaitForExit()
} finally {
  if ($server -and -not $server.HasExited) { Stop-Process -Id $server.Id -Force }
  Write-Host 'Тестовый сервер остановлен.' -ForegroundColor Cyan
}