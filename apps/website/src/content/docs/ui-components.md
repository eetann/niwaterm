---
title: UIコンポーネント
description: ステータスバーやツールバーにアイコン・バッジを並べ、キーから選択肢やダイアログを出す
---

設定ファイルで、アイコン・バッジ・ボタンのようなUIコンポーネントを組み合わせて、ステータスバー・サイドバーのツールバー・ホバーボタンに表示できる。キーを押したときに選択肢や入力欄を出したり、入力欄を並べたダイアログを自分で組んだりもできる。

```tsx
// parts.tsx
import { Badge, Icon, Row, Text, type StatusBarContext } from "@niwaterm/config";

export function branch(ctx: StatusBarContext) {
  const name = ctx.vars["branch"];
  if (!name) return null;
  return (
    <Row gap={1}>
      <Icon name="git-branch" />
      <Text tone="warning" bold>
        {name}
      </Text>
      {name === "main" ? <Badge tone="destructive">main</Badge> : null}
    </Row>
  );
}
```

```ts
// niwaterm.config.ts
import { defineConfig } from "@niwaterm/config";
import { branch } from "./parts.tsx";

export default defineConfig({
  statusBar: {
    right: [{ render: branch }],
  },
  keybindings: (niwa) => {
    niwa.keybind("o", async () => {
      const name = await niwa.ui.select(["lazygit", "htop"], { prompt: "開くコマンド" });
      if (name) niwa.popup.open({ command: name });
    });
  },
});
```

この例では、ステータスバーの右にブランチ名をアイコン付きで出し、`main`ブランチなら赤いバッジも付ける。prefix + `o`を押すと選択肢が開き、選んだコマンドをポップアップで実行する。

