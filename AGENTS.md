# niwaterm

ターミナル・マルチプレクサ・ワークスペース統合デスクトップアプリ。
Electrobun + libghostty-vt (bun:ffi) + 自前描画(webview) 構成。

- コンセプト: docs/planning/mvp.md
- 進行計画: .rrmap/
- 意思決定記録: docs/adr/
- ビルド・実行手順（macOS/Windowsのプラットフォーム差分）: docs/build/
- 既知の問題・ハマりどころの記録: docs/known-issues/（何かに詰まったら先にここをgrepする）
- ユーザー向けドキュメント（CLI・設定ファイルの使い方）: website/src/content/docs/（ドキュメントサイトのページ。`niwa docs list`/`show`でも読める）
- コード内コメントの書き方: .agents/rules/code-comments.md（タスク番号・経緯を書かない。コメントを書く前に必読）
- UIの見た目の書き方: .agents/rules/ui-styling.md（部品・色・寸法の選び方と正本の場所。src/mainview/のUIを触る前に必読）

## AIエージェント共通の開発環境

- 開発ルールの正本は `AGENTS.md`。`CLAUDE.md` はこのファイルへのシンボリックリンク。
- 共通スキルは `.agents/skills/`、共通ルールは `.agents/rules/` で管理する。`.claude/skills`・`.claude/rules` はそれぞれ正本へのシンボリックリンク。
- リポジトリ直下の`skills/`は利用者のAIエージェントへ配るスキル（`npx skills add eetann/niwaterm`等が拾う）。`.agents/skills/`の開発用スキルが配布対象に混ざらないよう、frontmatterに`metadata.internal: true`を付ける（スキルを足すときも同じ）
- スキルを自動検出しないエージェントも、作業に応じて `.agents/skills/*/SKILL.md` を読む。ドキュメント編集は `doc-writer`（ドキュメントサイトのページの中身は `user-doc-writer`）、アプリのCLI操作は `niwaterm-cli`、Windows実機のGUI確認は `windows-gui-testing` を参照する。
- ソースコードを編集したら `bun run lint` と `bun run format:check` を実行し、変更に応じたテストを行う。`.claude/hooks/` の自動整形はClaude専用のため、他のエージェントでは必要に応じて変更ファイルを整形する。
- CodexのFull Access設定は `.codex/config.toml` に置く。プロジェクト設定は信頼済みのリポジトリでのみ読み込まれ、起動オプションや管理者側の制約が優先される。

## セットアップ・コマンド

- `mise run start` — 現在のブランチに応じてniwatermをdevモードで起動する（`main`ならniwaterm-daily、それ以外ならniwaterm-wip）。WSLならWindows実機へ同期、Macならローカルで起動する（GUIアプリなのでbackgroundで実行する）
  - **niwaterm-wip（作業・動作確認対象）とniwaterm-daily（ユーザーの常用インスタンス。動作確認では絶対に触らない）を混同しないこと**
  - wip/dailyの同時起動の制約・停止・daily側への取り込み手順の詳細: docs/build/windows-build.md
- `mise run cli:link` — 現在のワークツリーのniwaterm CLIをリンクする。**`main`（daily側）なら`niwa`、それ以外（devワークツリー＝wip）なら`niwa-dev`**という別名になる
  - **wipの動作確認では必ず`niwa-dev`を使う**。`niwa`はdaily側のソースを指すため、devブランチでCLIを直しても反映されない（`bun link`はパッケージ名が同じで`niwa`を奪い合うので、別名のラッパーで棲み分けている）
  - `niwa-dev`の接続先は常にniwaterm-wip（dailyのタブ内から叩いても、注入されたdaily宛ての変数をラッパーが外す）
- `mise run build:native` — Cシム（src/native/shim.c）・PTYの制御端末ラッパー（src/native/ptyexec.c、macOS専用）・通知ヘルパー（src/native/macnotify.m、macOS専用）・ウィンドウ透過ヘルパー（src/native/winwindow.c、Windows専用）・ConPTYの中継exe（src/native/conptyrelay.c、Windows専用）を現在の環境向けにビルド（macOSはローカル向け、WSLはWindows向けクロスビルド）。Windows向けでは同梱する新しいConPTY（conpty.dll＋OpenConsole.exe）もNuGetから取得する（ADR 0009）
- `mise run build:vendor:mac` / `mise run build:vendor:win` — libghostty-vt本体をビルド（vendor更新時のみ。詳細: docs/build/macos-build.md、docs/build/windows-build.md）
  - **`-Doptimize=ReleaseFast`必須**。Debugビルドはスクロール1行あたり約700µsかかり、PTY読み取りのイベントループごと止まる（docs/known-issues/libghostty-vt-debug-build-makes-scrolling-slow.md）
