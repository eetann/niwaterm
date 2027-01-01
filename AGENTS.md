# niwaterm

ターミナル・マルチプレクサ・ワークスペース統合デスクトップアプリ。
Native Shell（nsh、TSX＋Rust拡張）+ libghostty-vt 構成（ADR 0010）。

- コンセプト: docs/planning/mvp.md
- 進行計画・タスク: GitHub Issues（進め方は`issue-workflow`スキル）
- 意思決定記録: docs/adr/
- ビルド・実行手順（macOS/Windowsのプラットフォーム差分）: docs/build/
- 既知の問題・ハマりどころの記録: docs/known-issues/（何かに詰まったら先にここをgrepする）
- ユーザー向けドキュメント（CLI・設定ファイルの使い方）: apps/website/src/content/docs/（ドキュメントサイトのページ。`niwa docs list`/`show`でも読める）
- コード内コメントの書き方: .agents/rules/code-comments.md（タスク番号・経緯を書かない。コメントを書く前に必読）
- UIの見た目の書き方: .agents/rules/ui-styling.md（部品・色・寸法の選び方と正本の場所。apps/desktop/のUIを触る前に必読）

## AIエージェント共通の開発環境

- 開発ルールの正本は `AGENTS.md`。`CLAUDE.md` はこのファイルへのシンボリックリンク。
- 共通スキルは `.agents/skills/`、共通ルールは `.agents/rules/` で管理する。`.claude/skills`・`.claude/rules` はそれぞれ正本へのシンボリックリンク。
- リポジトリ直下の`skills/`は利用者のAIエージェントへ配るスキル（`npx skills add eetann/niwaterm`等が拾う）。`.agents/skills/`の開発用スキルが配布対象に混ざらないよう、frontmatterに`metadata.internal: true`を付ける（スキルを足すときも同じ）
- スキルを自動検出しないエージェントも、作業に応じて `.agents/skills/*/SKILL.md` を読む。ドキュメント編集は `doc-writer`（ドキュメントサイトのページの中身は `user-doc-writer`）、アプリのCLI操作は `niwaterm-cli`、Windows実機のGUI確認は `windows-gui-testing` を参照する。
- ソースコードを編集したら `bun run lint` と `bun run format:check` を実行し、変更に応じたテストを行う。`.claude/hooks/` の自動整形はClaude専用のため、他のエージェントでは必要に応じて変更ファイルを整形する。
- CodexのFull Access設定は `.codex/config.toml` に置く。プロジェクト設定は信頼済みのリポジトリでのみ読み込まれ、起動オプションや管理者側の制約が優先される。

## ブランチと検証

開発の変更は`dev`に取り込む。`main`はリリースした版に合わせておく。`main`へ入れるとドキュメントサイトが公開されるので、頼まれたときだけ`dev`から移す。

取り込む前に、次をこの順に通す。

```bash
bun run lint && bun run format:check && bun test
```

変えた場所に応じて、次も通す。実行できない環境では取り込まず、何が残っているかをIssueに書く。

- Rust・`apps/desktop/`: `mise run lint:rust`と`mise run test --no-e2e`（macOSかWindowsのビルド環境とvendorが要る）
- `apps/website/`: `mise run docs:build`

## セットアップ・コマンド

- `mise run start` / `stop` — 現在のブランチに応じてniwatermを開発モード（`nsh run`）で起動する（`main`ならniwaterm-daily、それ以外ならniwaterm-wip）。WSLならWindows実機へ同期してバックグラウンド起動し、`stop`で止める。Macならローカルでフォアグラウンド起動する（エージェントから起動するときはbackgroundで実行する）
  - **niwaterm-wip（作業・動作確認対象）とniwaterm-daily（ユーザーの常用インスタンス。動作確認では絶対に触らない）を混同しないこと**
  - 必要なツール・wip/dailyの棲み分け・dailyのパッケージの作り方・nshの上げ方: docs/build/nsh-build.md。WSLからWindows実機を使う準備: docs/build/windows-build.md
