# Agent Toban を Windows に入れる（管理者権限は不要。もう一度実行すると上書き更新）
param([string]$SshHost = '', [string]$SshName = '', [switch]$NoLaunch)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.IO.Compression.FileSystem

$src  = $PSScriptRoot
$dest = Join-Path $env:LOCALAPPDATA 'Programs\AgentToban'
$new  = "$dest.new"
if (Get-Process -Name AgentToban, AgentDeck -ErrorAction SilentlyContinue) { throw 'Agent Toban（旧名 Agent Deck）が起動中です。閉じてから、もう一度実行してください。' }

$meta = Get-Content -Raw -Encoding UTF8 (Join-Path $src 'electron.json') | ConvertFrom-Json
$arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
$file = "electron-v$($meta.version)-win32-$arch.zip"
$zip  = Join-Path $env:TEMP $file

$want = $meta.sha256.$arch
if (-not ((Test-Path $zip) -and (Get-FileHash $zip -Algorithm SHA256).Hash -eq $want)) {
  Write-Host '実行環境 (Electron) をダウンロードしています。約150MBあります...'
  Invoke-WebRequest -UseBasicParsing -Uri "https://github.com/electron/electron/releases/download/v$($meta.version)/$file" -OutFile $zip
  if ((Get-FileHash $zip -Algorithm SHA256).Hash -ne $want) { Remove-Item $zip; throw 'ダウンロードしたファイルが壊れています。もう一度実行してください。' }
}

Write-Host '展開しています...'
if (Test-Path $new) { Remove-Item -Recurse -Force $new }
[IO.Compression.ZipFile]::ExtractToDirectory($zip, $new)
Copy-Item -Recurse (Join-Path $src 'app') (Join-Path $new 'resources\app')
Get-ChildItem -Recurse -File (Join-Path $new 'resources\app') | Unblock-File
Remove-Item (Join-Path $new 'resources\default_app.asar') -ErrorAction SilentlyContinue
Rename-Item (Join-Path $new 'electron.exe') 'AgentToban.exe'
if (Test-Path $dest) { Remove-Item -Recurse -Force $dest }
Move-Item $new $dest
Remove-Item $zip

# 初回だけ SSH 接続先を登録する（既にある設定は変更しない）
$conf = Join-Path $env:APPDATA 'Agent Toban\settings.json'
$oldConf = Join-Path $env:APPDATA 'Agent Deck\deck.json' # 旧名の設定はアプリが初回起動時に引き継ぐ
if ($SshHost -and -not (Test-Path $conf) -and -not (Test-Path $oldConf)) {
  New-Item -ItemType Directory -Force (Split-Path $conf) | Out-Null
  $name = if ($SshName) { $SshName } else { $SshHost }
  [IO.File]::WriteAllText($conf, (@{ hosts = @(@{ name = $name; target = $SshHost }) } | ConvertTo-Json -Depth 5))
}

$exe = Join-Path $dest 'AgentToban.exe'
$ws = New-Object -ComObject WScript.Shell
foreach ($dir in [Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs')) {
  $l = $ws.CreateShortcut((Join-Path $dir 'Agent Toban.lnk'))
  $l.TargetPath = $exe; $l.WorkingDirectory = $dest
  $l.IconLocation = Join-Path $dest 'resources\app\assets\icon.ico'
  $l.Save()
}

# 旧名 (Agent Deck) の本体とショートカットを片付ける。設定は残す
$old = Join-Path $env:LOCALAPPDATA 'Programs\AgentDeck'
if (Test-Path (Join-Path $old 'AgentDeck.exe')) { Remove-Item -Recurse -Force $old }
foreach ($dir in [Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs')) {
  Remove-Item (Join-Path $dir 'Agent Deck.lnk') -ErrorAction SilentlyContinue
}
Write-Host "完了しました: $exe"
if (-not $NoLaunch) { Start-Process $exe }
