# パッケージの実行ファイルを指すショートカットを、スタートメニューへ作る（上書きする）。
# nshのアプリは起動時にパッケージのid（dev.eetann.<アプリ名>）をAppUserModelIDとして名乗り、
# タスクバーはこのIDでボタンをまとめる。ショートカットに同じIDを付けておかないと、
# ピン留めしたボタンとは別のボタンが増えて起動する。WScript.Shellではこのプロパティを書けないので、
# 保存したショートカットのプロパティストアを開いて書き足す
param(
  [string]$AppName = 'niwaterm-daily',
  [string]$WorktreeName = 'niwaterm',
  [string]$ShortcutPath = ''
)
$ErrorActionPreference = 'Stop'

$appId = "dev.eetann.$AppName"
$exe = Join-Path $env:USERPROFILE "niwaterm-worktrees\$WorktreeName\apps\desktop\.nsh\out\$AppName\$AppName.exe"
if (-not $ShortcutPath) {
  $ShortcutPath = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\$AppName.lnk"
}
if (-not (Test-Path $exe)) {
  throw "実行ファイルがありません: $exe（先に mise run package でパッケージを作る）"
}

$sh = New-Object -ComObject WScript.Shell
$lnk = $sh.CreateShortcut($ShortcutPath)
$lnk.TargetPath = $exe
$lnk.WorkingDirectory = $env:USERPROFILE
$lnk.IconLocation = $exe + ',0'
$lnk.Save()

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class ShortcutAppId {
  [StructLayout(LayoutKind.Sequential, Pack = 4)]
  struct PropertyKey { public Guid FormatId; public uint PropertyId; }

  // PROPVARIANTはx64で24バイト。文字列(VT_LPWSTR)のポインタは8バイト目に置く
  [StructLayout(LayoutKind.Explicit, Size = 24)]
  struct PropVariant {
    [FieldOffset(0)] public ushort VarType;
    [FieldOffset(8)] public IntPtr Pointer;
  }

  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPropertyStore {
    void GetCount(out uint count);
    void GetAt(uint index, out PropertyKey key);
    void GetValue(ref PropertyKey key, out PropVariant value);
    void SetValue(ref PropertyKey key, ref PropVariant value);
    void Commit();
  }

  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHGetPropertyStoreFromParsingName(
    string path, IntPtr bindContext, int flags, ref Guid iid,
    [MarshalAs(UnmanagedType.Interface)] out IPropertyStore store);

  [DllImport("ole32.dll")]
  static extern int PropVariantClear(ref PropVariant value);

  const ushort VT_LPWSTR = 31;
  const int GPS_DEFAULT = 0;
  const int GPS_READWRITE = 2;

  static PropertyKey AppUserModelIdKey() {
    PropertyKey key;
    key.FormatId = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
    key.PropertyId = 5;
    return key;
  }

  static IPropertyStore Open(string path, int flags) {
    Guid iid = typeof(IPropertyStore).GUID;
    IPropertyStore store;
    SHGetPropertyStoreFromParsingName(path, IntPtr.Zero, flags, ref iid, out store);
    return store;
  }

  public static void Set(string path, string appId) {
    IPropertyStore store = Open(path, GPS_READWRITE);
    PropertyKey key = AppUserModelIdKey();
    PropVariant value = new PropVariant();
    value.VarType = VT_LPWSTR;
    value.Pointer = Marshal.StringToCoTaskMemUni(appId);
    try {
      store.SetValue(ref key, ref value);
      store.Commit();
    } finally {
      PropVariantClear(ref value);
      Marshal.ReleaseComObject(store);
    }
  }

  public static string Get(string path) {
    IPropertyStore store = Open(path, GPS_DEFAULT);
    PropertyKey key = AppUserModelIdKey();
    PropVariant value;
    try {
      store.GetValue(ref key, out value);
      string result = value.VarType == VT_LPWSTR ? Marshal.PtrToStringUni(value.Pointer) : null;
      PropVariantClear(ref value);
      return result;
    } finally {
      Marshal.ReleaseComObject(store);
    }
  }
}
'@

[ShortcutAppId]::Set($ShortcutPath, $appId)
$written = [ShortcutAppId]::Get($ShortcutPath)
if ($written -ne $appId) {
  throw "ショートカットのAppUserModelIDを書けませんでした（読み戻した値: $written）"
}
Write-Output "ショートカットを作りました: $ShortcutPath（AppUserModelID: $appId）"
