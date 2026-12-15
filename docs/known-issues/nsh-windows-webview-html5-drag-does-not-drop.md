---
type: Known Issue
title: "nsh版（Windows）のブラウザタブでページ内のドラッグ＆ドロップが落ちない"
description: nshはWebView2をコンポジション方式で載せ、ページで始まったドラッグをWebView2へ中継しないため、dragoverとdropがページへ届かない。アプリがページ内でドラッグを組み立て直すスクリプトを差し込んで回避している
---

# nsh版（Windows）のブラウザタブでページ内のドラッグ＆ドロップが落ちない

## 症状

nsh版（`apps/desktop/`）のWindowsで、ブラウザタブ・カスタムビューのページがHTML5のドラッグ＆ドロップ
（`draggable`と`dataTransfer`）を使っていると、つかむことはできても、ドロップ先の上でカーソルが禁止マークのままになり、離しても何も起きない。
rrmapのWeb UIの並び替えがこれに当たる。Electrobun版とmacOSのnsh版では起きない。

ページ側で記録すると、`dragstart`の直後に`pointercancel`が来て、そのあと`drag`・`dragenter`・`dragover`・`drop`は1つも来ず、
離したときに`dragend`（`dropEffect`は`none`）だけが来る。

## 原因

nshはWebView2を自分のHWNDとしてではなく、コンポジション方式（composition controller、visual hosting）で
ウィンドウの描画面に合成している。この方式では、マウス入力と同様に、ドラッグもホストがWebView2へ中継しなければならない
（`ICoreWebView2CompositionController3`の`DragEnter`・`DragOver`・`DragLeave`・`Drop`）。

nshはこの中継を実装していない（nsh-platform-windows 0.9.0の`native/web.rs`）。ページで始まったドラッグは
OSのドラッグ（`DoDragDrop`）になり、カーソルの下のドロップ先は、nshがファイルのドロップを受けるために
ウィンドウへ登録した`IDropTarget`（`file_drop.rs`）になる。これがファイル以外を断るため、ページには何も戻らない。

## 今の対処

ブラウザタブのページへ、ドラッグをページの中だけで組み立て直すスクリプトを差し込んでいる
（`src/mainview/browser-drag-shim.ts`、差し込むのは`apps/desktop/browser/BrowserTab.tsx`でWindowsのときだけ）。
ページの`dragstart`の処理が終わった時点でOSのドラッグを取り消し、以降のマウス移動から`dragenter`〜`dragend`を合成して撃つ。
ページの外（他アプリ・ファイル）とのドラッグはできないが、元々届いていない。

合成に使う`new DataTransfer()`は、Chromiumではドラッグ用ではない扱いになり、`dropEffect`・`effectAllowed`への代入が
黙って捨てられる。そのままだとページが`dragover`で受け入れても`dropEffect`が`none`のままで、`drop`を撃てない。
スクリプトはこの2つをインスタンスのプロパティで上書きしている。

## 確かめるときの注意

差し込むスクリプトはWebViewを作るときに渡る。ブラウザタブのWebViewはBoardの切り替えをまたいで作り直さずに持ち続けるため、
スクリプトを直したら、ホットリロードでは足りず、アプリを再起動するかブラウザタブを開き直す必要がある。
