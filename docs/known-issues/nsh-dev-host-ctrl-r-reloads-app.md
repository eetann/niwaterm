---
type: Known Issue
title: "nsh版の開発用ホスト（Windows）でCtrl+Rを押すとアプリが読み直される"
description: nsh 0.9.0の開発用ホスト（mise run nsh:start）は、アプリのキーの割り当てより先にCtrl+R・F5を読み直しに使う。シェルのCtrl+R（履歴検索）が届かず、画面が消えてウィンドウが開き直す。パッケージ版では起きない
---

# nsh版の開発用ホスト（Windows）でCtrl+Rを押すとアプリが読み直される

## 症状

`mise run nsh:start`で起動したniwaterm-wipの端末でCtrl+Rを押すと、画面が消えてウィンドウが開き直す。
zshの履歴検索などのCtrl+Rがシェルへ届かない。F5も同じ。

## 原因

nsh 0.9.0の開発用ホストは、Ctrl+R（macOSはCmd+R）とF5を最新のビルドの読み直しに使う。
アプリが割り当てたキーより先に取るので、アプリからは止められない（nsh-platform-windowsの`dev.rs`の
`install_reload_key`と、`keymap.rs`の`key`）。

`nsh package`で作ったパッケージには開発用ホストが入らないので、パッケージ版では起きない。

## 回避策

Ctrl+Rを使う確認は、`mise run nsh:package`で作ったパッケージ（`apps/desktop/.nsh/out/niwaterm-wip/niwaterm-wip.exe`）で行う。
