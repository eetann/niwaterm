---
title: ホバーボタン
description: タブの端に自分で決めたボタンを置く。押すとボタンや目次が開き、選ぶと好きな処理を実行する
---

ホバーボタンを使うと、タブの端に自分で決めたボタンを置ける。端に出る小さな取っ手を押すと枠が開き、ボタンが並ぶ。「このタブのディレクトリでlazygitを開く」のような、そのタブに合わせた操作をマウスで呼び出せる。

![Claude Codeのタブの右端にある取っ手を押して、打ったプロンプトの目次を開いたところ](/niwaterm/screenshots/extend.png)

```ts
hoverButtons: [
  {
    position: "bottom-right",
    items: (tab, niwa) => [
      {
        label: "lazygit",
        tooltip: "このディレクトリでlazygitを開く",
        run: () => niwa.popup.open({ command: "lazygit", cwd: tab.cwd }),
      },
      {
        label: "pull",
        tooltip: "このディレクトリでgit pullする",
        run: async () => {
          const result = await niwa.shell.run("git pull", { cwd: tab.cwd });
          niwa.notify({
            title: result.exitCode === 0 ? "git pullしました" : "git pullに失敗しました",
            body: (result.exitCode === 0 ? result.stdout : result.stderr).trim(),
            tabId: tab.tabId,
          });
        },
      },
    ],
  },
],
```

この例では、タブの右下に取っ手が出る。押すと「lazygit」と「pull」のボタンが開く。「lazygit」を選ぶとlazygitがポップアップで開き、「pull」を選ぶと画面に出さずに`git pull`を実行して、結果をデスクトップ通知で知らせる。取っ手をもう一度押すか、枠の外を押すか、`Escape`を押すと閉じる。

ホバーボタンはタイルごと（タブの表示されている範囲ごと）に出る。タイルを分割していれば、それぞれのタイルの端に出る。ターミナルのタブにだけ出て、ブラウザタブ・カスタムビューのタブ・ポップアップには出ない。

## Claude Codeのプロンプトの目次を出す

すぐ使える例として、Claude Codeで打ったプロンプトの目次を出す`claudePromptJump()`を用意している。Claude Codeを動かしているタブにだけ出る。目次の線にマウスを乗せるとプロンプトが出て、クリックするとClaude Codeの画面がそのプロンプトの位置まで移る。Claude Codeが選択肢で質問してきたところも、丸い印でそのプロンプトの下に並ぶ。目次の最後にある「最新へ」を押すと、一番下の最新の応答へ戻る。

```ts
import { claudePromptJump, defineConfig } from "@niwaterm/config";

export default defineConfig({
  hoverButtons: [claudePromptJump()],
});
```

