---
type: Known Issue
title: "nsh版のカスタムビューでHTMLからの相対パスが読めない"
description: nsh版はカスタムビューのHTMLを文字列で渡して表示し、file:のbaseUrlを渡せない。そのためHTMLから相対パスで参照した画像・CSS・JSは読み込まれない。HTML1枚に埋め込めば動く
---

# nsh版のカスタムビューでHTMLからの相対パスが読めない

## 症状

nsh版（`apps/desktop/`）でカスタムビュー（設定の`customViews`）を開くと、HTML本体は出るが、
HTMLから相対パスで読む画像・CSS・JS（`<img src="./icon.png">`、`<script src="./app.js">`）が読み込まれない。
Electrobun版では同じ設定で読み込まれる。

## 原因

nsh版は、カスタムビューのHTMLファイルをアプリ側で読み、WebViewの`html`へ文字列として渡して出している
（`apps/desktop/browser/BrowserTab.tsx`）。相対パスの基準になる`baseUrl`は渡していない。

nshのWebViewでは、インラインのHTMLは`baseUrl`のorigin（生まれ）で動く。そのため`baseUrl`にも、
そのURLのページを開くのと同じ許可（`capabilities.webview`）が要る。ところがnshがWebViewに許すスキームは
`http`と`https`だけで、`file:`の`baseUrl`を渡すとページごと拒まれ、何も出なくなる
（nsh-core 0.9.0の`access.rs`の`allows_webview`、`core/tests.rs`の`web_view_base_urls_need_the_hosts_grant`）。

## 回避策

画像はdata URI、CSSとJSは`<style>`・`<script>`へ埋め込み、HTML1枚で完結させる。

## 直すなら

アプリがローカルのHTTPサーバー（127.0.0.1）でカスタムビューのディレクトリを配り、
そのURLを`src`で開く。そのときは`capabilities.webview`に127.0.0.1を許可する。
