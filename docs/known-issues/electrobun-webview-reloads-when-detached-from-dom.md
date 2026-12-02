---
type: Known Issue
title: "<electrobun-webview>はDOMから外したり動かしたりするだけでページが読み込み直される"
description: Electrobun 2.0.8時点のwebviewタグは、disconnectedCallbackでネイティブ側のwebviewを破棄し、connectedCallbackでsrc属性から作り直す。appendChildでの移動も含め、DOMから一瞬でも外れるとスクロール位置・入力内容・履歴が消える
---

# `<electrobun-webview>`はDOMから外したり動かしたりするだけでページが読み込み直される

## 症状

ブラウザタブを開いて読み進めたあと、別のBoardへ切り替えて戻ると、ページが先頭に戻っている。
フォームの入力内容やSPAの画面状態、戻る/進むの履歴も消えている。

## 原因

Electrobunのwebviewタグ（`package/src/preload/webviewTag.ts`）は、カスタム要素のライフサイクルで
ネイティブ側のwebviewを作り・消している。

- `disconnectedCallback`で`webviewTagRemove`を送り、ネイティブ側のwebviewを破棄する
- `connectedCallback`で`initWebview`を呼び、`src`属性のURLから新しいwebviewを作る

`appendChild`で別の親へ移すと、ブラウザは`disconnectedCallback`→`connectedCallback`の順に呼ぶ。
つまり**DOM上で動かすだけでも破棄と再生成が起き、ページが読み込み直される**。`src`属性は
最初に設定したURLのままなので、ページ内で遷移していた場合は開いた時点のURLに戻る。

v2.0.8（2026-12時点の最新）とmainブランチでも同じ実装のまま。`connectedMoveCallback`
（`moveBefore`による状態を保った移動）にも対応していない。

## 対処

`<electrobun-webview>`を、DOMの組み替えが起きない場所に置きっぱなしにする。

niwatermのブラウザタブでは、webview要素をタイルの外の`#browser-webview-layer`に置き、
タブの`.tab-content`には位置合わせ用の`.browser-slot`だけを置く。slotの矩形をwebview要素の
`position: fixed`の座標へ写し、ネイティブ側はElectrobunの`OverlaySyncController`が
webview要素の矩形に追従する（`src/mainview/index.ts`の`syncBrowserWebviewRect`）。

表示中のBoardにいないブラウザタブは、`.tab-content`だけをDOMから外し、webviewは
`toggleHidden`/`togglePassthrough`で隠して残す。破棄するのは、タブ自体が閉じられて
全Boardのタブ一覧から消えたときだけ。

slotの位置だけが動く変化（隣のタイルの分割・サイドバーの開閉など）は`ResizeObserver`に
拾われないため、ブラウザタブがある間は50msごとに矩形を見直している。

## 関連

- [toggleHiddenした`<electrobun-webview>`が背後のUIのマウスイベントを奪い続ける](./electrobun-hidden-webview-still-eats-mouse-events.md)
- [`<electrobun-webview>`がネイティブ側の準備前に送った位置を失い、二度と送り直さない](./electrobun-webview-loses-resize-sent-before-ready.md)