置く場所は`claudePromptJump({ position: "right" })`のように変えられる。Claude Code側にも入れるものがある。導入手順はリポジトリの[`contrib/agent-integration/claude-code/prompt-jump/`](https://github.com/eetann/niwaterm/tree/main/contrib/agent-integration/claude-code/prompt-jump)にある。

## ボタンを組み立てる（items）

`items`は、枠に並べるボタンの配列を返す関数。取っ手を押して枠を開くたびに呼ばれるので、ファイルを読んだりコマンドを実行したりして、その時々で違うボタンを並べられる。ボタンが1つならボタンが1つ、複数なら目次のように並ぶ。

1つ目の引数`tab`にはタブの情報が、2つ目の引数`niwa`にはniwatermを操作するためのAPI（[niwa API](/niwaterm/keybindings/api/)）が入る。

| `tab`の項目 | 内容                                                                                                  |
| ----------- | ----------------------------------------------------------------------------------------------------- |
| `tabId`     | タブのid                                                                                              |
| `cwd`       | タブが今いるディレクトリ。[シェル統合](/niwaterm/shell-integration/)を入れていないと`undefined`になる |
| `vars`      | タブの[タブ変数](/niwaterm/cli/commands/#タブ変数tab-var)                                             |
| `tabName`   | 自分で付けたタブの名前。付けていなければ`undefined`                                                   |

ボタン1つ分の項目は次のとおり。

| 項目      | 内容                                                                                                              |
| --------- | ----------------------------------------------------------------------------------------------------------------- |
| `label`   | ボタンに出す文字                                                                                                  |
| `content` | 文字の代わりに出す[UIコンポーネント](/niwaterm/ui-components/)                                                    |
| `html`    | 文字の代わりに出すHTML。一部のタグしか使われない（[htmlで書いた表示](/niwaterm/ui-components/#htmlで書いた表示)） |
| `tooltip` | マウスを乗せたときに出る説明。省略すると`label`が出る                                                             |
| `run`     | 押したときに実行する関数                                                                                          |

`content`を使うと、文字の代わりにアイコンやバッジを並べられる。

```ts
import { ui } from "@niwaterm/config";

{
  id: "toc",
  position: "right",
  items: async (tab) => {
    const prompts = await readPrompts(tab.cwd);
    return prompts.map((prompt) => ({
      label: prompt.text,
      content: ui.Row({ gap: 1 }, ui.Icon("message-square"), ui.Text({ truncate: true }, prompt.text)),
      run: () => jumpTo(prompt),
    }));
  },
},
```

## 出すタブを絞る（show）

`show`を書くと、`true`を返したタブにだけホバーボタンが出る。省略するとすべてのターミナルのタブに出る。

```ts
{
  position: "right",
  // AIエージェントを動かしているタブにだけ出す
  show: (tab) => tab.vars["agent_status"] !== undefined,
  items: () => [...],
},
```

`show`はタブの状態が変わるたびに呼ばれる。時間のかかる処理は`show`ではなく`items`に書く。

自分で目印を付けて絞りたいときは、そのタブで`niwa tab var set <名前> <値>`を実行し、`show`で`tab.vars`を見る。

## 取っ手の見た目を変える（handle）

取っ手の形は`handle`で変える。

```ts
{
  position: "bottom-right",
  handle: { style: "floating", icon: "bookmark" },
  items: ...,
},
```

| 項目    | 内容                                                                                                        |
| ------- | ----------------------------------------------------------------------------------------------------------- |
| `style` | `"edge"`（デフォルト）はタブの端にくっついた形、`"floating"`は端から少し離れて浮いた丸いボタン              |
| `shape` | `"edge"`のときの形。`"diamond"`（デフォルト）・`"round"`・`"rect"`                                          |
| `icon`  | `"floating"`のボタンの中に出す[lucide](https://lucide.dev/icons/)のアイコン名。デフォルトは三本線のアイコン |

### 取っ手を出さない

取っ手がターミナルの文字に重なって邪魔なときは、`handle: false`にする。取っ手は出なくなり、タブの端にマウスを近づけたあいだだけ枠が開く。端からどれだけ近づけたら開くかは`trigger`（ピクセル、デフォルトは24）で変える。

## 同じ場所に複数置く

同じ`position`に複数のホバーボタンを置くと、設定に書いた順につながって開く。取っ手は1つにまとまる。

## 表示を確かめる（`tab hover`）

CLIから、ホバーボタンに並ぶボタンを一覧したり、枠を開いたままにしたりできる。見た目を確かめたり、スクリーンショットを撮ったりするときに使う。

```sh
niwa tab hover list [--tab <tabId>]
niwa tab hover reveal --position <position> [--tab <tabId>]
niwa tab hover hide [--tab <tabId>]
```

- `tab hover list` — そのタブに出るホバーボタンと、並ぶボタンの名前を一覧する
- `tab hover reveal` — 指定した位置の枠を、開いたままにする
- `tab hover hide` — `reveal`で開いた枠を閉じる

`--tab`を省くと、コマンドを実行したタブが対象になる。

## 設定項目の一覧

| 項目       | デフォルト       | 内容                                                                                                       |
| ---------- | ---------------- | ---------------------------------------------------------------------------------------------------------- |
| `position` | `"bottom-right"` | 置く場所。`top-left`・`top`・`top-right`・`left`・`right`・`bottom-left`・`bottom`・`bottom-right`から選ぶ |
| `items`    | （必須）         | [並べるボタンを返す関数](#ボタンを組み立てるitems)                                                         |
| `show`     | すべてのタブ     | [出すタブを決める関数](#出すタブを絞るshow)                                                                |
| `handle`   | `"edge"`の取っ手 | [取っ手の見た目](#取っ手の見た目を変えるhandle)。`false`で取っ手を出さない                                 |
| `trigger`  | `24`             | `handle: false`のとき、端からどれだけ近づけたら開くか（ピクセル）                                          |
| `id`       | `position`の値   | CLIから指すときの名前                                                                                      |