コンポーネントは`@niwaterm/config`からimportする。名前と見た目の指定（`tone`・`variant`・`size`）は、[shadcn/ui](https://ui.shadcn.com/)に合わせている。色はテーマの配色から作られるので、[テーマ](/niwaterm/appearance/)を変えても見た目がそろう。使えるコンポーネントは[コンポーネントの一覧](/niwaterm/ui-components/reference/)にある。

## 書き方

### JSXで書く

`.tsx`のファイルに書くと、`<Row>`や`<Text>`のようにJSXで組み立てられる。`niwaterm.config.ts`は`.ts`のままにして、`.tsx`に書いた関数をimportして使う。

`niwa init`で作った`tsconfig.json`があれば、エディタでもJSXの型チェックと補完が使える。書けるのは`@niwaterm/config`のコンポーネントと、それを返す関数だけ。`<div>`のようなHTMLのタグは書けない。

関数でまとめておくと、自分のコンポーネントとして使い回せる。

```tsx
import { Icon, Row, Text } from "@niwaterm/config";

function Labeled(props: { icon: string; children: string }) {
  return (
    <Row gap={1}>
      <Icon name={props.icon} />
      <Text>{props.children}</Text>
    </Row>
  );
}

export const clock = () => <Labeled icon="clock">{new Date().toLocaleTimeString()}</Labeled>;
```

### 関数で書く

`.ts`のファイルでは、コンポーネントを関数として呼ぶ。1つ目の引数にprops、2つ目以降に中身を渡す。propsがいらなければ省略してよい。

```ts
import { ui } from "@niwaterm/config";

const part = ui.Row({ gap: 1 }, ui.Icon("git-branch"), ui.Text({ bold: true }, "main"));
```

`ui.Row`のように`ui`から呼んでも、`Row`をimportして呼んでも同じ。

## ステータスバー・ツールバー・ホバーボタンに出す

次の場所では、文字の代わりにコンポーネントを出せる。

- [ステータスバー](/niwaterm/status-bar/)の`render`は、文字列の代わりにコンポーネントを返してよい
- [サイドバーのツールバー](/niwaterm/sidebar-toolbar/)は、`render`でコンポーネントを返すか、`content`に書く
- [ホバーボタン](/niwaterm/hover-buttons/)は、`items`が返すボタンの`content`に書く

```ts
hoverButtons: [
  {
    position: "top-right",
    items: (tab, niwa) => [
      {
        label: "lazygit",
        content: ui.Row({ gap: 1 }, ui.Icon("git-branch"), ui.Text("lazygit")),
        run: () => niwa.popup.open({ command: "lazygit", cwd: tab.cwd }),
      },
    ],
  },
],
```

`content`を書いたときも、`label`は`niwa tab hover list`の一覧やツールチップに使われる。

これらの場所で使えるのは、表示とボタンのコンポーネント（Text・Icon・Badge・Row・Button・Menuなど）。入力欄（Input・Selectなど）や入れ物（Card・Tabsなど）は、[ダイアログ](#ダイアログを組むniwauidialogsheet)の中でだけ使える。

### 押したときの処理を書く

`Button`の`onClick`や、`Menu`の項目の`onSelect`に、押したときの処理を書く。

```tsx
import { Icon, Menu, type Niwa, Row, Text } from "@niwaterm/config";

export function gitMenu(ctx: { cwd?: string }, niwa: Niwa) {
  return (
    <Menu
      items={[
        {
          label: "lazygit",
          icon: "git-branch",
          onSelect: () => niwa.popup.open({ command: "lazygit", cwd: ctx.cwd }),
        },
        "separator",
        {
          label: "git pull",
          icon: "download",
          onSelect: () => niwa.shell.run("git pull", { cwd: ctx.cwd }),
        },
      ]}
    >
      <Row gap={1}>
        <Icon name="git-branch" />
        <Text>git</Text>
      </Row>
    </Menu>
  );
}
```

`Menu`は、中身（この例ではアイコンと「git」の文字）を押すとメニューを開く。ステータスバーでは上へ、ほかの場所では下へ開く。

## 選択肢や入力欄を出す（niwa.ui.select・input・confirm・toast）

キーバインドの関数などから、決まった形のダイアログを出せる。選ぶか閉じるまで待ち、答えを返す。閉じると入力はターミナルへ戻る。

```ts
niwa.keybind("n", async () => {
  const name = await niwa.ui.input({ prompt: "Boardの名前", placeholder: "feature-x" });
  if (!name) return;
  const ok = await niwa.ui.confirm({ title: `「${name}」を作りますか？`, confirmLabel: "作る" });
  if (!ok) return;
  await niwa.board.create();
  niwa.ui.toast({ title: "Boardを作りました", tone: "success" });
});
```

| API                            | 動作                                                                                                                                                             |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `niwa.ui.select(items, opts?)` | `items`から1つ選ばせ、選んだものを返す。文字を打つと絞り込める。閉じたら`null`。`opts`は`{ prompt?, format?, placeholder? }`で、`format`は項目を表示名にする関数 |
| `niwa.ui.input(opts?)`         | 1行の文字を打たせ、Enterで確定した文字を返す。閉じたら`null`。`opts`は`{ prompt?, description?, default?, placeholder? }`                                        |
| `niwa.ui.confirm(opts)`        | 実行してよいかを聞き、実行なら`true`、キャンセルなら`false`を返す。`y`・`n`でも答えられる。`opts`は`{ title, body?, tone?, confirmLabel? }`                      |
| `niwa.ui.toast(opts)`          | 画面の右下に短い知らせを出す。`opts`は`{ title, body?, tone?, duration? }`。`duration`はミリ秒で、デフォルトは4000                                               |

`select`の`items`には、文字列以外も渡せる。`format`で表示名を決めると、選んだときはその値がそのまま返る。

```ts
const target = await niwa.ui.select(niwa.workspace.list(), {
  prompt: "移るワークスペース",
  format: (w) => w.name ?? w.id,
});
if (target) niwa.workspace.switch(target.id);
```

`confirm`の`tone`を`"destructive"`にすると、取り返しのつかない操作として赤い実行ボタンで出る。

`toast`はniwatermの画面の中にだけ出る。niwatermがほかのウィンドウの後ろにあるときにも気付かせたいなら、デスクトップ通知の`niwa.notify`を使う。

## ダイアログを組む（niwa.ui.dialog・sheet）

入力欄やチェックボックスを並べたダイアログを、自分で組める。`niwa.ui.dialog`に`Dialog`を渡すと画面の中央に、`niwa.ui.sheet`に`Sheet`を渡すと画面の端から出る。

```tsx
// new-board.tsx
import { Checkbox, Dialog, Field, Input, type Niwa, Select } from "@niwaterm/config";

export async function newBoard(niwa: Niwa) {
  const dialog = niwa.ui.dialog(
    <Dialog title="Boardを作る" actions={[{ id: "create", label: "作る" }, { id: "cancel" }]}>
      <Field label="名前">
        <Input name="name" placeholder="feature-x" />
      </Field>
      <Field label="種類">
        <Select
          name="kind"
          defaultValue="feature"
          options={[
            { value: "feature", label: "機能" },
            { value: "fix", label: "修正" },
          ]}
        />
      </Field>
      <Checkbox name="worktree" defaultChecked>
        ワークツリーも作る
      </Checkbox>
    </Dialog>,
  );
  const result = await dialog.result;
  if (result?.action !== "create") return;
  // result.values は { name: "…", kind: "feature", worktree: true } の形
  niwa.ui.toast({ title: `${result.values["kind"]}/${result.values["name"]}` });
}
```

- `actions`に書いたボタンが、ダイアログの下に左から並ぶ。押すとダイアログが閉じ、`result`の`action`にそのボタンの`id`が入る。先頭のボタンが目立つ色になる。`id`が`"cancel"`のボタンは「キャンセル」と表示される
- `name`を付けた入力欄の値が、閉じたときに`result`の`values`へまとめて入る
- 1行の入力欄でEnterを押すと、`"cancel"`以外の先頭のボタンを押したことになる
- `Escape`を押すか外側をクリックして閉じると、`result`は`null`になる
- `actions`を書かないと、「閉じる」ボタンだけが出る

`niwa.ui.dialog`は、開いたダイアログを操作するためのものを返す。

| 項目             | 内容                                                                            |
| ---------------- | ------------------------------------------------------------------------------- |
| `result`         | 閉じたら決まる`Promise`。ボタンで閉じたら`{ action, values }`、それ以外は`null` |
| `update(dialog)` | 中身を差し替える。打ち込んだ値は、同じ`name`の入力欄が残っていれば引き継がれる  |
| `close()`        | 閉じる。`result`は`null`になる                                                  |

### 入力に合わせて中身を変える

2つ目の引数の`onChange`は、入力欄の値が変わるたびに呼ばれる。`update`と組み合わせると、打った内容に合わせてエラーを出したり、選択肢を変えたりできる。

```tsx
import { Dialog, Field, Input, type Niwa, type UiFormValues } from "@niwaterm/config";

const form = (values: UiFormValues) => {
  const name = String(values["name"] ?? "");
  return (
    <Dialog title="ブランチを作る" actions={[{ id: "ok", label: "作る" }, { id: "cancel" }]}>
      <Field label="名前" error={name.includes(" ") ? "空白は使えません" : undefined}>
        <Input name="name" />
      </Field>
    </Dialog>
  );
};

export async function newBranch(niwa: Niwa) {
  const dialog = niwa.ui.dialog(form({}), {
    onChange: (values) => dialog.update(form(values)),
  });
  const result = await dialog.result;
  // ...
}
```

`onChange`の1つ目の引数はすべての入力欄の値、2つ目は変わった入力欄の`name`。

### 端から出す（Sheet）

`niwa.ui.sheet`は、`Sheet`を画面の端から出す。`side`で`"left"`・`"right"`（デフォルト）・`"top"`・`"bottom"`から出す辺を選ぶ。使い方は`niwa.ui.dialog`と同じ。設定の一覧や長い説明のように、縦に長い中身を出すときに向いている。

```tsx
niwa.ui.sheet(
  <Sheet title="ブランチ" side="right">
    <Table
      columns={[
        { key: "name", label: "名前" },
        { key: "ahead", label: "先行", align: "end" },
      ]}
      rows={[
        { name: "main", ahead: 0 },
        { name: "feature/ui", ahead: 12 },
      ]}
    />
  </Sheet>,
);
```

## 見た目を変える

まずは`tone`・`variant`・`size`で見た目を選ぶ。

- `tone` — 色の役割。`"default"`・`"muted"`・`"primary"`・`"info"`・`"success"`・`"warning"`・`"destructive"`
- `variant` — Badge・Buttonの塗り方。`"solid"`（塗りつぶし）・`"soft"`（薄い塗り）・`"outline"`（枠線）。Buttonには`"ghost"`（マウスを乗せたときだけ背景）もある
- `size` — `"xs"`・`"sm"`・`"md"`。省略すると、置いた場所に合った大きさになる

それでも足りないときは、`class`に[Tailwind CSS](https://tailwindcss.com/)のクラスを書く。色は`bg-primary`・`text-muted-foreground`・`border-border`のように、テーマの色の名前で指す。

```tsx
<Text class="px-1 rounded-sm bg-warning text-background">注意</Text>
```

**`class`に書いたクラスを間違えても、エラーや警告は出ずに無視される。** 見た目が変わらないときは、クラスの綴りを確かめる。

## htmlで書いた表示

ステータスバー・ツールバー・ホバーボタンの`html`は、次のタグだけを読み取って表示する。

- `<b>`・`<strong>` — 太字
- `<i>`・`<em>` — 斜体
- `<code>` — 等幅の文字
- `<small>` — 小さい文字
- `<kbd>` — キーの表記
- `<br>` — 改行

ほかのタグは外して、中の文字だけを出す。`class`・`style`のような属性は読まない。`<style>`・`<script>`は中身ごと出さない。

`statusBar.css`・`sidebar.toolbar.css`・ホバーボタンの`css`は使われない。色や形を変えたいときは、`html`の代わりにコンポーネントで書き、`tone`や`class`で見た目を決める。
