---
type: Known Issue
title: "Windows実機: PTYを経由せずに起動した子プロセスにコンソールウィンドウが割り当てられ、フォーカスを奪われる"
description: コンソールを持たないniwaterm本体（GUI subsystemのexe）からコンソールアプリを起動すると、子へ新しいコンソールウィンドウが割り当てられる。ペースト・シェル実行のたびにウィンドウが一瞬開いてniwatermからフォーカスが奪われるため、PTYを経由しない起動にはCREATE_NO_WINDOW（BunならwindowsHide: true）を付ける
---

# Windows実機: PTYを経由せずに起動した子プロセスにコンソールウィンドウが割り当てられ、フォーカスを奪われる

## 症状

Windows実機で、ペースト（`paste-clipboard`）や`niwa.shell.run`を使うキーバインドを実行すると、
何かのウィンドウが一瞬表示されて消える。そのウィンドウにフォーカスが移るため、
消えた後もniwatermへキー入力が戻らなくなる。

## 原因

**niwaterm本体のプロセスはコンソールを持たない。**
GUI subsystemの実行ファイルにはローダーがコンソールを自動割り当てしないため、
ターミナル以外から起動したniwatermはコンソールを一切持たない状態で動く。

この状態からコンソールアプリ（`powershell.exe`・`wsl.exe`）を起動すると、
子プロセスには継承できるコンソールが無いため**新しいコンソールが割り当てられ、そのウィンドウが表示される**。
子は一瞬で終了するのでウィンドウもすぐ消えるが、表示された時点でフォアグラウンドを奪うため、
niwatermはキーボードフォーカスを失う。

PTY経由のタブ（ConPTY）は擬似コンソールへ接続されるためこの問題を踏まない。
影響を受けるのは**PTYを経由しないワンショットの起動**だけ。

### 実機での確認方法

GUI subsystemの`bun.exe`から子プロセスを起動し、
子の中で`GetConsoleWindow()`を呼ぶと、コンソールウィンドウの有無をハンドル値で判定できる。

```ts
const ps =
  `Add-Type -Namespace K -Name N -MemberDefinition '[DllImport("kernel32.dll")] public static extern System.IntPtr GetConsoleWindow();'; [K.N]::GetConsoleWindow().ToString()`;
Bun.spawn(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", ps], {
  windowsHide: /* true or false */ false,
  stdout: "pipe",
});
```

このスクリプトを`Start-Process`（ShellExecute経由なので親のコンソールを継承しない）でGUI subsystemの
`bun.exe`に実行させたところ、`windowsHide`なしでは`consoleWindow=461450`（＝ウィンドウあり）、
`windowsHide: true`では`consoleWindow=0`（＝ウィンドウなし）になった。

## 対処

子プロセスの作成フラグに`CREATE_NO_WINDOW`（`0x08000000`）を付ける。コンソールウィンドウの割り当て自体が起きなくなる。

- Rust拡張（`std::process::Command`）では`creation_flags(0x0800_0000)`を付ける（`apps/desktop/ext/niwaterm-native/src/shell_run.rs`）
- Bunの`Bun.spawn`では`windowsHide: true`を付ける（libuvの`UV_PROCESS_WINDOWS_HIDE_CONSOLE`）。CLI（`packages/cli`）は普段ターミナルから実行されるが、niwatermのタブ以外から呼ばれることもあるので付けておく

**PTYを経由しない子プロセスの起動を新しく追加するときは、必ずこのフラグを付けること。**

## 関連

- [Windowsでのビルド・実行手順](/build/windows-build.md)