- `bun run lint` / `bun run lint:fix` — oxlintによる静的解析（チェックのみ / 自動修正あり）。tsrs（Rust製のTypeScript型チェッカー）による型チェックも兼ねる（`.oxlintrc.json`の`options.typeCheck`）。テストは型を見ないので、型エラーはここでしか検出されない
- `bun run format` / `bun run format:check` — oxfmtによるフォーマット（書き込みあり / チェックのみ）
- `mise run e2e [ファイル名の一部]` — ビルド済みのwipを使い捨ての設定・状態ディレクトリで起動し、`niwa` CLIだけで操作するE2Eテスト（e2e/）を流す。ビルドはしない。WSLならWindows側で実行する。起動中のwip・dailyには干渉しない（詳細: docs/build/e2e-testing.md）
- `mise run nsh:start` / `nsh:stop` / `nsh:package` / `nsh:test` / `nsh:lint` — 移行中のnsh版（apps/desktop/）の起動・停止・パッケージ・テスト・Rustのclippy一式。Rustを編集したら`nsh:lint`も流す。WSLで`apps/`の型チェックが通らないときは`nsh:pull-types`。必要なツール・wip/dailyの棲み分け・nshの上げ方: docs/build/nsh-build.md
- `mise run test:mods` — contrib/配下のClaude Codeのmod（`*/mod`）を`claude plugin validate`で検証し、`claude plugin test`でテストを流す。テストはmodの`tests/*.test.tsx`（`bun test`には拾わせない。bunfig.toml）
- `bun run storybook` — src/mainview/react/のコンポーネントを状態別に確認するStorybookを起動する。ストーリーはコンポーネントの隣に`*.stories.tsx`で置く（詳細: docs/build/storybook.md）
- `mise run docs:dev` / `mise run docs:build` — ユーザー向けドキュメントサイト（website/、Astro Starlight）の開発サーバー起動 / 静的ビルド。依存はwebsite/側で別に持つ。配色・書体はdocs/brand/brand-guide.mdに従う
- `vendor/libghostty/` はgitignore。再現手順・vendorの更新が必要かの見分け方: docs/build/macos-build.md（**Zig 0.17.0以上が必要**。使うghosttyのタグとZigのバージョンは`mise.toml`の`[vars]`）

## アーキテクチャ

```
PTY(Bun.Terminal) → libghostty-vt(bun:ffi) → formatter(HTML) → RPC → webview表示
キー入力: webview keydown → RPC(input) → PTY
```

- src/core/ — Bun・Node・Electrobun・DOMに依存しないロジック（Workspace・Board・Tile・Tabのモデル、設定の解決、CLIへの応答の組み立てなど）。PTY・ファイル・クリップボード・OSの種別（`platform`）などは引数で受け取る。依存が混ざると`bun run lint`が落ちる（`.oxlintrc.json`の`no-restricted-imports`と`tsconfig.core.json`）。テストは`bun:test`ではなく`src/core/testing.ts`からimportする
- src/bun/ghostty.ts — libghostty-vtのFFIラッパー（createGhosttyTerminalファクトリ関数）
- src/bun/pty.ts — Bun.Terminal（Bun 1.3.5+）ベースのPTY（createPtyファクトリ関数）
- src/bun/terminal-session.ts — PTY+GhosttyTerminalを束ねる薄い層。index.tsはこれ経由でのみターミナルを扱う
- src/bun/index.ts — メインプロセス。RPCスキーマ(NiwaRPC)もここ
- src/bun/ipc-server.ts — CLI(`niwa`コマンド)からの接続を受け付けるunix socket IPCサーバー（`Bun.serve({unix, fetch})`、createIpcServerファクトリ関数）。リクエストの処理はsrc/core/ipc-handler.tsが持つ。ソケットパスはアプリ名(APP_VARIANT)別に分かれ、macOSが`~/Library/Application Support/<APP_VARIANT>/niwaterm.sock`、Windowsが`%APPDATA%\<APP_VARIANT>\niwaterm.sock`（src/bun/app-paths.tsで解決）。**APP_VARIANTはappフォルダ名(`niwaterm-wip-dev`)ではなくelectrobun.config.tsのapp.nameそのもの(`niwaterm-wip`/`niwaterm-daily`)で、"-dev"は付かない**。このパス解決はpackages/cli/src/ipc-client.tsとnsh版のapps/desktop/ext/niwaterm-native/src/paths.rsに**意図的に重複**しているので、変更時は全部揃えること
- packages/cli（`@niwaterm/cli`） — `niwa` CLI本体。gunshiのsubCommands構成（詳細: website/src/content/docs/cli.md、CLIからも`niwa docs show cli`で参照可能。AIエージェント向け操作ガイドは.agents/skills/niwaterm-cli/SKILL.md、利用者へ配るスキルはskills/niwaterm/SKILL.md）。コマンドの命名規則は.agents/rules/cli-command-naming.md参照（コマンド追加・変更時は必読）
- src/mainview/ — webview側（描画・キー入力・セル計測）
- libghostty-vt APIリファレンス: https://libghostty.tip.ghostty.org/ （APIは未安定。ヘッダは vendor/libghostty/include/ghostty/vt/）

