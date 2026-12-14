---
title: コンポーネントの一覧
description: 設定ファイルで使えるUIコンポーネントと、その主なprops
---

[UIコンポーネント](/niwaterm/ui-components/)で使えるコンポーネントの一覧。どれも`@niwaterm/config`からimportする。ここに載せていないpropsも、エディタの補完と説明で確かめられる。

すべてのコンポーネントに、`class`（[Tailwind CSSのクラス](/niwaterm/ui-components/#見た目を変える)）と`tooltip`（マウスを乗せたときに出る説明）を書ける。

## 表示

ステータスバー・ツールバー・ホバーボタン・ダイアログのどこでも使える。

| コンポーネント | 表示するもの                                  | 主なprops                                                                          |
| -------------- | --------------------------------------------- | ---------------------------------------------------------------------------------- |
| `Text`         | 文字。中に`Text`や`Icon`を入れると文中に並ぶ  | `tone`・`size`・`bold`・`italic`・`mono`・`truncate`（はみ出す分を…で省く）        |
| `Icon`         | [lucide](https://lucide.dev/icons/)のアイコン | `name`（`git-branch`のような名前）・`tone`・`size`。`Icon("git-branch")`とも書ける |
| `Badge`        | 件数や状態を示す小さなラベル                  | `tone`・`variant`（`solid`・`soft`・`outline`）・`size`                            |
| `Kbd`          | キーの表記（`Ctrl+B`など）                    | `size`                                                                             |
| `Separator`    | 区切り線                                      | `orientation`（`vertical`・`horizontal`）                                          |
| `Spinner`      | 処理中を示す回転するアイコン                  | `tone`・`size`                                                                     |
| `Progress`     | 進み具合のバー。中身は右に並ぶラベル          | `value`（0〜100。省略すると動き続ける）・`tone`                                    |
| `Indicator`    | 状態を示す小さな点                            | `tone`・`pulse`（点滅させる）                                                      |

## 並べる

どこでも使える。

| コンポーネント | 並べ方                   | 主なprops                                   |
| -------------- | ------------------------ | ------------------------------------------- |
| `Row`          | 中身を横に並べる         | `gap`（1で4pt）・`align`・`justify`・`wrap` |
| `Stack`        | 中身を縦に並べる         | `Row`と同じ                                 |
| `Fragment`     | 何も包まずに中身を並べる | なし。JSXでは`<>…</>`と書く                 |

## 操作

どこでも使える。

| コンポーネント | 動作                       | 主なprops                                                                                                   |
| -------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `Button`       | ボタン                     | `onClick`・`icon`（中身を省くとアイコンだけのボタン）・`variant`（`ghost`がデフォルト）・`tone`・`disabled` |
| `Menu`         | 中身を押すとメニューを開く | `items`・`placement`（開く向き）                                                                            |

`Menu`の`items`には、`{ label, icon?, tone?, shortcut?, disabled?, onSelect }`を並べる。`"separator"`と書くと区切り線になる。`shortcut`はキーの表記を右端に出すだけで、キーは割り当てない。

## 入力

[`niwa.ui.dialog`・`sheet`](/niwaterm/ui-components/#ダイアログを組むniwauidialogsheet)の中でだけ使える。`name`を付けると、閉じたときの`values`にその値が入る。

| コンポーネント | 入力するもの                 | 値の型 | 主なprops                                                         |
| -------------- | ---------------------------- | ------ | ----------------------------------------------------------------- |
| `Input`        | 1行の文字                    | 文字列 | `placeholder`・`defaultValue`・`secret`（打った文字を伏せる）     |
| `Textarea`     | 複数行の文字                 | 文字列 | `placeholder`・`defaultValue`・`rows`（見えている行の数）         |
| `Select`       | 選択肢から1つ                | 文字列 | `options`・`defaultValue`・`placeholder`・`searchable`            |
| `Combobox`     | 文字を打って絞り込める選択肢 | 文字列 | `Select`と同じ                                                    |
| `Checkbox`     | チェックボックス             | 真偽値 | `defaultChecked`。中身がラベルになる                              |
| `Switch`       | オン・オフの切り替え         | 真偽値 | `defaultChecked`・`label`                                         |
| `RadioGroup`   | ラジオボタンで1つ            | 文字列 | `options`・`defaultValue`・`orientation`                          |
| `Slider`       | つまみで数値                 | 数値   | `min`（デフォルトは0）・`max`（100）・`step`（1）・`defaultValue` |
| `Field`        | 入力欄にラベルなどを添える   | なし   | `label`・`description`・`error`（赤字で出す）                     |

`Select`・`Combobox`・`RadioGroup`の`options`には、`{ value, label?, disabled? }`を並べる。`label`を省くと`value`が表示される。

入力欄すべてに`disabled`を書ける。

## 入れ物

`niwa.ui.dialog`・`sheet`の中でだけ使える。

| コンポーネント  | 表示するもの                              | 主なprops                                                                 |
| --------------- | ----------------------------------------- | ------------------------------------------------------------------------- |
| `Card`          | 囲みの枠                                  | `title`・`description`                                                    |
| `Alert`         | 目立たせる知らせの枠                      | `tone`（`info`がデフォルト）・`title`・`icon`                             |
| `Tabs`          | タブで切り替える。中身は`Tab`             | `defaultValue`（最初に選ぶ`Tab`の`value`）                                |
| `Tab`           | `Tabs`の1枚                               | `value`・`label`                                                          |
| `Accordion`     | 畳める見出しの並び。中身は`AccordionItem` | `multiple`（同時に複数開ける）・`defaultValue`（開いておく`value`の配列） |
| `AccordionItem` | `Accordion`の1つ                          | `value`・`title`                                                          |
| `Table`         | 表                                        | `columns`・`rows`                                                         |
| `ScrollArea`    | 中身が高すぎるときに縦にスクロールさせる  | `maxHeight`（pt。デフォルトは240）                                        |

`Table`の`columns`には`{ key, label, align? }`を並べ、`rows`には1行ごとに「列の`key`→中身」のオブジェクトを並べる。中身には文字・数値のほか、コンポーネントも書ける。

## ダイアログの外枠

`Dialog`は`niwa.ui.dialog`に、`Sheet`は`niwa.ui.sheet`に渡す。

| コンポーネント | 表示するもの               | 主なprops                                                                  |
| -------------- | -------------------------- | -------------------------------------------------------------------------- |
| `Dialog`       | 画面の中央に出るダイアログ | `title`・`description`・`actions`・`size`（`sm`・`md`・`lg`）              |
| `Sheet`        | 画面の端から出る板         | `Dialog`と同じ（`size`を除く）・`side`（`left`・`right`・`top`・`bottom`） |

`actions`には`{ id, label?, tone?, variant? }`を、左から並べる順に書く。
