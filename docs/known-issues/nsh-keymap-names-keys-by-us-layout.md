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

## macOSの場合

macOSのnshは、キーを**今の配列でShift無しで打てる文字**で名付ける（nsh-platform-macosの`keymap.rs`）。
JIS配列の`:`キーは`:`になるが、`keymap.bind`は`:`を「`shift+;`と書け」と拒むので、このキーはどう書いても割り当てられない。
JIS配列の`@`・`^`・`_`のキーも同じで、Shiftと一緒に打つ`` ` ``（Shift+`@`）なども割り当てられない。

そのためprefixの2打目の記号は、キーの割り当てに当たらなければ打たれた文字で引き直す。
端末が`holdInput`で止めた文字を`HeldKey`で受け、`apps/desktop/keys/prefix-keys.ts`の`heldKey`が2打目の表を引く。

残っている制約（macOSのJIS配列）:

- IMEがかな入力のときは、記号が変換中の文字になって届かない。英数に切り替えて打つ
- 直接ショートカットとコピーモードの記号（`^`など）は文字で引き直さないので、上のキーでは効かない
- `keystrokeForChar`がmacOSでは引けず、記号をUS配列のキーへも割り当てるため、JIS配列の`+`（`shift+;`）でも`:`のコマンドが動く
