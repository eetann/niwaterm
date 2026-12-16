# UIの見た目を書くときのルール

`apps/desktop/`でUIの見た目に触れるとき（`*.tsx`のTailwindのクラス、テーマの定義）のルール。
対象読者はAIエージェント・人間問わず、このリポジトリのUIを書く全員。

ここには**どれを選ぶかの判断基準と、正本の場所だけ**を置く。トークンや部品の一覧は
書き写さない（正本を直したときにここだけ古くなるため）。迷ったら下の正本を開いて確かめる。

## 正本の場所

| 知りたいこと | 見る場所 |
| --- | --- |
| 使える色のトークンと、`appearance`からの派生の式 | `apps/desktop/theme/app-theme.ts` |
| トークンの宣言（shadcn/uiの名前に無い役割色） | `apps/desktop/nsh.json`の`theme` |
| 使える部品 | nsh-base（`nsh/base`）。型は`apps/desktop/.nsh/types/nsh/base.d.ts` |
| niwatermで作った部品 | `apps/desktop/ui/`・`apps/desktop/layout/` |
| nshへ移った理由（React・shadcn/uiを使わない理由） | docs/adr/0010-move-app-from-electrobun-to-nsh.md |

`docs/brand/brand-guide.md`（枯山水/苔庭の配色、影・角丸を使わない方針）は**アプリの外側**
（ドキュメントサイト・README・告知画像）向けの決まりで、アプリ内のUIには適用しない。
アプリ内の配色はユーザーのテーマ設定に追従させるものなので、ブランドの色を持ち込まない。

## UIはnshのTSXで書く

UIはDOMではなくnshのTSX（`View`・`Text`など）とTailwindのクラスで書く。React・shadcn/uiは使えない。
ターミナルの描画のように性能が効く部分は、Rust拡張（`apps/desktop/ext/niwaterm-native/`）に置く。

## 部品はnsh-base→自作の順で探す

1. nsh-base（`nsh/base`）に使える部品があればそれを使う
2. `apps/desktop/ui/`に既に作ったものがあればそれを使う
3. どちらにも無いときだけ自作する

## 色はテーマトークンだけを使う

`bg-background`・`text-muted-foreground`・`text-warning`・`border-border`のように、テーマのトークンのクラスだけを使う。
トークンはshadcn/uiの名前（`background`・`foreground`・`primary`・`muted`・`border`・`sidebar`等）に、
役割色の`warning`・`success`・`info`を足したもの。

配色は起動中に`setTheme`で`appearance`から作り直すので、クラスで`bg-primary`のように指せば設定のホットリロードにも追従する。
以下は書かない。ユーザーのテーマ設定（`appearance`）に追従しなくなるため。

- Tailwindのパレット（`text-red-500`・`bg-zinc-800`）
- hex・rgbの直書き

既存のトークンで表せない役割が要るときは、使う側で色を作らずに`app-theme.ts`（派生の式）と
`nsh.json`の`theme`（宣言）の両方へトークンを足す。
状態を表す色（警告・成功・進行中）は`warning`/`success`/`info`、破壊的な操作は`destructive`を使う。

## 寸法も任意値を使わずスケールに寄せる

角丸・影・文字サイズはTailwindの既定のスケール（`rounded-sm`・`shadow-md`・`text-xs`など）から選ぶ。
`text-[10px]`・`p-[7px]`のような任意値は書かない。1つでも残すと前例として真似され、値がばらけていくため。

## アイコン

- アイコンはlucideだけを使う。`×`・`▶`のような文字や絵文字をアイコン代わりにしない
- nshはSVGを表示できないので、lucideのアイコンはパスにしたもの（`apps/desktop/ui/lucide-icons.generated.ts`）を
  `apps/desktop/ui/icons.tsx`で描く。`lucide-react`を上げたら`bun scripts/generate-lucide-icons.ts`で作り直す
- 設定ファイルから文字列で受け取るアイコン名も`icons.tsx`の`lucideIcon`で引く

## 閉じたらフォーカスをターミナルへ返す

ダイアログ・メニュー・ポップオーバーを閉じた後にフォーカスが開く前のボタンなどへ残ると、ターミナルへ打てなくなる。
閉じたら、フォーカス中のタイルの`TerminalPane`へ`focus`を渡して入力欄へフォーカスを戻す（または次に操作させたい欄へ移す）。

## 作ったら確かめる

- 構造はnshのヘッドレステスト（`nsh test`、`mise run test`に含まれる）で確かめる
- 見た目は実機（`mise run start`で起動するniwaterm-wip）で見る
- 色を触ったら、明るい地のテーマ（Gruvbox Light・Solarized Light）でも確かめる。暗い地でしか見ていないと、
  明るい地で文字や枠が消える崩れを見落とす
