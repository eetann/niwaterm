---
type: Known Issue
title: "Windows: WSA_FLAG_OVERLAPPEDを付けずに作ったAF_UNIXソケットは、recvで待つ間に別スレッドのsendが止まる"
description: WSASocketWにWSA_FLAG_OVERLAPPEDを付けないと、ソケットが同期I/Oのファイルオブジェクトになり、同じソケットへのI/Oが直列化される。読み取りのスレッドがrecvで待っている間、書き込みのスレッドのsendが返らず、双方向に流す接続が止まる
---

# Windows: WSA_FLAG_OVERLAPPEDを付けずに作ったAF_UNIXソケットは、recvで待つ間に別スレッドのsendが止まる

## 症状

1つのAF_UNIXソケットを、読み取りのスレッド（`recv`で待ち続ける）と書き込みのスレッド（`send`）で分けて使うと、
Windowsだけ`send`が返らなくなる。macOS・Linuxでは同じ作りで問題なく動く。

サーバー（`apps/server/`）では、helloを受けてwelcomeを返そうとした所で止まり、クライアントは応答を待ち続けた。

## 原因

stdにWindowsのAF_UNIXが無いため、Winsockの`WSASocketW`で直接ソケットを作っている。このとき
`WSA_FLAG_OVERLAPPED`を付けないと、ソケットは同期I/Oのファイルオブジェクトになる。同期I/Oの
ファイルオブジェクトでは、同じハンドルへのI/OがOSの中で1つずつ順に処理される。そのため、読み取りのスレッドが
`recv`で待っている間は、書き込みのスレッドの`send`がその後ろで待たされる。

`socket()`で作るソケットは既定でoverlappedなので、`WSASocketW`に自分でフラグを渡すときだけ踏む。

GUIのCLI向けIPC（`apps/desktop/ext/niwaterm-native/src/ipc_server/listener.rs`）も同じくフラグを付けていないが、
1リクエストを読んでから応答を書くHTTPで、読み取りと書き込みが重ならないため表に出ていない。

## 対処

`WSASocketW`に`WSA_FLAG_OVERLAPPED`を付ける（`packages/protocol/rust/src/socket.rs`）。`accept`で受けた接続は
待ち受けのソケットの属性を継ぐ。overlapped構造体を渡さない`recv`・`send`は、これまでどおり完了まで待つ。

AF_UNIXソケットを読み取りと書き込みで別々のスレッドから使う作り（GUI・CLIをサーバーへ繋ぐ側も含む）では、
同じフラグを付ける。