- `mise run package` — リリースパッケージを作る（`apps/desktop/.nsh/out/`）。E2Eはこのwipのパッケージを起動する
- `mise run test [ファイル名の一部]` — `bun test`・`nsh test`（`cargo test`込み）・E2Eをまとめて流す。`--no-e2e`でE2Eを飛ばす
- `mise run lint:rust` — Rust拡張（apps/desktop/ext/）・端末の芯（packages/term/）・設定VM（packages/config-vm/）・プロトコル（packages/protocol/rust/）・サーバー（apps/server/）の`cargo fmt --check`・`cargo clippy`。Rustを編集したら流す。WSLで`apps/`の型チェックが通らないときは`mise run win:pull-types`
- `mise run cli:link` — 現在のワークツリーのniwaterm CLIをリンクする。**`main`（daily側）なら`niwa`、それ以外（devワークツリー＝wip）なら`niwa-dev`**という別名になる
  - **wipの動作確認では必ず`niwa-dev`を使う**。`niwa`はdaily側のソースを指すため、devブランチでCLIを直しても反映されない（`bun link`はパッケージ名が同じで`niwa`を奪い合うので、別名のラッパーで棲み分けている）
  - `niwa-dev`の接続先は常にniwaterm-wip（dailyのタブ内から叩いても、注入されたdaily宛ての変数をラッパーが外す）
- `mise run fetch:conpty` — Windows向けに同梱する新しいConPTY（conpty.dll＋OpenConsole.exe）をNuGetから取得する（ADR 0009）
- `mise run build:vendor:mac` / `mise run build:vendor:win` — libghostty-vt本体をビルド（vendor更新時のみ。詳細: docs/build/macos-build.md、docs/build/windows-build.md）
  - **`-Doptimize=ReleaseFast`必須**。Debugビルドはスクロール1行あたり約700µsかかり、PTY読み取りごと止まる（docs/known-issues/libghostty-vt-debug-build-makes-scrolling-slow.md）
- `bun run lint` / `bun run lint:fix` — oxlintによる静的解析（チェックのみ / 自動修正あり）。tsrs（Rust製のTypeScript型チェッカー）による型チェックも兼ねる（`.oxlintrc.json`の`options.typeCheck`）。テストは型を見ないので、型エラーはここでしか検出されない
- `bun run format` / `bun run format:check` — oxfmtによるフォーマット（書き込みあり / チェックのみ）
- `mise run e2e [ファイル名の一部]` — wipのパッケージを使い捨ての設定・状態ディレクトリで起動し、`niwa` CLIだけで操作するE2Eテスト（e2e/）を流す。ビルドはしない。WSLならWindows側で実行する。起動中のwip・dailyには干渉しない（詳細: docs/build/e2e-testing.md）
- `mise run test:mods` — contrib/配下のClaude Codeのmod（`*/mod`）を`claude plugin validate`で検証し、`claude plugin test`でテストを流す。テストはmodの`tests/*.test.tsx`（`bun test`には拾わせない。bunfig.toml）
- `mise run docs:dev` / `mise run docs:build` — ユーザー向けドキュメントサイト（apps/website/、Astro Starlight）の開発サーバー起動 / 静的ビルド。依存はapps/website/側で別に持つ。配色・書体はdocs/brand/brand-guide.mdに従う
- `mise run docs:screenshots [シーン名の一部]` — ドキュメントサイトのスクリーンショットをWindows実機で撮り直す（WSLから。詳細: docs/build/docs-screenshots.md）
- `mise run check:ime` — ブラウザタブからターミナルへ戻ったときにIMEの候補が打っている端末の位置に出るかをWindows実機で確かめる。入力欄・フォーカス・IMEまわりを変えたら流す（日本語IMEが要る。詳細: docs/build/ime-check.md）
- `vendor/libghostty/` はgitignore。再現手順・vendorの更新が必要かの見分け方: docs/build/macos-build.md（**Zig 0.17.0以上が必要**。使うghosttyのタグとZigのバージョンは`mise.toml`の`[vars]`）

## アーキテクチャ

