# niwaterm-terminal-pane

ターミナル1枚を描く [nsh](https://nsh.dev) の部品。描画・IME・キーとマウスの入力・選択・スクロールを受け持つ。
niwatermのサーバーやタブには依存しない。使う側の最小の例は`examples/terminal-pane/`。

## 別のリポジトリから使う

アプリのRust拡張の`Cargo.toml`で、gitの依存として参照する。

```toml
niwaterm-terminal-pane = { git = "https://github.com/eetann/niwaterm", rev = "<コミットID>" }
nsh-core = "=0.10.1"
```

nshはこのクレートと同じ版に固定する（`Cargo.toml`の`nsh-core`と、アプリの`nsh.json`の`nsh`）。版が違うと、
部品の型がアプリ側の型と別物になる。

PTYと端末の芯（`niwaterm-term`）は`niwaterm_terminal_pane::term`から使う。

## libghostty-vt

端末のエミュレータは実行時に読み込むので、アプリ側で用意する（ビルド手順はniwatermのdocs/build/、
使うghosttyのタグは`mise.toml`の`ghostty_ref`）。

- 開発中: 置いたディレクトリを環境変数`NIWATERM_LIBGHOSTTY_VT_DIR`で指定する
- 配布するパッケージ: 実行ファイルの隣（macOSは`.app`の`Contents/Frameworks`）に置く
