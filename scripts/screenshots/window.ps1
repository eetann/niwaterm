# スクリーンショット用に、指定したPIDから起動したniwatermのウィンドウをWin32で操作する。
# CLIでは届かない操作（ウィンドウの大きさ・アプリのキー割り当て・マウスのクリック）と撮影を受け持つ。
#
# 座標はすべてウィンドウの見た目の枠（DWMの枠）の左上からの物理ピクセル。GetWindowRectは
# 見えない枠のぶん外側へ広く、そのまま撮ると後ろのウィンドウが写り込むため使わない。
#
# 使い方:
#   window.ps1 -ProcessId <pid> -Action prepare -Width 1480 -Height 900
#   window.ps1 -ProcessId <pid> -Action click -X 400 -Y 300
#   window.ps1 -ProcessId <pid> -Action keys -Keys "ctrl+b f"
#   window.ps1 -ProcessId <pid> -Action capture -Out shot.png [-Crop "x,y,w,h"]
#   window.ps1 -ProcessId <pid> -Action capture -Out hero.png -Background photo.jpg -Margin 64
param(
  [Parameter(Mandatory = $true)][int]$ProcessId,
  [Parameter(Mandatory = $true)][ValidateSet("prepare", "click", "keys", "capture")][string]$Action,
  [int]$Width,
  [int]$Height,
  [int]$X,
  [int]$Y,
  [string]$Keys,
  [string]$Out,
  [string]$Crop,
  # 指定すると、この画像を画面上でウィンドウの後ろに敷き、周りのMarginの余白ごと撮る
  [string]$Background,
  [int]$Margin = 64
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class NiwaShot {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  public delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hwnd, uint cmd);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hwnd, int x, int y, int w, int h, bool repaint);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int cmd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out RECT rect, int size);

  public static List<IntPtr> TopLevelWindows(HashSet<uint> pids) {
    var found = new List<IntPtr>();
    EnumWindows((hwnd, _) => {
      uint pid;
      GetWindowThreadProcessId(hwnd, out pid);
      // GW_OWNER: 所有者のいるウィンドウ（ポップアップ・ツールチップ）は本体ではない
      if (pids.Contains(pid) && IsWindowVisible(hwnd) && GetWindow(hwnd, 4) == IntPtr.Zero) found.Add(hwnd);
      return true;
    }, IntPtr.Zero);
    return found;
  }

  public static RECT Frame(IntPtr hwnd) {
    RECT rect;
    // DWMWA_EXTENDED_FRAME_BOUNDS
    DwmGetWindowAttribute(hwnd, 9, out rect, Marshal.SizeOf(typeof(RECT)));
    return rect;
  }
}
"@

# 座標を物理ピクセルで揃える。DPIを意識しないプロセスのままだと、拡大率のぶん縮めた座標が返る
[NiwaShot]::SetProcessDPIAware() | Out-Null

function Get-ProcessTree([int]$Root) {
  $all = Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId
  $pids = [System.Collections.Generic.HashSet[uint32]]::new()
  [void]$pids.Add([uint32]$Root)
  $added = $true
  while ($added) {
    $added = $false
    foreach ($p in $all) {
      if ($pids.Contains([uint32]$p.ParentProcessId) -and $pids.Add([uint32]$p.ProcessId)) { $added = $true }
    }
  }
  return , $pids
}

# 起動したプロセスの子孫も含めて探す。実行ファイルが本体を子プロセスとして起こす構成でも拾えるように
function Get-MainWindow {
  $windows = [NiwaShot]::TopLevelWindows((Get-ProcessTree $ProcessId))
  if ($windows.Count -eq 0) { throw "PID $ProcessId のウィンドウが見つかりません" }
  # 一番大きいものを本体とみなす（起動直後の小さな補助ウィンドウを避ける）
  return $windows | Sort-Object { $r = [NiwaShot]::Frame($_); - ($r.Right - $r.Left) * ($r.Bottom - $r.Top) } | Select-Object -First 1
}

function Focus-Window($hwnd) {
  # SW_RESTORE。最小化・最大化されていると大きさを指定できない
  [NiwaShot]::ShowWindow($hwnd, 9) | Out-Null
  [NiwaShot]::SetForegroundWindow($hwnd) | Out-Null
  Start-Sleep -Milliseconds 200
}

# 仮想キーコード。英数字はそのままASCIIの大文字
$vkNames = @{
  ctrl = 0x11; shift = 0x10; alt = 0x12; enter = 0x0D; esc = 0x1B; escape = 0x1B; tab = 0x09
  space = 0x20; backspace = 0x08; up = 0x26; down = 0x28; left = 0x25; right = 0x27
  f1 = 0x70; f2 = 0x71; f3 = 0x72; f4 = 0x73; f5 = 0x74; f6 = 0x75; f7 = 0x76; f8 = 0x77
  f9 = 0x78; f10 = 0x79; f11 = 0x7A; f12 = 0x7B
}
function Get-Vk([string]$name) {
  $key = $name.ToLowerInvariant()
  if ($vkNames.ContainsKey($key)) { return [byte]$vkNames[$key] }
  if ($key.Length -eq 1 -and $key -match "[a-z0-9]") { return [byte][char]$key.ToUpperInvariant() }
  throw "知らないキー名です: $name"
}

