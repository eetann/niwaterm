---
type: Known Issue
title: "nsh版でJIS配列の記号キーのキーバインド（:など）が効かない"
description: nshのkeymap.bindはキーをUS配列での名前で呼ぶため、設定の:をshift+;へ割り当てると、JIS配列の:キー（US配列の;の位置）では効かない。記号は実際の配列でそれを打つキーを引いてから割り当てている
---

# nsh版でJIS配列の記号キーのキーバインド（:など）が効かない

## 症状

JIS配列のキーボードで、prefixの後の`:`（コマンドパレット）や`` ` ``（ポップアップ）が効かない。
英字・数字・矢印のキーバインドは効く。

## 原因

nshの`keymap.bind`は、キーをUS配列での名前で呼ぶ（Windowsでは仮想キーコードをUS配列の文字へ読み替える。
nsh-coreの`Key::from_virtual_key`）。US配列で`:`はShift+`;`なので、設定の`:`を`shift+;`へ割り当てていた。
JIS配列の`:`キーはUS配列の`;`の位置にあり、Shift無しで打つので、押しても`;`として届いて一致しない。

## 回避策（実装済み）

`apps/desktop/keys/keystroke.ts`の`toKeystroke`が、記号を実際の配列でそれを打つキーへ直してから割り当てる。
配列は、Rust拡張の`AppInfo.keystrokeForChar`（`ext/niwaterm-native/src/keyboard_layout.rs`、Windowsの`VkKeyScanW`）で引く。
Windows以外と、引けない文字（JIS配列の`ろ`キーなど、nshが名前を持たないキー）は、US配列のキーとして扱う。
