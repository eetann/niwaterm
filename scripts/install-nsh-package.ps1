# nsh版のWindowsパッケージ（作業用フォルダで作ったもの）を、起動中でも出力先へ入れ替える。
# 起動中のexe・DLLは上書きも削除もできないが名前は変えられるので、消せないファイルは<名前>.oldへどかしてから
# 新しいものを置く。動いている版はそのまま動き続け、次に起動したときに新しい版になる。
# どかした.oldは、次に入れ替えるときに消す（古い版がまだ動いていれば消せないので残す）
param(
  [Parameter(Mandatory)][string]$From,
  [Parameter(Mandatory)][string]$To
)
$ErrorActionPreference = 'Stop'

$From = (Resolve-Path $From).Path.TrimEnd('\')
New-Item -ItemType Directory -Force $To | Out-Null
$To = (Resolve-Path $To).Path.TrimEnd('\')

function Get-Relative([string]$root, [string]$path) {
  $path.Substring($root.Length).TrimStart('\')
}

Get-ChildItem $To -Recurse -File -Filter '*.old' | ForEach-Object {
  Remove-Item $_.FullName -Force -ErrorAction SilentlyContinue
}

$inUse = @()
Get-ChildItem $From -Recurse -File | ForEach-Object {
  $rel = Get-Relative $From $_.FullName
  $dest = Join-Path $To $rel
  New-Item -ItemType Directory -Force (Split-Path $dest) | Out-Null
  if (Test-Path $dest) {
    try {
      Remove-Item $dest -Force
    } catch {
      # 前回どかした.oldがまだ動いている版のもので消せないと、同じ名前が使えないので番号を付ける
      $old = "$dest.old"
      $n = 1
      while (Test-Path $old) {
        $old = "$dest.$n.old"
        $n++
      }
      Rename-Item $dest (Split-Path $old -Leaf)
      $inUse += $rel
    }
  }
  Copy-Item $_.FullName $dest
}

# 新しい版に無いファイルは消す。起動中で消せないものは残す（次に入れ替えるときに消える）
Get-ChildItem $To -Recurse -File | Where-Object { $_.Name -notlike '*.old' } | ForEach-Object {
  $rel = Get-Relative $To $_.FullName
  if (-not (Test-Path (Join-Path $From $rel))) {
    Remove-Item $_.FullName -Force -ErrorAction SilentlyContinue
  }
}

if ($inUse.Count -gt 0) {
  Write-Output "起動中だったファイルを.oldへどかして入れ替えました（次に起動したときに新しい版になります）: $($inUse -join ', ')"
} else {
  Write-Output "入れ替えました: $To"
}
