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

## ブラウザタブから戻ったとき

ブラウザタブ（WebView）の中の要素へフォーカスを移してから、クリックでターミナルへ戻ると、アプリがアクティブなままでも
同じように候補が出なくなる。WebViewは同じスレッドの子ウィンドウ（`Chrome_WidgetWin_0`）で、`WM_ACTIVATEAPP`は来ない。
nshはWebViewがフォーカスを取ると入力欄をすべてblurし、IMEをウィンドウから外す（`ImmAssociateContextEx`）。

付け直すと候補は出るが、今度は戻った後の最初の変換だけ、候補が**前にフォーカスしていた入力欄の位置**に出る
（予測変換・変換候補とも）。2回目からは正しい位置に出る。

- Google日本語入力は、入力コンテキストの候補の位置（`ImmGetCandidateWindow`、RichEditが`CFS_EXCLUDE`で
  カーソルの1文字ぶんを書く）に候補を出す。戻った後はここに前の入力欄の位置が残っている。戻った先の入力欄は、
  変換が進んでカーソルが動くまで位置を書き直さない
- TSFのフォーカス・ウィンドウに結び付いた文書（`ITfThreadMgr::AssociateFocus`）は、どの入力欄へ移っても
  IMM互換の同じ文書だった。文書を付け替えても直らない
- 入力欄のRichEditにフォーカスを取り直させる（nshへ`WM_KILLFOCUS`/`WM_SETFOCUS`を渡す、入力欄をblurしてfocusし直す）
  と直ることもあるが、IMEの付け直しが非同期に済む時刻との前後で結果が変わり、安定しない

回避策として、`ime_window.rs`は次のことをする。

- フォーカスが子ウィンドウへ移って（`WM_KILLFOCUS`の移り先が子）から、親で`WM_IME_SETCONTEXT`の文脈が付いたら、
  「戻った」とみなしてIMEを付け直す。オン/オフはその場で読んで戻す。WebViewのウィンドウも差し替えているので、
  WebViewから親へ戻るときのWebView側の`WM_KILLFOCUS`と、WebView自身への`WM_IME_SETCONTEXT`は数えない
- 戻った後の最初の変換が終わる（`WM_IME_ENDCOMPOSITION`）までは、フォーカス中の端末が知らせたカーソルの位置を
  `ImmSetCandidateWindow`で入力コンテキストへ書く。変換の始まり・変化（`WM_IME_STARTCOMPOSITION`・`WM_IME_COMPOSITION`）
  のたびに、nshとRichEditの処理の後で上書きする
- 端末の部品（拡張のスレッド）は自分のウィンドウ内の位置を問い合わせられないので、押下・ポインタの移動のイベントの
  `page_position`と`position`の差から、ルートビュー上の位置を覚える。端末以外の入力欄（ダイアログなど）へ戻ったときは
  位置を知らせる端末が無いので、この上書きはしない

`mise run check:ime`（[IMEの候補の位置をWindows実機で確かめる](/build/ime-check.md)）でこの往復を確かめられる。

## 確かめ方

合成入力でIMEのオン/オフをトグルするとずれやすいので、IMEの既定ウィンドウへ`WM_IME_CONTROL`
（`IMC_SETOPENSTATUS`）を送ってオンにしてから、文字を打ってスペースを2回押す。
Google日本語入力は、Vim向けの設定だと空の状態のEscでIMEがオフになるので、確かめる手順でEscを押しすぎない。
