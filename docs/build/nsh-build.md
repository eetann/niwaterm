---
type: Runbook
title: アプリのビルド・実行手順（Windows・macOS）
description: Native Shell（nsh）で作るアプリ（apps/desktop/）を、WindowsとmacOSでビルド・起動・テスト・パッケージする手順と、nshのバージョンを上げる手順
---

# アプリのビルド・実行手順（Windows・macOS）

[Native Shell（nsh）](https://github.com/longbridge/nsh)で作るアプリを動かす手順。nshは似た名前のリポジトリが多いので、調べるときは`longbridge/nsh`を見る。

libghostty-vt（`vendor/libghostty/`）のビルドはOSごとに手順が違うので、[Windowsの手順](./windows-build.md)・[macOSの手順](./macos-build.md)を先に済ませておく。

## 置き場所

```text
apps/desktop/               アプリ（nsh.jsonのあるディレクトリがアプリのルート）
├── nsh.json
├── App.tsx                 TSXのエントリ（QuickJSで動く）
├── App.test.tsx            nsh testのテスト
└── ext/niwaterm-native/    Rust拡張（nshm）。IPCサーバーなどネイティブの処理はここ（端末の描画はpackages/terminal-pane）
apps/cli/                   niwa CLI（Bunで動く）
apps/website/               ドキュメントサイト（Astro Starlight）
packages/core/              アプリの実装に依存しないロジック（Workspace・Board・Tile・Tabのモデル、設定の解決など）
packages/config/            設定ファイルの型とヘルパー。TSXからもworkspaceのパッケージとしてimportできる
packages/term/              PTY・libghostty-vt・端末セッションの芯（Rustのクレート、nshに依存しない）。Rust拡張がパスで参照する
packages/config-vm/         設定ファイルを評価する設定専用のQuickJS（Rustのクレート、nshに依存しない）。Rust拡張とサーバーがパスで参照する
```

- TSXから共有のロジックを使うときは、workspaceのパッケージ（`@niwaterm/config`など）として名前でimportする。nshのbundlerはimport元から上へ`node_modules`を探すので、ルートの`node_modules`にあるworkspaceのリンクを辿れる
- `apps/desktop/`のテストは`nsh/test`をimportするので、`bun test`には拾わせない（`bunfig.toml`の`pathIgnorePatterns`）
- `niwa` CLI（`apps/cli`）はBunで動かす。CLIはIPCソケット越しにアプリと話すだけなので、アプリの実装に依存しない

## 必要なもの

| | Windows | macOS |
| --- | --- | --- |
| nsh | 0.10.1（下の「入れる」） | 0.10.1（下の「入れる」） |
| Rust | rustupのstable（`x86_64-pc-windows-msvc`）。nsh 0.10.1は1.97以上が要る | rustupのstable。Homebrewのrustは古いことがあるので使わない |
| Bun | CLI・E2E・`scripts/`の実行に使う | 同左 |
| その他 | MSVC Build Tools（Rustのmsvcツールチェーンが使うリンカ） | Xcodeのコマンドラインツール |

WSLではアプリをビルドしない。Rust拡張はWindowsのexeへリンクする必要があり、`mise run start`などはWindows側へ同期してWindowsのnsh・cargoで動かす（同期先は`mise.local.toml`の`NIWATERM_WIN_WORKTREES_ROOT`、[Windowsの手順](./windows-build.md)）。

ただしWSLにもRust（stable、rustfmt・clippy付き）を`mise.toml`の`[tools]`で入れる（`mise install`）。編集した`.rs`をWSL側で整形するためで、ビルドには使わない。

### nshを入れる

nshは毎週のようにRustのAPIへ破壊的変更が入るので、版を固定して入れる。

```powershell
# Windows（%LOCALAPPDATA%\nsh へ入る）
$env:NSH_VERSION = "v0.10.1"; irm https://nsh.dev/install.ps1 | iex
```

```sh
# macOS（~/.nsh へ入り、~/.local/bin/nsh にリンクされる）
curl -fsSL https://nsh.dev/install.sh | NSH_VERSION=v0.10.1 sh
```

`nsh upgrade`は最新版へ上げてしまうので使わない。`nsh.json`の`"nsh": "=0.10.1"`により、別の版のnshでは全コマンドが止まる。

## コマンド

| コマンド | 内容 |
| --- | --- |
| `mise run start` | 開発モード（`nsh run`）で起動する。TSXの変更はホットリロード、Rustの変更は再ビルドして再起動。WSLからはWindows側でバックグラウンド起動し、ログは`/tmp/niwaterm-nsh-<wip/daily>.log` |
| `mise run stop` | Windowsで起動中のアプリを止める（このワークツリーのものだけ）。macOSは`start`をCtrl+Cで止める |
| `mise run package` | リリースパッケージを作る。出力は`apps/desktop/.nsh/out/`（Windowsは`<アプリ名>\<アプリ名>.exe`、macOSは`<アプリ名>.app`）。Windowsでは起動中のまま流してよい（下の「起動中のパッケージを入れ替える」） |
| `mise run test [ファイル名の一部]` | `bun test`・`nsh test`・`packages/term`・`packages/config-vm`・`apps/server`の`cargo test`・wipのパッケージへのE2Eをまとめて流す |
| `mise run test --no-e2e` | E2Eを飛ばす |
| `mise run lint:rust` | Rust拡張・`packages/term`・`packages/config-vm`・`apps/server`を`cargo fmt --check`・`cargo clippy -D warnings`で検査する。clippyはWSLならWindows側のcargoで回す |
| `mise run win:pull-types` | Windows側のnshが生成したTSXの型定義（`apps/desktop/.nsh/tsconfig.json`・`types/`）をWSL側へ取り戻す。`test`・`package`の最後でも呼ぶ |

- `nsh test`は`App.test.tsx`などのTSXのテスト（ヘッドレス）に加えて、`ext/`のクレートの`cargo test`も流す。`packages/term`・`packages/terminal-pane`・`packages/config-vm`は`ext/`からパスで参照するだけなので、`nsh test`では流れない（`mise run test`が別に流す）。Rustだけ回したいときは`apps/desktop/ext/niwaterm-native/`・`packages/term/`・`packages/terminal-pane/`・`packages/config-vm/`で`cargo test`
- macOSの`.app`の実行ファイル名は、nshがアプリ名から記号を落としたもの（`niwaterm-wip.app/Contents/MacOS/niwatermwip`）。E2EのハーネスはInfo.plistの`CFBundleExecutable`から引く
- macOSの`package`は、nshが署名した後の`.app`へlibghostty-vtと`niwaterm-config/`を足すので、最後にアドホック署名を掛け直す（掛け直さないと`codesign --verify`が落ちる）
- E2Eはビルドしない決まり（[E2Eテスト](./e2e-testing.md)）なので、先に`mise run package`でwipのパッケージを作っておく
- 電力・起床回数を測るときはパッケージ版を使う。`nsh run`の開発用ホストはdebugビルドで、背面でもパッケージ版より多く起きる

### lint・format

- TSX（`apps/`）は他と同じく`bun run lint`・`bun run format`の対象。型チェックはnshが生成する`apps/desktop/.nsh/tsconfig.json`と`.nsh/types/`を使うので、WSLでは先に`mise run win:pull-types`で取り戻しておく（無いと`apps/desktop/tsconfig.json`のtsconfigエラーで落ちる）。macOSは`nsh run`・`nsh test`がローカルに生成する
- Rustは`mise run lint:rust`。clippyを`cfg(windows)`のコードまで通すため、WSLからはWindows側で回す（macOSのcargoで回すと`cfg(unix)`側だけを見る）
- Claude Codeでは、hookが編集のたびに`.ts`/`.tsx`をoxlint・oxfmtに、`.rs`をcargo fmtにかけ、`.rs`を編集した応答の終わりに`mise run lint:rust`を回す（`.claude/hooks/`）

## WindowsのConPTY

Windowsでは新しいConPTY（`conpty.dll`＋`OpenConsole.exe`）を同梱して使う（[ADR 0009](../adr/0009-bundle-new-conpty-via-relay-process-on-windows.md)）。PTY（`packages/term/src/pty/`）が`conpty.dll`を直接読み込むので、ADR 0009の中継exeは使わない。

- 探す場所は、実行ファイルと同じフォルダ → （debugビルドのみ）リポジトリの`vendor/libghostty/bin/`の順。`nsh run`と`cargo test`は後者を使うので、先に`mise run fetch:conpty`で取得しておく
- `mise run package`は、パッケージの実行ファイルの隣へ2つをコピーする。インストーラ（`.iss`）はそのフォルダを丸ごと拾うが、nshが作る`.zip`には入らない
- 見つからないときはOS標準のConPTYで動く。`cargo test`の`uses_bundled_conpty`が落ちたら、取得できていない

## libghostty-vt

ターミナルエミュレータ（`packages/term/src/vt/`）は、`vendor/libghostty/`のlibghostty-vt（`mise.toml`の`[vars]`の版）を使う。`libghostty-rs`のようなクレートは使わず、使う関数だけをヘッダから`vt/ffi.rs`へ書き写している。vendorを上げたら、`ffi.rs`の構造体・enumの値をヘッダと突き合わせる。

- リンクはせず、実行時に読み込む。探す場所は、実行ファイルの隣（macOSは`.app`の`Contents/Frameworks/`も） → （debugビルドのみ）リポジトリの`vendor/libghostty/bin/`（Windows）・`lib/`（macOS）の順。`nsh run`と`cargo test`は後者を使うので、先に`mise run build:vendor:win`・`build:vendor:mac`でビルドしておく
- `mise run package`は、パッケージへ`ghostty-vt.dll`（macOSは`libghostty-vt.dylib`）をコピーする
- **ReleaseFastでビルドしたものしか使えない**。Debugビルドはスクロールが極端に遅い（[known-issues](../known-issues/libghostty-vt-debug-build-makes-scrolling-slow.md)）。`cargo test`の`vendor_library_is_release_fast`が確かめる
- `vendor/libghostty/lib/`にLinux向けの`libghostty-vt.so`があれば、WSLでも`cargo test vt::`が回る。Windows側へ同期するより速いので、書いている途中の確認に使える。仕上げの確認はWindows・macOSで行う

## 設定ファイルの評価

アプリのVMはrelease版で`eval`・`Function`が使えないため、設定ファイル（`niwaterm.config.ts`）は設定専用のQuickJS（`packages/config-vm/`、Rust拡張の`ext/niwaterm-native/src/config_vm/`がアプリのJSへ渡す）で評価する。TypeScriptはoxcで型を剥がしてから読む。アプリ側（`config/config-vm.ts`）とはJSONでやりとりし、関数は`{ $fn: id }`の目印で行き来する。

- 設定の`@niwaterm/config`は、ユーザーのnode_modulesではなくアプリが持つ`packages/config/src/`を読ませる。探す場所は、実行ファイルの隣の`niwaterm-config/`（macOSは`.app`の`Contents/Resources/niwaterm-config/`も） → （debugビルドのみ）リポジトリの`packages/config/src/`の順。`mise run package`がテスト以外の`.ts`をそこへコピーする
- 設定ファイルはBun・Node.jsでは動かないため、`Bun.spawn`・`node:*`は使えない。`process.platform`・`process.env`・`console`・`setTimeout`は設定VMが用意する。`niwa.*`・`console.*`・タイマーはアプリ側へ問い合わせる
- 読み込み3秒・関数の呼び出し1秒・メモリ64MiBを超えると止める。読み直しに失敗したら前の設定を使い続ける
- ホットリロードは`ConfigWatcher`が、読み込んだファイルの更新時刻と大きさを300msごとに見比べる（nshにファイル監視が無いため。シンボリックリンク先・atomic saveもこれで拾える）

## サーバーの起動

タブのプロセスとワークスペースのモデルは、GUIとは別のプロセスのサーバー（`apps/server/`、ADR 0011）が持つ。GUIは起動するとまず状態ディレクトリの`server.sock`へ繋ぎ、いなければサーバーを起動してから繋ぐ（`ext/niwaterm-native/src/server_launch.rs`）。設定・状態のディレクトリとアプリ名はGUIと同じものを渡し、サーバーの出力は状態ディレクトリの`server.log`へ書く。

- サーバーの実行ファイルは、GUIの実行ファイルの隣（`mise run package`がreleaseでビルドして置く）→（debugビルドのみ）`apps/server/target/debug/`の順に探す。release版のサーバーはlibghostty-vtを実行ファイルの隣にしか探さないので、リポジトリからは動かない。`NIWATERM_SERVER_EXE`で指定もできる。`mise run start`は先に`apps/server`をdebugでビルドする
- 環境変数`NIWATERM_SERVER_SOCKET`を渡すと、そのソケットのサーバーへ繋ぎ、起動はしない（手で立てたサーバーを試すとき）
- GUIを閉じるときにサーバーを残すかは設定の`server.onGuiClose`で決まる。残したサーバーには次に起動したGUIが繋ぎ直すので、サーバーを作り直したら`mise run stop`で止めてから起動する（`stop`はこのワークツリーの`apps/`配下のプロセスを止めるので、サーバーも止まる）
- WSLから起動した`nsh run`は抜けるのを許さないジョブオブジェクトの中にいて、その中でGUIが起動したサーバーはGUIが終わると道連れになる。そこでWindowsの`mise run start`は、`nsh run`より先にサーバーをジョブの外で起動しておく（`scripts/start-server-outside-job.ps1`。WMIの`Win32_Process.Create`に作らせる）。GUIはそれへ繋ぐので、閉じるときにサーバーを残せる
  - 引数と環境はGUIが起動するときと揃える。`Win32_Process.Create`に渡す環境変数は環境を丸ごと置き換えるので、起動元の環境をすべて渡している
  - 同じソケットのサーバーが動いていれば起動しない（`--log`で`server.log`を作り直してしまうため）。`NIWATERM_SERVER_SOCKET`を指定したときも起動しない
- パッケージ版で残す動きを確かめるときは、エクスプローラーから起動する。wip用の設定を読ませるなら、スタートメニューから開いたPowerShellで`$env:NIWATERM_CONFIG_DIR = "$env:USERPROFILE\.config\niwaterm-wip"`としてから`apps\desktop\.nsh\out\niwaterm-wip\niwaterm-wip.exe`を起動する。WSLから起動すると同じジョブに入り、dailyのタブの中から起動するとdaily宛ての`NIWATERM_*`を引き継ぐので、どちらも避ける

## CLIの接続

`niwa` CLIはGUIを通さず、サーバーの`server.sock`へ直接繋ぐ。GUIと同じフレームでhelloを送り、要求は制御チャネルの`ipc.request`で投げる（`apps/cli/src/server-connection.ts`）。答えるのはサーバーの`packages/core/ipc-handler.ts`で、GUIにしか無い機能はサーバーがattach中のGUIへ回す。GUIが繋がっていなければ、その機能だけがエラーになる。

- Windowsでは、GUIがサーバーを`--bridge`付きで起動する。サーバーはWSLから繋ぐためのTCPブリッジ（ループバックとWSL用アダプタのIPv4、OSが割り当てたポート）を立て、実ポートを状態ディレクトリの`bridge-port`へ、helloで求めるトークンを`bridge-token`へ書く（`apps/server/src/bridge.rs`。[Windowsの手順](./windows-build.md)の「WSLディストロからniwaterm CLIを使う」）
- WindowsのAF_UNIXはRustの標準ライブラリに無いため、Winsockを直接呼ぶ（`packages/protocol/rust/src/socket.rs`）
- 待ち時間の上限は無い。`popup open --wait`はポップアップが閉じるまで答えないため
- タブのシェルには、サーバーが自分の`NIWATERM_SOCKET`・`NIWATERM_BRIDGE_PORT`・`NIWATERM_BRIDGE_TOKEN`・`NIWATERM_APP_VARIANT`を渡し、CLIの接続先をこのインスタンスへ固定する。GUIが動かす子プロセス（シェルのプロファイル探しなど）には、GUIが同じソケットを渡す（ブリッジのポート・トークンは空にし、WSLのCLIには`bridge-port`・`bridge-token`を読ませる）
- バンドルするソースに生のNULバイトがあるとnshのビルドが落ちる（`String contained internal null bytes`）。文字列の中では`\0`と書く

## wip/dailyの棲み分け

現在のブランチが`main`ならniwaterm-daily、それ以外ならniwaterm-wipとして扱う。dailyはリポジトリ本体（mainブランチ、gitのメインワークツリー）、wipはgtrで追加したワークツリー（devブランチ）で動かし、常用中のdailyをdevでの作業（同期・パッケージの作り直し）に巻き込まない。

- **アプリ名はビルド時に決まる**。Rust拡張の`build.rs`が環境変数`NIWATERM_APP_NAME`（未指定ならniwaterm-wip）を焼き込む。パッケージ版はショートカットから環境変数なしで起動されるため、実行時には見分けられない。miseのタスクはビルド・起動の両方でこの変数を渡す
- **設定・状態の置き場所**（`ext/niwaterm-native/src/paths.rs`）。状態ディレクトリ（IPCソケットなど）はアプリ名別、設定ディレクトリは共通で、`NIWATERM_STATE_DIR`・`NIWATERM_CONFIG_DIR`で差し替えられる。CLIの同じ解決（`apps/cli/src/ipc-client.ts`・`config-dir.ts`）と揃えておく
- **パッケージのidもアプリ名別**（`dev.eetann.<アプリ名>`、`nsh package --id`）。nsh自身のデータ（ログ・`nsh/storage`）はidの名前のディレクトリに入る
- **`nsh run`のポートを分ける**（wipは8790、dailyは8791）。同じポートで起動すると、nshは先に動いている側のセッションを止めて置き換える
- `nsh run --name`（メニューバーのアプリ名）はmacOSのホストしか受け付けない。Windowsではウィンドウのタイトルを`App.tsx`で付けている
- wipにだけ別の設定ディレクトリを読ませるときは、`mise.local.toml`の`NIWATERM_WIP_CONFIG_DIR`を使う（`mise.toml`の先頭のコメント）。`start`はwipを起動するときだけ、これを`NIWATERM_CONFIG_DIR`として渡す

## dailyをパッケージで使う

dailyは`nsh run`ではなく、mainで作ったパッケージをショートカットから起動して使う。

### 作る・更新する

devとmainどちらのワークツリーからでも、`mise run daily:update`を流すと、devのmainへの取り込み・`bun install`（ドキュメントサイトのapps/website/も含む）・`niwa`のリンク（`cli:link`）・vendorの同期からパッケージ（`package`）まで済む。取り込まずに作り直すときはmain側で`mise run package`。

- main側の`vendor/libghostty/bin/`に`ghostty-vt.dll`・`conpty.dll`・`OpenConsole.exe`が要る。無ければmain側で`mise run build:vendor:win`・`mise run fetch:conpty`を流す
- dailyは起動したまま、dailyのタブの中から流してよい。新しい版は次にdailyを起動し直したときに使われる
- main側の`target/`が空のとき（初回）は、nshとRustの全体のビルドで数分かかる

### タスクバーから起動する（Windows）

`scripts/create-windows-shortcut.ps1`でパッケージの実行ファイルを指すショートカットをスタートメニューへ作り、スタートメニューに出たものを右クリックしてタスクバーへピン留めする。パッケージを作り直してもパスは変わらないので、作り直しは不要。

```powershell
powershell -ExecutionPolicy Bypass -File $env:USERPROFILE\niwaterm-worktrees\niwaterm\scripts\create-windows-shortcut.ps1
```

- nshのアプリは起動時にパッケージのid（`dev.eetann.niwaterm-daily`）をAppUserModelIDとして名乗り、タスクバーはこのIDでボタンをまとめる。スクリプトはショートカットにも同じIDを付ける。IDの無いショートカット（`WScript.Shell`で作っただけのもの）をピン留めすると、起動したときにピン留めとは別のボタンが増える
- IDの無いショートカットをピン留めしていたら、ピン留めを外してから作り直してピン留めし直す
- スクリプトが無いときは、main側で`mise run win:sync`を流してWindows側へ写す。wipのショートカットを作るときは`-AppName niwaterm-wip -WorktreeName niwaterm@dev`を付ける

### 起動中のパッケージを入れ替える（Windows）

Windowsでは起動中のexe・DLLを上書きも削除もできないが、名前は変えられる。`package`はこれを使って、起動中でもパッケージを入れ替える。

1. 作業用の`apps/desktop/.nsh/staging/`へパッケージする（`nsh package --out`）。nshは出力先のフォルダを丸ごと消してから作るので、起動中のフォルダへ直接は出せない
2. `scripts/install-nsh-package.ps1`が、ファイルを1つずつ`.nsh/out/<アプリ名>/`へ写す。消せないファイル（起動中のexe・`ghostty-vt.dll`・`conpty.dll`・`OpenConsole.exe`）は`<名前>.old`へ名前を変えてどかしてから置く
3. 動いている版はそのまま動き続け、次に起動したときに新しい版になる。どかした`.old`は次に入れ替えるときに消す（古い版がまだ動いていれば残す）

- 入れ替えてから再起動するまでの間、動いている古い版は新しい`niwaterm-config/`を読む（設定のホットリロード）。設定の型やAPIを変えた版を入れたら、早めに起動し直す
- 起動中に入れ替えたフォルダから`.iss`でインストーラを作ると、`.old`も拾われる。インストーラを作るときは止めてから入れ替え直す
- 再起動するまでの間に新しく開くシェルは、読み込み済みの古い`conpty.dll`から入れ替えた後の`OpenConsole.exe`を起動する。ConPTYの版を上げたら早めに起動し直す

## nshのバージョンを上げる

1. [リリース](https://github.com/longbridge/nsh/releases)の変更点を読み、Rust APIの破壊的変更を確かめる
2. 版を書いている箇所をすべて揃える
   - `apps/desktop/nsh.json`の`"nsh"`
   - `apps/desktop/ext/niwaterm-native/Cargo.toml`・`packages/terminal-pane/Cargo.toml`の`nsh-*`（`examples/terminal-pane/`の`nsh.json`・`Cargo.toml`も同じ版にする）
   - Rust拡張が`rquickjs`（`quickjs-jit`）・`oxc`に依存している場合はそれも。nshが使っている版に合わせないと、QuickJSのCライブラリが2つリンクされてシンボルが衝突する。nsh側の版はnshのリポジトリのルートの`Cargo.toml`（`[workspace.dependencies]`）で確かめる
   - このページの「必要なもの」「nshを入れる」
3. Windows・macOSの両方で、上の手順で新しい版のnshを入れ直す
4. `mise run test`（E2E込み）をWindows・macOSの両方で流す

## ハマりどころ

- **一時ウィンドウ（`window new`）の中身は、OSのウィンドウが出てから描く**。nshは開く途中で中身をメインウィンドウの大きさで一度並べるので、先に描くとターミナルがその大きさでPTYを起動・リサイズしてしまう（macOSで起きる）。`App.tsx`は`WindowRef.state()`が埋まるまで`BoardView`を出さない
- **Windowsでは起動中のexeがロックされる**。`start`で起動したままRustを直すと（`lint:rust`・`cargo test`の同期でも）、`nsh run`が作り直そうとして書き込めずに失敗し、画面が真っ白になる。`mise run stop` → `start`で戻る。`package`は起動中のまま流してよい（「起動中のパッケージを入れ替える」）
- **`win:sync`は`target/`・`.nsh/`を同期から外している**。Windows側のビルド成果物なので、`rsync --delete`で消すと毎回nshとRustの全体を再ビルドすることになる（初回は数分かかる）
- **`ext/`・`packages/term/`・`packages/config-vm/`・`apps/server/`の`Cargo.lock`はWindows側で書き換わる**。`win:sync`はWSL→Windowsの一方向なので、`test`・`package`・`lint:rust`の最後にWindows側のlockをWSL側へ取り戻している（`win:pull-lock`）。`start`だけで依存を変えたときは`mise run win:pull-lock`を手で叩く。なお、このlockが固定するのはクレート単体のビルド（`cargo test`）の依存で、アプリ本体はnshが`.nsh/rust/`に生成するワークスペースのlockで別に解決される
