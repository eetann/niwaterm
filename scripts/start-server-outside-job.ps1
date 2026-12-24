# 開発中のサーバー（apps/server/target/debug/）を、呼び出し元のジョブオブジェクトの外で起動する。
# WSLから起動したプロセスは抜けるのを許さないジョブの中にいて、そこでGUIが起動したサーバーはGUIを閉じると
# 道連れになる。WMIのWin32_Process.Createで作らせたプロセスはジョブの外に出るので、先にこれでサーバーを
# 立てておき、GUIにはそれへ繋がせる。
# 引数・環境はGUIが起動するとき（apps/desktop/ext/niwaterm-native/src/server_launch.rs）と揃える
param(
  [Parameter(Mandatory)][string]$AppVariant
)
$ErrorActionPreference = 'Stop'

if ($env:NIWATERM_SERVER_SOCKET) {
  Write-Output "NIWATERM_SERVER_SOCKETが指定されているので、サーバーは起動しません"
  exit 0
}

$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$exe = if ($env:NIWATERM_SERVER_EXE) { $env:NIWATERM_SERVER_EXE } else {
  Join-Path $repo 'apps\server\target\debug\niwaterm-server.exe'
}
if (-not (Test-Path $exe)) {
  Write-Error "$exe が見つかりません（apps/serverでcargo buildする）"
}
# 置き場所の規則はpackages/protocol/rust/src/paths.rsと同じ
$stateDir = if ($env:NIWATERM_STATE_DIR) { [IO.Path]::GetFullPath($env:NIWATERM_STATE_DIR) } else {
  Join-Path $env:APPDATA $AppVariant
}
$configDir = if ($env:NIWATERM_CONFIG_DIR) { [IO.Path]::GetFullPath($env:NIWATERM_CONFIG_DIR) } else {
  Join-Path $env:USERPROFILE '.config\niwaterm'
}
$socket = Join-Path $stateDir 'server.sock'
$log = Join-Path $stateDir 'server.log'

# 同じソケットのサーバーが動いていれば（GUIを閉じても残したものなど）それに繋がせる。起動し直すと、
# 待ち受けを奪えずに終わるだけでなく、--logの作り直しで動いている方のログを消してしまう
$running = @(Get-CimInstance Win32_Process -Filter "Name = 'niwaterm-server.exe'" |
  Where-Object { $_.CommandLine -and $_.CommandLine.Contains($socket) })
if ($running.Count -gt 0) {
  Write-Output "サーバーは起動済みです（pid $($running[0].ProcessId)）"
  exit 0
}

function Format-Arg([string]$arg) {
  if ($arg -notmatch '[\s"]') { return $arg }
  '"' + ($arg -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1') + '"'
}
$commandLine = (@($exe, '--socket', $socket, '--state-dir', $stateDir,
    '--config', (Join-Path $configDir 'niwaterm.config.ts'), '--app-variant', $AppVariant,
    '--bridge', '--log', $log) | ForEach-Object { Format-Arg $_ }) -join ' '

# EnvironmentVariablesは環境を丸ごと置き換えるので、今の環境をすべて渡す（GUIが起動したサーバーも
# GUIの環境を引き継ぐ）。渡さないと、レジストリから作り直したまっさらな環境になる
$environment = [string[]]@(Get-ChildItem env: |
  Where-Object { $_.Name -ne 'NIWATERM_SERVER_SOCKET' } |
  ForEach-Object { "$($_.Name)=$($_.Value)" })
# GUIと同じくDETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP。コンソールを持たせないので、ウィンドウも開かない
$startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{
  CreateFlags          = [uint32](0x8 -bor 0x200)
  EnvironmentVariables = $environment
}
$startedAt = Get-Date
$result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
  CommandLine               = $commandLine
  CurrentDirectory          = (Join-Path $repo 'apps\desktop')
  ProcessStartupInformation = $startup
}
if ($result.ReturnValue -ne 0) {
  Write-Error "Win32_Process.Createに失敗しました（ReturnValue $($result.ReturnValue)）: $commandLine"
}
$serverPid = [int]$result.ProcessId

# 待ち受けを始める前にGUIが起動すると、GUIは自分でサーバーをジョブの中に起動してしまう
$deadline = $startedAt.AddSeconds(30)
while ((Get-Date) -lt $deadline) {
  if (-not (Get-Process -Id $serverPid -ErrorAction SilentlyContinue)) {
    Write-Output "サーバーが起動直後に終わりました。$log :"
    if (Test-Path $log) { Get-Content $log -Tail 20 }
    exit 1
  }
  $file = Get-Item $socket -ErrorAction SilentlyContinue
  if ($file -and $file.LastWriteTime -ge $startedAt.AddSeconds(-1)) {
    Write-Output "サーバーをジョブの外で起動しました（pid $serverPid）"
    exit 0
  }
  Start-Sleep -Milliseconds 200
}
Write-Output "サーバーが30秒以内に待ち受けを始めませんでした（pid $serverPid）。$log を見てください"
exit 1
