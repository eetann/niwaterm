---
type: Known Issue
title: "nsh版（Windows）でウィンドウを切り替えて戻るとIMEの変換候補が出なくなる"
description: nsh 0.9.0の入力欄（窓なしのRichEdit）では、ウィンドウを一度非アクティブにして戻すと、Google日本語入力の変換候補が出なくなる。IMEを切り替えて戻すと直るため、Rust拡張がアクティブに戻るたびにIMEを外して付け直している
---

# nsh版（Windows）でウィンドウを切り替えて戻るとIMEの変換候補が出なくなる

## 症状

nsh版（`apps/desktop/`）で、Alt+Tabなどでウィンドウを一度非アクティブにして戻すと、Google日本語入力で
変換中の文字（下線付き）は出るのに、スペースを押しても変換候補のウィンドウが出なくなる。
新しく作った入力欄（起動直後の端末、後から開いたタブ・ポップアップ、名前変更などのダイアログの入力欄）でも、IMEを付け直すまで出ないことがある。端末だけでなく、名前の入力欄などnshの`Input`全般で起きる。

MS-IMEでは出る。Win+SpaceでIMEを切り替えて戻すと、その後は再び出る。

## 原因（分かっている範囲）

nsh 0.9.0は、フォーカスのある入力欄があるとき、IMEのメッセージ（`WM_IME_SETCONTEXT`・`WM_IME_NOTIFY`など）を
入力欄のRichEditへ渡し、`DefWindowProc`へは回さない（nsh-platform-windowsの`text_input.rs`の`ime`）。
非アクティブから戻った後は、Google日本語入力がIMM経由（`IMN_OPENCANDIDATE`）で候補を出そうとするが、
RichEditが受けたまま候補ウィンドウが開かない。

次の対処はどれも効かなかった。

- `WM_IME_SETCONTEXT`・`IMN_OPENCANDIDATE`などを`DefWindowProc`へも渡す
- TSFのフォーカス（`ITfThreadMgr::SetFocus`）を付け直す。戻った前後でフォーカスのある文書は同じだった

上流（longbridge/nsh）にはMS-IMEで候補の位置を直したPR（#2094・#2497）があるが、この症状のissue・PRは無い。

## 回避策（実装済み）

`ext/niwaterm-native/src/terminal_pane/ime_window.rs`が、アプリのウィンドウのウィンドウプロシージャを差し替え、
アクティブに戻ったら（`WM_IME_SETCONTEXT`で文脈が外れてから付いたら）このプロセスのIME（TIP）を
`ITfInputProcessorProfileMgr`で外して付け直す。付け直すとIMEがオフから始まるので、フォーカスが外れる直前
（`WM_KILLFOCUS`）にオンだったら、少し待ってから`WM_IME_CONTROL`でオンに戻す。

- 拡張のコードはnshのUIスレッドとは別のスレッドで動く。`SetWindowSubclass`はスレッドをまたげないため、
  `SetWindowLongPtrW`で差し替える
- 付け直しは非同期に済み、そのときIMEがオフにされる。済む時刻は決まらないので、オンに戻す処理は
  150ms間隔で数回くり返す
- 「アクティブに戻った」は、`WM_ACTIVATEAPP`でアプリ自体が非アクティブになった後に`WM_IME_SETCONTEXT`で文脈が付いたことで判定する。
  文脈の付け外しだけで判定すると、アプリ内でタブをクリックしてフォーカスを移しただけでも付け直しが走り、
  IMEのオン/オフが勝手に変わる（オフにしていたのにオンになる）
- 新しく作った入力欄は、作った後に付け直すまで候補が出ないことがある（起動直後の端末、後から開いたタブ・
  editpromptのポップアップ、Board・ワークスペースの名前変更欄のどれでも起きた）。付け直すと、その時点であった
  入力欄はどれも出るようになる。そこで、付け直したときにあったTSFの文書（入力欄ごとにRichEditが作る`ITfDocumentMgr`）を
  覚えておき、アプリ内でフォーカスが移った（`WM_IME_SETCONTEXT`で文脈が付いた）ときに文書が増えていたら付け直す。
  付け直す前のオン/オフをその場で読んで戻すので、新しいタブへ移ってもオン/オフは変わらない
- どの入力欄へ移ったかでは見分けられない。TSFのフォーカス（`ITfThreadMgr::GetFocus`）は、入力欄を移っても
  同じ文書を指したままだった
- 付け直したときは`app.log`（`%APPDATA%\dev.eetann.<アプリ名>\logs\`）に`[ime] reactivated`の行が出る。パッケージ版のapp.logは`js`以外のinfoを残さないので、warnで書いている。
  オン/オフが勝手に変わったときは、その時刻にこの行があるかで付け直しのせいかを切り分ける
- nshを上げたら、この回避策を外しても候補が出るかを確かめる

## 確かめ方

合成入力でIMEのオン/オフをトグルするとずれやすいので、IMEの既定ウィンドウへ`WM_IME_CONTROL`
（`IMC_SETOPENSTATUS`）を送ってオンにしてから、文字を打ってスペースを2回押す。
Google日本語入力は、Vim向けの設定だと空の状態のEscでIMEがオフになるので、確かめる手順でEscを押しすぎない。