## Electrobunのハマりどころ

- **アプリコードはBun Workerで実行される**。ネイティブモジュールはWorker内でコールバックが無言で発火しないことがあるため、採用前に動作確認する
- **キーボード入力には明示的なフォーカスが必要**（ウィンドウのフォアグラウンド化とwebview内DOM要素への`focus()`は別物）
- electrobun.config.ts の `copy` の出力先は `Resources/app/` 基準の相対パス
- bundlerは依存の `__dirname` をリポジトリ絶対パス（node_modules内）に焼き込む。実行時のファイル解決に注意
- devアプリのプロセス名は "bun"（osascriptでの操作時）。停止は `pkill -f 'niwaterm-wip-dev.app'`。他の自作Electrobunアプリも同時に動いていると同名"bun"プロセスが複数存在し、さらに1プロセスが名前なしヘルパーウィンドウ＋本体ウィンドウの複数を持つことがある。正確な絞り込み方はmacos-gui-testingスキル参照

## プラットフォーム対応

macOSとWindows（x64）に対応する。`browser screenshot`のみBun本体側の既知issueでWindowsでは動作しない。
OS差分（ネイティブ成果物の配置、DLL依存解決順、キーバインドテーブル等）の詳細は
docs/build/windows-build.md、既知の不具合は docs/known-issues/ 参照。

- **PTYを経由しない`Bun.spawn`には必ず`windowsHide: true`を付ける**。付け忘れるとWindowsで子プロセスにコンソールウィンドウが割り当てられ、一瞬ウィンドウが開いてniwatermがフォーカスを失う（docs/known-issues/windows-spawn-console-window-steals-focus.md）

## bun:ffiのハマりどころ

- **構造体の値渡し非対応**。値渡しAPI（ghostty_formatter_terminal_new等）はsrc/native/shim.cでスカラー引数に展開する。値渡しAPIが増えたらシムに追加
- **引数10個以上の関数は正しく呼べない**（9個まで。10個目以降がゴミ値になり、ポインタ引数ならセグフォで落ちる。同梱Bun 1.4.4ではmacOS・Windowsとも解消済みだが、テストやCLIは手元の古いBunで動くことがあるので9個以下を守る）。項目が多いAPIはint32を並べた構造体をポインタ1つで渡す（`niwa_dump_selection`がこの形）。詳細: docs/known-issues/bun-ffi-breaks-with-ten-or-more-args.md
- コールバックはJSCallbackで渡せる（ghostty_terminal_setのWRITE_PTYで使用中）
- libghostty-vtのAPIは未安定でシンボルが消えることがある。dlopen時に存在しないシンボルを要求すると
  起動時に落ちるため、vendor更新後は`nm -D --defined-only`でエクスポートを確認する

## 既知の未対応（roadmap参照）

- 描画後のHTMLはsrc/mainview/index.ts fixGlyphsで補正している。全角文字やZWJ連結の絵文字は `<span class="wide">` ラップで2セル幅を強制（セルの区切りはsrc/core/wide-char.tsのsplitCellsがlibghostty-vtのグラフェムクラスタモードに合わせて決める）、罫線・ブロック文字は `<span class="cell-glyph">` ラップ＋transformで行の高さいっぱいへ引き伸ばす（フォントのグリフのままだと行間の分だけ上下に隙間ができるため。判定と変換の計算はsrc/mainview/cell-glyph.ts）
- 描画中（連続出力中）のinnerHTML置換でマウス選択が消える（アイドル時の選択コピーは動く）
