---
type: Known Issue
title: "Windows: AF_UNIXソケットを自分の側からshutdownしても、別スレッドで待っているrecvは相手が閉じるまで返らない"
description: Windowsでは自分の側のshutdown(SD_BOTH)が、同じソケットのrecvで待っている読み取りのスレッドを起こさない。相手が閉じるまで待ち続けるので、「閉じた」は読み取りのスレッドの終わりを待たずに伝える
---

# Windows: AF_UNIXソケットを自分の側からshutdownしても、別スレッドで待っているrecvは相手が閉じるまで返らない

## 症状

読み取りのスレッドが`recv`で待っている間に、別のスレッドから同じソケットを`shutdown(SD_BOTH)`する。
macOS・Linuxでは待っていた`recv`がすぐ0を返して読み取りのスレッドが終わるが、Windowsでは返らない。
相手が接続を閉じたときに、はじめて返る。

GUIのRust拡張のサーバーへの接続（`apps/desktop/ext/niwaterm-native/src/server_conn.rs`）では、
読み取りのスレッドの終わりで「切れた」をJS側へ伝える作りにしていた。そのため、相手が閉じないテストでは
`close`を呼んでも`next`が返らず、`cargo test`が終わらなくなった。

## 原因

Winsockの`shutdown`は、こちらから送らない・受け取らないことを決めるだけで、`recv`で待っている呼び出しを
取り消さない。`SD_RECEIVE`も、受け取ったデータを捨てるようになるだけで、待っている`recv`は起こさない。

## 対処

閉じたことを伝えるのに、読み取りのスレッドが終わるのを待たない。`server_conn.rs`は、`close`で受け口へ
直接「閉じた」を送る。読み取りのスレッドは、こちらの`shutdown`を見た相手が閉じたときに終わる。

読み取りのスレッドを確実に止めたいときは、`closesocket`でソケットそのものを閉じる。ただし、読み取りと書き込みの
スレッドで同じソケットを共有している間は閉じられない（`packages/protocol/rust/src/socket.rs`は`Arc`で共有している）。