```
サーバー(apps/server): PTY(packages/term) → libghostty-vt(正本) → 端末のストリーム
GUI(apps/desktop): 端末のストリーム → libghostty-vt(複製) → 画面(Rust拡張のTerminalPane) → nshのウィンドウ
キー入力: nshのキー割り当て(TSX) → Rust拡張(複製の端末モードでバイト列にする) → サーバー → PTY
```

- 実行物（GUI・CLI・ドキュメントサイト）は`apps/`、ライブラリは`packages/`に置く。`contrib/`（利用者へ配る素材）と`skills/`（`npx skills add`が拾う）は直下のまま
- packages/core/ — アプリの実装（nsh・Rust拡張）・Bun・Node・DOMに依存しないロジック（Workspace・Board・Tile・Tabのモデル、設定の解決、CLIへの応答の組み立てなど）。PTY・ファイル・クリップボード・OSの種別（`platform`）などは引数で受け取る。依存が混ざると`bun run lint`が落ちる（`.oxlintrc.json`の`no-restricted-imports`と`tsconfig.core.json`）。テストは`bun:test`ではなく`packages/core/testing.ts`からimportする
- apps/desktop/ — nshのアプリ（GUI）。サーバーのクライアントで、モデルと端末はサーバーが持ち、GUIは届いた状態と端末の複製を描いて操作を送る（ADR 0011・ADR 0012）。TSX（QuickJSで動く）で画面と状態の配線を書き、packages/core/を呼ぶ。テストは`nsh/test`（`nsh test`でしか動かない）
- packages/term/ — 端末の芯のRustクレート（nshに依存しない）。PTY（`pty/`、WindowsはConPTY）・libghostty-vt（`vt/`、使う関数だけ`vt/ffi.rs`へ書き写す）・PTYとエミュレータをつないだ端末セッション（`session.rs`）。選択・コピーモードのような描画側の状態は持たない（ADR 0012）
- packages/terminal-pane/ — ターミナル1枚を描くnshの部品のRustクレート（`TerminalPane`）。描画・IME・キーとマウスの入力・選択と、画面側の状態（`PaneSession`）を持つ。ほかのアプリからも使うので、niwatermのサーバー・タブ・設定に依存させない。使う側の最小の例は`examples/terminal-pane/`（詳細: packages/terminal-pane/README.md）
- packages/config-vm/ — 設定ファイル（`niwaterm.config.ts`）を評価する設定専用のQuickJSのRustクレート（nshに依存しない）。TypeScriptをoxcで変換しながら読み、値はJSONで、関数は`{ $fn: id }`の目印で受け渡す。GUI（Rust拡張）とサーバーの両方が使う
- apps/server/ — GUIから切り離すヘッドレスのサーバー（ADR 0011）。Rustの実行ファイルで、unix socketでクライアントを待ち受け、制御の呼び出しは内蔵QuickJSで動く`js/`（`build.rs`がbunでまとめて埋め込む）が答える。`js/`はpackages/core/のモデル（WindowManager）と永続化を動かし、変化を`model.changed`の知らせで配る。CLIの要求は`ipc.request`でpackages/core/ipc-handler.tsが答え、GUIにしか無い機能（フォント・通知・サイドバー等）は`gui.register`で名乗ったGUIへ`gui.*`の呼び出しで回す（packages/core/gui-features.ts）。設定はGUIと同じ`resolveConfig`で解き、設定の関数が呼ぶ`niwa.*`のうちクリップボード・`niwa.ui`などGUIの機能も同じくGUIへ回す（packages/core/gui-niwa.ts）。端末（PTY＋libghostty-vtの正本）は端末ごとのスレッド（`src/terminal.rs`）が持ち、attachしたクライアントへスナップショットと通し番号付きの出力をチャネルで流す（ADR 0012）。`js/`はBunの外で動くのでBun・Nodeに依存させない（packages/core/と同じ検査）
- packages/protocol/（`@niwaterm/protocol`） — サーバーとクライアントの間のフレーム（長さ・チャネル番号）・制御メッセージ・端末のストリームの型と、制御チャネルの呼び出し（`rpc.ts`、サーバーとクライアントで共用）・クライアントのhello（`client.ts`）。Rustで読み書きする部分（フレーム・端末のストリーム・unix socket）は同じディレクトリの`rust/`（`niwaterm-protocol`クレート、サーバーとGUIのRust拡張が使う）に置いて形を揃え、`test-vectors.json`を両方のテストが読む
- apps/desktop/ext/niwaterm-native/ — Rust拡張。サーバーの端末の複製をJS側へ渡す`TermSession`（`session.rs`。描画はpackages/terminal-pane/の部品）・packages/config-vmをJS側へ渡す`ConfigVm`・`ConfigWatcher`（`config_vm/`）・サーバーへの接続`ServerConnection`（`server_conn.rs`）とサーバーの起動（`server_launch.rs`。GUIは起動時に状態ディレクトリの`server.sock`へ繋ぎ、いなければサーバーを起動する。環境変数`NIWATERM_SERVER_SOCKET`で別のサーバーを指せる）・GUIの見た目の状態（ui-state.json）を扱う
- CLI（`niwa`）もGUIと同じくサーバーへ直接繋ぐクライアントで、helloの後に`ipc.request`で要求を投げる（apps/cli/src/server-connection.ts）。WindowsのサーバーはWSLのCLI向けにTCPブリッジも待ち受け、実ポートを状態ディレクトリの`bridge-port`へ書く（apps/server/src/bridge.rs、GUIが`--bridge`を付けて起動する）。タブのシェルへはサーバーが自分の接続先（`NIWATERM_SOCKET`・`NIWATERM_BRIDGE_PORT`・`NIWATERM_APP_VARIANT`）を渡す。ソケットパスはアプリ名(APP_VARIANT、`niwaterm-wip`/`niwaterm-daily`)別に分かれ、macOSが`~/Library/Application Support/<APP_VARIANT>/server.sock`、Windowsが`%APPDATA%\<APP_VARIANT>\server.sock`（`paths.rs`・`server_launch.rs`で解決）。このパス解決はapps/cli/src/ipc-client.tsに**意図的に重複**しているので、変更時は両方揃えること
- apps/cli（`@niwaterm/cli`） — `niwa` CLI本体（Bunで動く）。gunshiのsubCommands構成（詳細: apps/website/src/content/docs/cli.md、CLIからも`niwa docs show cli`で参照可能。AIエージェント向け操作ガイドは.agents/skills/niwaterm-cli/SKILL.md、利用者へ配るスキルはskills/niwaterm/SKILL.md）。コマンドの命名規則は.agents/rules/cli-command-naming.md参照（コマンド追加・変更時は必読）
- packages/config（`@niwaterm/config`） — 設定ファイル（`niwaterm.config.ts`）の型とヘルパー。設定ファイルはBunではなくRust拡張の設定専用のQuickJSで評価するので、`Bun.spawn`・`node:*`は使えない
- libghostty-vt APIリファレンス: https://libghostty.tip.ghostty.org/ （APIは未安定。ヘッダは vendor/libghostty/include/ghostty/vt/）

## プラットフォーム対応

macOSとWindows（x64）に対応する。`browser screenshot`のみBun本体側の既知issueでWindowsでは動作しない。
OS差分（ネイティブ成果物の配置、WSLとの連携等）の詳細は
docs/build/windows-build.md・docs/build/nsh-build.md、既知の不具合は docs/known-issues/ 参照。

- **PTYを経由しない子プロセスの起動には必ずコンソールを出さない指定を付ける**（Rustは`creation_flags(CREATE_NO_WINDOW)`、Bunの`Bun.spawn`は`windowsHide: true`）。付け忘れるとWindowsで子プロセスにコンソールウィンドウが割り当てられ、一瞬ウィンドウが開いてniwatermがフォーカスを失う（docs/known-issues/windows-spawn-console-window-steals-focus.md）

## libghostty-vtのハマりどころ

- libghostty-vtのAPIは未安定でシンボルが消えることがある。packages/termは実行時に読み込むので、存在しないシンボルを要求すると
  起動時に落ちる。vendor更新後は`nm -D --defined-only`でエクスポートを確認し、`packages/term/src/vt/ffi.rs`の構造体・enumの値をヘッダと突き合わせる
