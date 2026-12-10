---
type: Known Issue
title: "Electroviewがスクリプト読み込み前のメッセージをモジュール初期化中に処理し、新しいウィンドウのシェルが2x2で起動する"
description: webviewのスクリプトが読み込まれる前にbunから届いたメッセージを、Electroviewはコンストラクタ内で同期的に処理する。mainview/index.tsはモジュールの途中でElectroviewを作るため、そこで処理されたrenderが後ろで宣言されたconstに触れてReferenceErrorで途中終了し、タブのResizeObserverが付かないままPTYが2x2で起動する。bun側はwebviewのreadyが届くまでそのウィンドウへ送らない
---

# Electroviewがスクリプト読み込み前のメッセージをモジュール初期化中に処理し、新しいウィンドウのシェルが2x2で起動する

## 症状

`niwa window new`で開いたウィンドウの最初のタブが、画面にほぼ何も出ないままプロンプトを出さない。
`niwa tab capture`で見ると、1行が2文字で折り返されている（ターミナルが2x2で起動している）。
OSウィンドウの大きさを変えても追従しない。WSLのzshはこの状態で入力すると
`double free or corruption`で落ち、タブが終了する。

メインウィンドウの起動時や、既存ウィンドウでの新規タブでは起きない。

## 原因

Electrobun（2.0.5で確認）のElectroviewは、webviewのスクリプトが読み込まれる前にbunから届いた
メッセージを`window.__electrobunPendingHostMessages`に溜めておき、`new Electroview(...)`の
コンストラクタ内で**同期的に**ハンドラへ流す。

`src/mainview/index.ts`はモジュールの途中でElectroviewを作り、その後ろで`hoverButtons`などを
`const`で宣言している。溜まっていた`render`がコンストラクタ内で処理されると、
`ensureTerminalTabContent`が`.term`要素を登録した直後に`hoverButtons.syncHandles()`へ触れ、
一時的デッドゾーン（TDZ）のReferenceErrorでrender処理が途中で止まる。その結果、

- `.term`要素は登録済みなので、以降のrenderでは作り直されない
- ResizeObserverは付かないまま残る
- `.term`がまだDOMに繋がっていない時点の`applyAppearance`が`sendResize`を呼び、
  幅0から`Math.max(2, ...)`で2x2を送る。bunはこれを最初の実測サイズとしてPTYを起動する

新しいウィンドウだけで起きるのは、`newWindow()`が生成直後に描画を要求し、
webviewの読み込みより先に`render`が届くため。メインウィンドウは起動直後に描画要求が無く、
readyへの応答として初めてrenderを送るので踏まない。

## 対処

bun側で、webviewから`ready`が届くまでそのウィンドウへメッセージを送らない
（`src/bun/index.ts`の`rpcSendOf`）。`ready`のハンドラがrender・config・ステータスバー等を
一式送り直すので、それまでの分は捨ててよい。

webview側でElectroviewの生成をモジュール末尾へ移す方法は採らない。Electroviewが
transportを設定するまでの`rpc.send`は例外を投げるため、モジュール初期化中に
`sendMessage`を呼ぶ処理（`applyAppearance`経由の`sendResize`など）がすべて壊れる。
