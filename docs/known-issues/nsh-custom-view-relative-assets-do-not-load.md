---
type: Known Issue
title: "nsh版のカスタムビューでHTMLからの相対パスが読めない"
description: nshのWebViewはfile:を開けず、インラインのHTMLにfile:のbaseUrlも渡せないため、HTMLを文字列で渡すと相対パスの画像・CSS・JSが読めない。アプリがHTMLのディレクトリを127.0.0.1で配って回避している
---

# nsh版のカスタムビューでHTMLからの相対パスが読めない

## 症状

nsh版（`apps/desktop/`）でカスタムビュー（設定の`customViews`）のHTMLを文字列としてWebViewの`html`へ渡すと、
HTML本体は出るが、HTMLから相対パスで読む画像・CSS・JS（`<img src="./icon.png">`、`<script src="./app.js">`）が読み込まれない。

## 原因

相対パスの基準になる`baseUrl`を渡せない。nshのWebViewでは、インラインのHTMLは`baseUrl`のorigin（生まれ）で動く。
そのため`baseUrl`にも、そのURLのページを開くのと同じ許可（`capabilities.webview`）が要る。ところがnshがWebViewに
許すスキームは`http`と`https`だけで、`file:`の`baseUrl`を渡すとページごと拒まれ、何も出なくなる
（nsh-core 0.9.0の`access.rs`の`allows_webview`、`core/tests.rs`の`web_view_base_urls_need_the_hosts_grant`）。
WindowsのWebView2では`baseUrl`自体が使えない。アプリが配るカスタムスキーム（`url_scheme`）はRustの`web_view`にしか無く、TSXの`WebView`からは使えない。

## 今の対処

Rust拡張（`apps/desktop/ext/niwaterm-native/src/custom_view_server.rs`）が、HTMLのあるディレクトリを127.0.0.1のHTTPで配り、
WebViewにはそのURLを`src`で開かせる（`apps/desktop/browser/BrowserTab.tsx`）。パスの先頭には推測できないトークンを置き、
`Host`がこのサーバーでないリクエストは断る。

サーバーを開けなかったときだけ、HTMLを文字列で渡す形に戻る。そのときは相対パスが読めないので、
画像はdata URI、CSSとJSは`<style>`・`<script>`へ埋め込み、HTML1枚で完結させれば動く。