$hwnd = Get-MainWindow
$frame = [NiwaShot]::Frame($hwnd)

switch ($Action) {
  "prepare" {
    Focus-Window $hwnd
    # MoveWindowは見えない枠を含む大きさで指定するので、その差を足して見た目の枠をWidth×Heightにする
    $outer = New-Object NiwaShot+RECT
    [NiwaShot]::GetWindowRect($hwnd, [ref]$outer) | Out-Null
    $extraW = ($outer.Right - $outer.Left) - ($frame.Right - $frame.Left)
    $extraH = ($outer.Bottom - $outer.Top) - ($frame.Bottom - $frame.Top)
    # heroで周りに写真の余白を取れるよう、画面の端から離して置く
    [NiwaShot]::MoveWindow($hwnd, 120, 120, $Width + $extraW, $Height + $extraH, $true) | Out-Null
    Start-Sleep -Milliseconds 300
    $frame = [NiwaShot]::Frame($hwnd)
    Write-Output ("{0}x{1}" -f ($frame.Right - $frame.Left), ($frame.Bottom - $frame.Top))
  }
  "click" {
    Focus-Window $hwnd
    [NiwaShot]::SetCursorPos($frame.Left + $X, $frame.Top + $Y) | Out-Null
    Start-Sleep -Milliseconds 150
    [NiwaShot]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero) # LEFTDOWN
    Start-Sleep -Milliseconds 80
    [NiwaShot]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero) # LEFTUP
    Start-Sleep -Milliseconds 300
  }
  "keys" {
    Focus-Window $hwnd
    # 空白区切りで順に押す。`ctrl+b`のような組み合わせは修飾キーを押したまま最後のキーを押す。
    # SendKeysはアプリのキー割り当てまで届かないことがあるため、keybd_eventで送る
    foreach ($chord in $Keys -split "\s+" | Where-Object { $_ }) {
      $vks = @($chord -split "\+" | ForEach-Object { Get-Vk $_ })
      foreach ($vk in $vks) { [NiwaShot]::keybd_event($vk, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 30 }
      [array]::Reverse($vks)
      foreach ($vk in $vks) { [NiwaShot]::keybd_event($vk, 0, 2, [UIntPtr]::Zero); Start-Sleep -Milliseconds 30 }
      Start-Sleep -Milliseconds 150
    }
  }
  "capture" {
    # 撮る範囲。Backgroundがあれば周りにMarginの余白を足す
    $left = $frame.Left
    $top = $frame.Top
    $w = $frame.Right - $frame.Left
    $h = $frame.Bottom - $frame.Top
    $backdrop = $null
    if ($Background) {
      $left -= $Margin
      $top -= $Margin
      $w += $Margin * 2
      $h += $Margin * 2
      # 写真を表示するだけのウィンドウを撮る範囲いっぱいに開き、niwatermをその上へ戻す。
      # 画面上で重ねて撮るので、ウィンドウの背景を透かすと写真が透けて写る
      Add-Type -AssemblyName System.Windows.Forms
      $photo = [System.Drawing.Image]::FromFile($Background)
      $fill = New-Object System.Drawing.Bitmap $w, $h
      $g = [System.Drawing.Graphics]::FromImage($fill)
      $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      # 縦横比を保ったまま敷き詰め、はみ出したぶんは中央で切る
      $scale = [Math]::Max($w / $photo.Width, $h / $photo.Height)
      $pw = [int]($photo.Width * $scale)
      $ph = [int]($photo.Height * $scale)
      $g.DrawImage($photo, [int](($w - $pw) / 2), [int](($h - $ph) / 2), $pw, $ph)
      $g.Dispose()
      $photo.Dispose()
      $backdrop = New-Object System.Windows.Forms.Form
      $backdrop.FormBorderStyle = "None"
      $backdrop.StartPosition = "Manual"
      $backdrop.ShowInTaskbar = $false
      $backdrop.Bounds = New-Object System.Drawing.Rectangle $left, $top, $w, $h
      $backdrop.BackgroundImage = $fill
      $backdrop.BackgroundImageLayout = "None"
      $backdrop.Show()
      [System.Windows.Forms.Application]::DoEvents()
    }
    Focus-Window $hwnd
    # カーソルの位置でホバーの表示が変わらないよう、撮る範囲の外へ逃がす
    [NiwaShot]::SetCursorPos($left + $w + 50, $top + $h + 50) | Out-Null
    Start-Sleep -Milliseconds 500
    $bmp = New-Object System.Drawing.Bitmap $w, $h
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($left, $top, 0, 0, $bmp.Size)
    $g.Dispose()
    if ($backdrop) {
      $backdrop.Close()
      $fill.Dispose()
    }
    if ($Crop) {
      $c = $Crop -split "," | ForEach-Object { [int]$_ }
      $rect = New-Object System.Drawing.Rectangle $c[0], $c[1], $c[2], $c[3]
      $cropped = $bmp.Clone($rect, $bmp.PixelFormat)
      $bmp.Dispose()
      $bmp = $cropped
    }
    $bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    Write-Output $Out
  }
}
