# IMEの候補の位置を確かめるために、指定したPIDから起動したniwatermのウィンドウをWin32で操作する。
# クリック・IMEのオン・キー入力を合成し、その前後で新しく見えたトップレベルのウィンドウ（IMEの候補）を探す。
#
# 入力を送る直前には毎回、niwatermのウィンドウが前面にあるかを確かめ、無ければ何も送らずに止める。
# 前面に出せないまま座標をクリックすると、後ろにある別のアプリへクリックとキーが届いてしまうため。
#
# 座標はすべてウィンドウの見た目の枠（DWMの枠）の左上からの物理ピクセル。
#
# 使い方:
#   ime.ps1 -ProcessId <pid> -Action prepare -Width 1400 -Height 900
#   ime.ps1 -ProcessId <pid> -Action round -From "x,y" -Browser "x,y" -To "x,y"
# roundは結果をJSONで出す: { frame, predictions: [rect], candidates: [rect] }（rectは枠の左上からの相対）
param(
  [Parameter(Mandatory = $true)][int]$ProcessId,
  [Parameter(Mandatory = $true)][ValidateSet("prepare", "round")][string]$Action,
  [int]$Width,
  [int]$Height,
  [string]$From,
  [string]$Browser,
  [string]$To,
  # IMEで打つローマ字（仮想キーで送るので英小文字だけ）
  [string]$Romaji = "kanji"
)

$ErrorActionPreference = "Stop"
Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class NiwaIme {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct GUITHREADINFO {
    public int cbSize; public int flags; public IntPtr active, focus, capture, menuOwner, moveSize, caret; public RECT caretRect;
  }
  public delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hwnd, uint cmd);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hwnd, int x, int y, int w, int h, bool repaint);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int cmd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetGUIThreadInfo(uint thread, ref GUITHREADINFO info);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr hwnd, uint msg, IntPtr w, IntPtr l);
  [DllImport("imm32.dll")] public static extern IntPtr ImmGetDefaultIMEWnd(IntPtr hwnd);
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

  /// 見えているトップレベルのウィンドウすべて。IMEの候補は別のプロセスが出すことがあるので、プロセスで絞らない
  public static List<IntPtr> VisibleWindows() {
    var found = new List<IntPtr>();
    EnumWindows((hwnd, _) => { if (IsWindowVisible(hwnd)) found.Add(hwnd); return true; }, IntPtr.Zero);
    return found;
  }

  public static RECT Frame(IntPtr hwnd) {
    RECT rect;
    // DWMWA_EXTENDED_FRAME_BOUNDS
    DwmGetWindowAttribute(hwnd, 9, out rect, Marshal.SizeOf(typeof(RECT)));
    return rect;
  }

  public static IntPtr FocusOf(IntPtr top) {
    uint pid;
    var info = new GUITHREADINFO();
    info.cbSize = Marshal.SizeOf(info);
    GetGUIThreadInfo(GetWindowThreadProcessId(top, out pid), ref info);
    return info.focus;
  }
}
"@

# 座標を物理ピクセルで揃える
[NiwaIme]::SetProcessDPIAware() | Out-Null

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

function Get-MainWindow {
  $windows = [NiwaIme]::TopLevelWindows((Get-ProcessTree $ProcessId))
  if ($windows.Count -eq 0) { throw "PID $ProcessId のウィンドウが見つかりません" }
  return $windows | Sort-Object { $r = [NiwaIme]::Frame($_); - ($r.Right - $r.Left) * ($r.Bottom - $r.Top) } | Select-Object -First 1
}

# niwatermのウィンドウを前面に出し、出たことを確かめる。出なければ入力を送らずに止める
function Assert-Foreground($hwnd) {
  if ([NiwaIme]::GetForegroundWindow() -eq $hwnd) { return }
  [NiwaIme]::ShowWindow($hwnd, 9) | Out-Null
  [NiwaIme]::SetForegroundWindow($hwnd) | Out-Null
  Start-Sleep -Milliseconds 300
  if ([NiwaIme]::GetForegroundWindow() -ne $hwnd) {
    throw "niwatermのウィンドウを前面に出せませんでした。別のアプリへ入力が届かないよう、ここで止めます"
  }
}

