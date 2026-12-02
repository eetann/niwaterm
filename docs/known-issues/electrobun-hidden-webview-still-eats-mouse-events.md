---
type: Known Issue
title: "toggleHiddenした<electrobun-webview>が背後のUIのマウスイベントを奪い続ける"
description: Electrobun 2.0.1のwebviewタグはtoggleHidden(true)で見た目上は消えるが、ネイティブオーバーレイ(OOPIF)がマウスイベントを受け取り続け、真下に重なっているHTML側のUIがクリック・ホバーに反応しなくなる。togglePassthrough(true)の併用が必要
---

# toggleHiddenした`<electrobun-webview>`が背後のUIのマウスイベントを奪い続ける

## 症状

`<electrobun-webview>`を`toggleHidden(true)`で隠すと、描画上は完全に消えて背後のHTMLが見える。
しかしその矩形の中では**マウスイベントだけが背後のHTMLへ届かなくなる**。クリックが無反応になるだけでなく、
`:hover`も効かずカーソル形状も既定の矢印のままになるため、「見えているのにクリックできないUI」になる。

niwatermでは、`customViews`（サイドバーのNotesタブ等）を設定しているユーザーだけ
サイドバーのBoard/Workspace一覧がクリックできない、という形で発現した。`#sidebar-custom-view`は
OOPIFのサイズ同期のため常に`position:absolute; inset:0`でレイアウトを持たせる設計なので、
`#sidebar-list`と完全に重なっているため。

## 原因

`toggleHidden()`が触るのはネイティブ側オーバーレイの表示状態だけで、ヒットテストの対象からは外れない。
またこのオーバーレイはWebKitのレンダリングツリーの外側にいるため、`#sidebar-custom-view`側に
`pointer-events: none`を指定しても効かない（CSSが効くのは`<electrobun-webview>`という軽量DOM要素まで）。

マウスイベントを素通りさせる専用APIが別にあり、そちらは`webviewSetPassthrough`としてネイティブへ伝わる。

## 対処

隠すときは`toggleHidden`と`togglePassthrough`を必ずセットで呼ぶ。

```ts
webviewEl.toggleHidden(!active);
webviewEl.togglePassthrough(!active);
```

`toggleHidden()`/`togglePassthrough()`はどちらも`webviewId`が確定する前に呼んでも無視されるため、
生成直後の初期状態の適用は`dom-ready`を待ってから行う。

## 切り分け方

「クリックできない」がHTML側の問題（overlay要素・イベントハンドラ）なのかネイティブオーバーレイなのかは、
**カーソル形状とhoverが変わるか**で判別できる。

- ホバーしても`cursor: pointer`にならず`:hover`のスタイルも当たらない → マウスイベントがWebKitに届いていない
  （＝ネイティブオーバーレイ側の問題）
- カーソルは変わるのにクリックだけ効かない → HTML/JS側の問題

macOSでの確認は`cliclick m:<x>,<y>`でカーソルを移動し、`screencapture -x -C`（`-C`でカーソルも撮る）で
撮ったスクリーンショットを見るのが早い。

## 派生: HTMLのオーバーレイがwebviewの裏に回る

OOPIFはHTMLのレンダリングツリーの外側にいるので、`z-index`をいくら上げてもHTML側が手前へ来ない。
そのため、画面全体を覆うHTMLのオーバーレイ（コマンドパレット・確認/入力ダイアログ・設定モーダル・
ワークスペースピッカー・ポップアップ）は、ブラウザタブやサイドバーのcustomViewが出ている領域では**丸ごと見えなくなる**。
タイルが1枚だけの状態でブラウザタブを開いていると、パレットを開いても画面に何も出ないように見える
（イベントは届いているので、そのままEnterを打つと見えないまま実行される）。

対処は同じく`toggleHidden`＋`togglePassthrough`で、オーバーレイが開いている間だけ
webviewを退避させ、閉じたら戻す（`src/mainview/index.ts`の`htmlOverlayOpen` /
`updateWebviewOverlayVisibility`）。タブの表示切替（`setTabVisible`）とサイドバーのビュー切替
（`updateCustomViewPanelVisibility`）も同じ判定を参照する必要がある。参照し忘れると、
オーバーレイを閉じた後の再表示で状態が食い違う。

画面全体を覆わないメニュー（タブ・サイドバーの右クリックメニュー、ドロップダウン）も、開く位置次第で
ブラウザタブに重なって裏へ回るため、開いている間は同じ判定でwebviewを退避させる。メニューは部品ごとに
開閉の状態を持っていて数が多いため、bodyへポータルされた`role="menu"`の有無をMutationObserverで
見て判定している（`radixMenuOpen`）。ツールチップはホバーのたびにwebviewが消えると困るので対象外。

## 関連

- 同じ「OOPIFはCSSの管轄外」問題として、`toggleHidden`中も`<electrobun-webview>`要素自身の
  白背景は残る（`src/mainview/index.css`で`background: transparent`を明示している）
- ブラウザタブ（`setTabVisible`）でも同じ症状が出る。非表示になったブラウザタブがいたタイル上では
  ターミナルのカーソルが`text`にならずクリックも効かなくなるため、こちらも`togglePassthrough`を
  併用している。ブラウザタブのwebviewはタイルの外の層に置いていて、`.tab-content`の`display:none`では
  隠れない（[DOMから外すとページが読み込み直される](./electrobun-webview-reloads-when-detached-from-dom.md)ため）
