---
type: Known Issue
title: "nsh版（Windows）で、他のアプリが前面にいるとWindowRef.focus()でウィンドウが前面へ出ない"
description: nsh 0.9.0のWindowRef.focus()は素のSetForegroundWindowを呼ぶだけなので、他のアプリが前面にいるとOSに拒まれる。Rust拡張がAltキーの押し下げを合成してからこのプロセスを前面にし、そのあとでfocus()を呼んでいる
---

# nsh版（Windows）で、他のアプリが前面にいるとWindowRef.focus()でウィンドウが前面へ出ない

## 症状

nsh版（`apps/desktop/`）で、他のアプリが前面にいるときに`niwa tab focus`を実行しても、niwatermのウィンドウが
前面へ出ない。CLIは成功を返し、タブの切り替えは済んでいる。キー入力は前面のアプリへ届いたままになる。

アプリ自身が前面にいるとき（ポップアップの昇格をキーバインドで行うなど）は起きない。

## 原因

nsh 0.9.0の`WindowRef.focus()`は、UIスレッドで素の`SetForegroundWindow`を呼ぶだけ
（nsh-platform-windowsの`window.rs`の`set_foreground`）。Windowsは、前面のプロセスでも直前に入力を受けた
プロセスでもないプロセスからの`SetForegroundWindow`を拒み、タスクバーを点滅させるだけにする。
CLIからの要求はIPCで届くので、アプリはこの条件を満たさない。

Electrobun版が使っていた、前面のスレッドへ`AttachThreadInput`で繋いでから`SetForegroundWindow`を呼び直す手は、
nsh版で試したところ繋ぐことには成功しても`SetForegroundWindow`が拒まれた。

## 回避策（実装済み）

`ext/niwaterm-native/src/foreground.rs`の`take`（TSXからは`AppInfo.takeForeground()`）が、このプロセスの
いちばん手前のウィンドウへ`SetForegroundWindow`を呼ぶ。拒まれたら、Altキーの押し下げを`SendInput`で合成し、
押している間に呼び直してから離す。Windowsは、ユーザーがAltキーを押すと前面化の制限を解く。

`App.tsx`の`activateWindow`は`takeForeground()`を呼んでから`WindowRef.focus()`を呼ぶ。`focus()`は
キューに積まれて後でUIスレッドが処理するが、その時点ではこのプロセスが前面にいるので通り、狙いの
ウィンドウへ移る。`niwa tab focus`・ポップアップの昇格・通知のクリックは、どれもこの`activateWindow`を通る。

- 前面化した後は、ウィンドウをクリックしなくてもキー入力が端末へ届く。Electrobun版のように前面化で
  キーボードフォーカスが壊れること（[Windows実機: activateWindow()でpopup表示直後にキー入力が届かなくなる](./windows-popup-activatewindow-focus-loss.md)）は無い。nsh版の端末はWebView2ではないため
- 合成したAltの押し下げは前面にいたアプリへ、離しはniwatermへ届く
- nshを上げたら、`focus()`だけで前面へ出るようになっていないかを確かめ、出るならこの回避策を外す

## 確かめ方

WSLから`powershell.exe`でWinFormsのフォームを開いて前面にし、`niwa-dev tab focus --tab <tabId>`を実行する。
`GetForegroundWindow`の持ち主がnsh版のプロセスに変わったことを確かめてから、`keybd_event`で文字を打ち、
`niwa-dev tab capture`で届いたかを見る。前面化に失敗したままキーを打つと前面のアプリへ入るので、先に確かめる。