function Click($hwnd, [string]$at) {
  $x, $y = $at -split "," | ForEach-Object { [int]$_ }
  Assert-Foreground $hwnd
  $frame = [NiwaIme]::Frame($hwnd)
  [NiwaIme]::SetCursorPos($frame.Left + $x, $frame.Top + $y) | Out-Null
  Start-Sleep -Milliseconds 150
  Assert-Foreground $hwnd
  [NiwaIme]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero) # LEFTDOWN
  Start-Sleep -Milliseconds 80
  [NiwaIme]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero) # LEFTUP
  Start-Sleep -Milliseconds 1500
}

function Press($hwnd, [byte]$vk) {
  Assert-Foreground $hwnd
  [NiwaIme]::keybd_event($vk, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 40
  [NiwaIme]::keybd_event($vk, 0, 2, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 80
}

# 前回から新しく見えたウィンドウの位置（枠の左上からの相対）
function New-Windows($before, $hwnd) {
  $frame = [NiwaIme]::Frame($hwnd)
  $known = [System.Collections.Generic.HashSet[IntPtr]]::new()
  foreach ($w in $before) { [void]$known.Add($w) }
  $found = @()
  foreach ($w in [NiwaIme]::VisibleWindows()) {
    if ($known.Contains($w)) { continue }
    $r = New-Object NiwaIme+RECT
    [NiwaIme]::GetWindowRect($w, [ref]$r) | Out-Null
    if ($r.Right -le $r.Left -or $r.Bottom -le $r.Top) { continue }
    $found += [ordered]@{
      left = $r.Left - $frame.Left; top = $r.Top - $frame.Top
      right = $r.Right - $frame.Left; bottom = $r.Bottom - $frame.Top
    }
  }
  return , $found
}

$hwnd = Get-MainWindow

switch ($Action) {
  "prepare" {
    Assert-Foreground $hwnd
    # MoveWindowは見えない枠を含む大きさで指定するので、その差を足して見た目の枠をWidth×Heightにする
    $frame = [NiwaIme]::Frame($hwnd)
    $outer = New-Object NiwaIme+RECT
    [NiwaIme]::GetWindowRect($hwnd, [ref]$outer) | Out-Null
    $extraW = ($outer.Right - $outer.Left) - ($frame.Right - $frame.Left)
    $extraH = ($outer.Bottom - $outer.Top) - ($frame.Bottom - $frame.Top)
    [NiwaIme]::MoveWindow($hwnd, 120, 120, $Width + $extraW, $Height + $extraH, $true) | Out-Null
    Start-Sleep -Milliseconds 300
    $frame = [NiwaIme]::Frame($hwnd)
    Write-Output ("{0}x{1}" -f ($frame.Right - $frame.Left), ($frame.Bottom - $frame.Top))
  }
  "round" {
    Click $hwnd $From
    Click $hwnd $Browser
    Click $hwnd $To
    $before = [NiwaIme]::VisibleWindows()
    # IMEをオンにする。合成したキーでの切り替えはずれやすいので、IMEの既定ウィンドウへ直接伝える
    $ime = [NiwaIme]::ImmGetDefaultIMEWnd([NiwaIme]::FocusOf($hwnd))
    [NiwaIme]::SendMessage($ime, 0x0283, [IntPtr]6, [IntPtr]1) | Out-Null # WM_IME_CONTROL, IMC_SETOPENSTATUS
    Start-Sleep -Milliseconds 300
    if ([NiwaIme]::SendMessage($ime, 0x0283, [IntPtr]5, [IntPtr]0) -eq [IntPtr]::Zero) { # IMC_GETOPENSTATUS
      throw "IMEをオンにできませんでした。日本語のIMEを入力方式にしてから流してください"
    }
    foreach ($c in $Romaji.ToCharArray()) { Press $hwnd ([byte][char]([string]$c).ToUpperInvariant()) }
    Start-Sleep -Milliseconds 800
    $predictions = New-Windows $before $hwnd
    Press $hwnd 0x20 # space
    Start-Sleep -Milliseconds 300
    Press $hwnd 0x20
    Start-Sleep -Milliseconds 800
    $candidates = New-Windows $before $hwnd
    # 変換を取り消す（候補→変換中→空）。残った文字はスクリプト側で端末の行ごと消す
    Press $hwnd 0x1B
    Press $hwnd 0x1B
    $frame = [NiwaIme]::Frame($hwnd)
    [ordered]@{
      frame = @{ width = $frame.Right - $frame.Left; height = $frame.Bottom - $frame.Top }
      predictions = $predictions
      candidates = $candidates
    } | ConvertTo-Json -Depth 4 -Compress
  }
}
