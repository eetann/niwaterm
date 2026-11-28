---
type: Known Issue
title: "<electrobun-webview>の初回ロードのドキュメントにpreloadが入らず、ページ発のイベントが届かない"
description: Windows(WebView2)で、webview生成直後の初回ロードにElectrobunのイベントブリッジが入らないことがある。dom-readyやhost-messageが届かず、niwatermはブラウザタブを読み込み中のまま扱い続ける
---

# `<electrobun-webview>`の初回ロードのドキュメントにpreloadが入らず、ページ発のイベントが届かない

## 症状

ブラウザタブにページは表示されているのに、`niwa browser get-text`・`get-html`が
`browser tab has not finished loading yet`で失敗し続ける。niwatermのmainviewが`dom-ready`を
受け取っておらず、読み込み中のままだと判断しているため。

Windows実機で確認した。新規タブで開いたときも、Boardを切り替えてwebviewが作り直されたときも起きる。
起きるかどうかはページによる。`https://www.iana.org/help/example-domains`は新規タブで開くとほぼ毎回起き、
`https://example.org/`では起きなかった。

URL欄や`niwa browser navigate`で後から遷移した場合は起きない。問題が出るのは、webviewを生成した直後の
初回ロードだけ。

## 原因

`<electrobun-webview>`のイベントには2つの出どころがある。

- ネイティブ側が出すイベント（`will-navigate`・`did-navigate`・`did-commit-navigation`）
- ページ内のpreloadスクリプトが出すイベント（`dom-ready`・`host-message`。devkitの`api/preload/events.ts`）

後者はpreloadが入れる`window.__electrobunEventBridge`を通って届く。症状が出ているwebviewでは
ネイティブ側のイベントは届くのに、ページ発のイベントは1つも届かない。`executeJavascript`で
`__electrobunEventBridge`経由の返事を求めても返ってこない。同じURLへ遷移し直すと、`dom-ready`も
`host-message`も届くようになる。

このことから、初回ロードのドキュメントにpreloadが入っていないと判断している。WebView2のpreload登録
（`AddScriptToExecuteOnDocumentCreated`）は非同期なので、登録が終わる前に初回ナビゲーションが始まると、
そのドキュメントには適用されない。Electrobunのネイティブ側（`libNativeWrapper.dll`）のソースは
読めていないので、この部分は推測。

## 対処

初回ロードを見張り、preloadが無ければ1回だけ読み込み直す（`src/mainview/index.ts`の`ensureBrowserTabContent`）。

1. 初回の`did-navigate`から3秒たっても`dom-ready`が来なければ、`executeJavascript`で
   `document.readyState`を返すJSを流す。返事は`niwa browser get-text`と同じ`host-message`の経路で受け取る
2. 返事が来て`readyState`が`complete`なら、`dom-ready`を受け取ったものとして扱う
3. 返事が来ても読み込み途中なら、何もしない。ブリッジは生きているので、後から`dom-ready`が届く
4. 2秒待っても返事が無ければ、ブリッジが無いと見なして`reload()`する。2回目のロードにはpreloadが入る

正常に`dom-ready`が届くページでは、手順1の時点で読み込み済みなので何もしない。

## 関連

- [`<electrobun-webview>`がネイティブ側の準備前に送った位置を失い、二度と送り直さない](./electrobun-webview-loses-resize-sent-before-ready.md) —
  同じく「webviewの生成直後に起きたことが失われる」問題
