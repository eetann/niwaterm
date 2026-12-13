---
type: Known Issue
title: "nsh版（Windows）のcanvasがfont-familyの並びを解けず、端末の文字がずれる"
description: nsh 0.9.0のWindowsのcanvasは、fontのfamilyを並びのまま1つの名前としてDirectWriteへ渡すため、既定のUIフォントで描かれる。measureTextは並びを解いて測るので、セルの幅と描いた文字がずれてカーソルが右へ流れる
---

# nsh版（Windows）のcanvasがfont-familyの並びを解けず、端末の文字がずれる

## 症状

nsh版（`apps/desktop/`）の端末で、文字がプロポーショナルなフォントで描かれ、入力するほどカーソルが文字より
右へずれていく。設定の`appearance.fontFamily`が`"HackGen Console NF", "SF Mono", Menlo, monospace`のような
並びのとき（既定値もこの形）に起きる。macOSでは起きない。

## 原因

端末は`TerminalPane`（`ext/niwaterm-native/src/terminal_pane/`）がcanvasへ自前で描く。nsh 0.9.0のWindowsのcanvasは、
`font`のfamilyを並びのまま1つの名前として`CreateTextFormat`へ渡す（nsh-platform-windowsの`canvas.rs`の`make_layout`）。
並びという名前のフォントは無いので、DirectWriteは既定のフォントで描く。

一方、セルの幅を測る`measure_text`はテキストエンジンを通り、並びを解いて最初にインストールされているものを使う。
測った幅（等幅）と描いた文字（プロポーショナル）が食い違うので、ASCIIの連なりを1回で描いた分だけカーソルがずれる。

## 回避策（実装済み）

`ext/niwaterm-native/src/terminal_pane/font.rs`の`canvas_family`が、Windowsでは並びのうちインストール済みの最初の1つを
DirectWriteで探し、1つの名前にしてcanvasへ渡す。Apple向けの名前（Menlo等）しか無ければConsolasへ読み替える。
nshを上げたら、並びのまま渡しても揃うかを確かめる。
