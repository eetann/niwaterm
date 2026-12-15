---
type: Runbook
title: nsh版のビルド・実行手順（Windows・macOS）
description: Native Shell（nsh）へ移行中のアプリ（apps/desktop/）を、WindowsとmacOSでビルド・起動・テストする手順と、nshのバージョンを上げる手順
---

# nsh版のビルド・実行手順（Windows・macOS）

Electrobun版から[Native Shell（nsh）](https://github.com/longbridge/nsh)へ移行中のアプリを動かす手順。nshは似た名前のリポジトリが多いので、調べるときは`longbridge/nsh`を見る。

## 置き場所

```text
apps/desktop/               nsh版のアプリ（nsh.jsonのあるディレクトリがアプリのルート）
├── nsh.json
├── App.tsx                 TSXのエントリ（QuickJSで動く）
├── App.test.tsx            nsh testのテスト
└── ext/niwaterm-native/    Rust拡張（nshm）。PTY・libghostty-vtなどネイティブの処理はここ
packages/                   Bunで動くCLI・設定の型。nsh版のTSXからもworkspaceのパッケージとしてimportできる
src/                        Electrobun版（切り替えるまでそのまま動かす）
```

- TSXから共有のロジックを使うときは、workspaceのパッケージ（`@niwaterm/config`など）として名前でimportする。nshのbundlerはimport元から上へ`node_modules`を探すので、ルートの`node_modules`にあるworkspaceのリンクを辿れる。`../../src/...`のようにアプリのルートの外を相対パスで指さない
- `apps/desktop/`のテストは`nsh/test`をimportするので、`bun test`には拾わせない（`bunfig.toml`の`pathIgnorePatterns`）
- `niwa` CLI（`packages/cli`）はnsh版でもBunで動かす。CLIはIPCソケット越しにアプリと話すだけなので、アプリの実装が変わっても影響しない

## 必要なもの

| | Windows | macOS |
| --- | --- | --- |
| nsh | 0.9.0（下の「入れる」） | 0.9.0（下の「入れる」） |
| Rust | rustupのstable（`x86_64-pc-windows-msvc`）。nsh 0.9.0は1.97以上が要る | rustupのstable。Homebrewのrustは古いことがあるので使わない |
| その他 | MSVC Build Tools（Rustのmsvcツールチェーンが使うリンカ） | Xcodeのコマンドラインツール |

WSLではnsh版をビルドしない。Rust拡張はWindowsのexeへリンクする必要があり、`mise run nsh:*`はWindows側へ同期してWindowsのnsh・cargoで動かす（Electrobun版の`mise run start`と同じ流れ。同期先は`mise.local.toml`の`NIWATERM_WIN_WORKTREES_ROOT`、[Windowsの手順](./windows-build.md)）。

ただしWSLにもRust（stable、rustfmt・clippy付き）を`mise.toml`の`[tools]`で入れる（`mise install`）。編集した`.rs`をWSL側で整形するためで、ビルドには使わない。

### nshを入れる

nshは毎週のようにRustのAPIへ破壊的変更が入るので、版を固定して入れる。

```powershell
# Windows（%LOCALAPPDATA%\nsh へ入る）
$env:NSH_VERSION = "v0.9.0"; irm https://nsh.dev/install.ps1 | iex
```

```sh
# macOS（~/.nsh へ入り、~/.local/bin/nsh にリンクされる）
curl -fsSL https://nsh.dev/install.sh | NSH_VERSION=v0.9.0 sh
```

`nsh upgrade`は最新版へ上げてしまうので使わない。`nsh.json`の`"nsh": "=0.9.0"`により、別の版のnshでは全コマンドが止まる。

## コマンド

| コマンド | 内容 |
| --- | --- |
| `mise run nsh:start` | 開発モード（`nsh run`）で起動する。TSXの変更はホットリロード、Rustの変更は再ビルドして再起動 |
| `mise run nsh:stop` | Windowsで起動中のnsh版を止める（このワークツリーのものだけ）。macOSは`nsh:start`をCtrl+Cで止める |
| `mise run nsh:package` | リリースパッケージを作る。出力は`apps/desktop/.nsh/out/`（Windowsは`<アプリ名>\<アプリ名>.exe`、macOSは`<アプリ名>.app`）。Windowsでは起動中のまま流してよい（下の「起動中のパッケージを入れ替える」） |
| `mise run nsh:test [ファイル名の一部]` | `bun test`・`nsh test`・nsh版のパッケージへのE2Eをまとめて流す |
| `mise run nsh:test --no-e2e` | E2Eを飛ばす |
| `mise run nsh:lint` | Rust拡張を`cargo fmt --check`・`cargo clippy -D warnings`で検査する。clippyはWSLならWindows側のcargoで回す |
| `mise run nsh:pull-types` | Windows側のnshが生成したTSXの型定義（`apps/desktop/.nsh/tsconfig.json`・`types/`）をWSL側へ取り戻す。`nsh:test`・`nsh:package`の最後でも呼ぶ |

- `nsh test`は`App.test.tsx`などのTSXのテスト（ヘッドレス）に加えて、`ext/`のクレートの`cargo test`も流す。Rustだけ回したいときは`apps/desktop/ext/niwaterm-native/`で`cargo test`
- macOSの`.app`の実行ファイル名は、nshがアプリ名から記号を落としたもの（`niwaterm-wip.app/Contents/MacOS/niwatermwip`）。`nsh:test`はInfo.plistの`CFBundleExecutable`から引く
- macOSの`nsh:package`は、nshが署名した後の`.app`へlibghostty-vtと`niwaterm-config/`を足すので、最後にアドホック署名を掛け直す（掛け直さないと`codesign --verify`が落ちる）
- E2Eはビルドしない決まり（[E2Eテスト](./e2e-testing.md)）なので、先に`mise run nsh:package`でwipのパッケージを作っておく。E2Eのハーネスへは`NIWA_E2E_LAUNCHER`でパッケージの実行ファイルを渡している
- 電力・起床回数を測るときはパッケージ版を使う。`nsh run`の開発用ホストはdebugビルドで、背面でもパッケージ版より多く起きる

### lint・format

- TSX（`apps/`）は他と同じく`bun run lint`・`bun run format`の対象。型チェックはnshが生成する`apps/desktop/.nsh/tsconfig.json`と`.nsh/types/`を使うので、WSLでは先に`mise run nsh:pull-types`で取り戻しておく（無いと`apps/desktop/tsconfig.json`のtsconfigエラーで落ちる）。macOSは`nsh run`・`nsh test`がローカルに生成する
- Rustは`mise run nsh:lint`。clippyを`cfg(windows)`のコードまで通すため、WSLからはWindows側で回す（macOSのcargoで回すと`cfg(unix)`側だけを見る）
- Claude Codeでは、hookが編集のたびに`.ts`/`.tsx`をoxlint・oxfmtに、`.rs`をcargo fmtにかけ、`.rs`を編集した応答の終わりに`mise run nsh:lint`を回す（`.claude/hooks/`）

## WindowsのConPTY

Electrobun版と同じく、Windowsでは新しいConPTY（`conpty.dll`＋`OpenConsole.exe`）を同梱して使う（[ADR 0009](../adr/0009-bundle-new-conpty-via-relay-process-on-windows.md)）。nsh版はRust拡張（`ext/niwaterm-native/src/pty/`）が`conpty.dll`を直接読み込むので、中継exe（`niwaterm-conpty.exe`）は使わない。

- 探す場所は、実行ファイルと同じフォルダ → （debugビルドのみ）リポジトリの`vendor/libghostty/bin/`の順。`nsh run`と`cargo test`は後者を使うので、先に`mise run build:native`で取得しておく
- `mise run nsh:package`は、パッケージの実行ファイルの隣へ2つをコピーする。インストーラ（`.iss`）はそのフォルダを丸ごと拾うが、nshが作る`.zip`には入らない
- 見つからないときはOS標準のConPTYで動く。`cargo test`の`uses_bundled_conpty`が落ちたら、取得できていない

## libghostty-vt

ターミナルエミュレータ（`ext/niwaterm-native/src/vt/`）は、Electrobun版と同じ`vendor/libghostty/`のlibghostty-vt（`mise.toml`の`[vars]`の版、niwaterm用のパッチ込み）を使う。`libghostty-rs`のようなクレートは使わず、使う関数だけをヘッダから`vt/ffi.rs`へ書き写している。vendorを上げたら、`ffi.rs`の構造体・enumの値をヘッダと突き合わせる。

- リンクはせず、実行時に読み込む。探す場所は、実行ファイルの隣（macOSは`.app`の`Contents/Frameworks/`も） → （debugビルドのみ）リポジトリの`vendor/libghostty/bin/`（Windows）・`lib/`（macOS）の順。`nsh run`と`cargo test`は後者を使うので、先に`mise run build:vendor:win`・`build:vendor:mac`でビルドしておく
- `mise run nsh:package`は、パッケージへ`ghostty-vt.dll`（macOSは`libghostty-vt.dylib`）をコピーする
- **ReleaseFastでビルドしたものしか使えない**。Debugビルドはスクロールが極端に遅い（[known-issues](../known-issues/libghostty-vt-debug-build-makes-scrolling-slow.md)）。`cargo test`の`vendor_library_is_release_fast`が確かめる
- `vendor/libghostty/lib/`にLinux向けの`libghostty-vt.so`があれば、WSLでも`cargo test vt::`が回る。Windows側へ同期するより速いので、書いている途中の確認に使える。仕上げの確認はWindows・macOSで行う

## 設定ファイルの評価

アプリのVMはrelease版で`eval`・`Function`が使えないため、設定ファイル（`niwaterm.config.ts`）はRust拡張の中の設定専用のQuickJS（`ext/niwaterm-native/src/config_vm/`）で評価する。TypeScriptはoxcで型を剥がしてから読む。アプリ側（`config/config-vm.ts`）とはJSONでやりとりし、関数は`{ $fn: id }`の目印で行き来する。

- 設定の`@niwaterm/config`は、ユーザーのnode_modulesではなくアプリが持つ`packages/config/src/`を読ませる。探す場所は、実行ファイルの隣の`niwaterm-config/`（macOSは`.app`の`Contents/Resources/niwaterm-config/`も） → （debugビルドのみ）リポジトリの`packages/config/src/`の順。`mise run nsh:package`がテスト以外の`.ts`をそこへコピーする
- 設定ファイルはBun・Node.jsでは動かないため、`Bun.spawn`・`node:*`は使えない。`process.platform`・`process.env`・`console`・`setTimeout`は設定VMが用意する。`niwa.*`・`console.*`・タイマーはアプリ側へ問い合わせる
- 読み込み3秒・関数の呼び出し1秒・メモリ64MiBを超えると止める。読み直しに失敗したら前の設定を使い続ける
- ホットリロードは`ConfigWatcher`が、読み込んだファイルの更新時刻と大きさを300msごとに見比べる（nshにファイル監視が無いため。シンボリックリンク先・atomic saveもこれで拾える）

## CLIとのIPC

`niwa` CLIからの接続は、Rust拡張の`IpcServer`（`ext/niwaterm-native/src/ipc_server/`）が受ける。nshの`net`は接続する側しか無いため、待ち受けはRust側で持つ。HTTPを読んだら`ipc/ipc-server.ts`がElectrobun版と同じ`src/core/ipc-handler.ts`へ渡し、その答えを書き戻す。

- 待ち受けるのはElectrobun版と同じソケット（`paths.rs`の`socket_path`）。Windowsでは加えて、WSLから繋ぐためのTCPブリッジ（ループバックとWSL用アダプタのIPv4、OSが割り当てたポート）を立て、実ポートを状態ディレクトリの`bridge-port`へ書く
- WindowsのAF_UNIXはRustの標準ライブラリに無いため、Winsockを直接呼ぶ
- 待ち時間の上限は無い。`popup open --wait`はポップアップが閉じるまで答えないため
- Electrobun版のwipとnsh版のwipは同じソケットを使うので、同時には動かせない。後から起動した側はCLIからの接続を受けられない（ログに`[ipc]`のエラーが出る）
- タブのシェルには`NIWATERM_SOCKET`・`NIWATERM_BRIDGE_PORT`・`NIWATERM_APP_VARIANT`を渡し、CLIの接続先をこのインスタンスへ固定する
- バンドルするソースに生のNULバイトがあるとnshのビルドが落ちる（`String contained internal null bytes`）。文字列の中では`\0`と書く

## wip/dailyの棲み分け

Electrobun版と同じく、現在のブランチが`main`ならniwaterm-daily、それ以外ならniwaterm-wipとして扱う。

- **アプリ名はビルド時に決まる**。Rust拡張の`build.rs`が環境変数`NIWATERM_APP_NAME`（未指定ならniwaterm-wip）を焼き込む。パッケージ版はショートカットから環境変数なしで起動されるため、実行時には見分けられない。miseのタスクはビルド・起動の両方でこの変数を渡す
- **設定・状態の置き場所はElectrobun版と同じ**（`ext/niwaterm-native/src/paths.rs`）。状態ディレクトリ（IPCソケットなど）はアプリ名別、設定ディレクトリは共通で、`NIWATERM_STATE_DIR`・`NIWATERM_CONFIG_DIR`で差し替えられる。CLI・Electrobun版の同じ解決と揃えておく
- **パッケージのidもアプリ名別**（`dev.eetann.<アプリ名>`、`nsh package --id`）。nsh自身のデータ（ログ・`nsh/storage`）はidの名前のディレクトリに入る
- **`nsh run`のポートを分ける**（wipは8790、dailyは8791）。同じポートで起動すると、nshは先に動いている側のセッションを止めて置き換える
- `nsh run --name`（メニューバーのアプリ名）はmacOSのホストしか受け付けない。Windowsではウィンドウのタイトルを`App.tsx`で付けている

## 移行中にdailyをnsh版で使う（Windows）

Electrobun版を消すまでは、dailyをnsh版とElectrobun版のどちらでも起動できるようにしておく。どちらもアプリ名は`niwaterm-daily`のままで、ショートカットだけを2つ並べる。

アプリ名を分けない理由は、状態ディレクトリ（`%APPDATA%\niwaterm-daily\`）・設定ディレクトリ・IPCソケットの解決が両方で同じで、`workspaces.json`の形式も`src/core/persistence.ts`で共通だから。片方を閉じてもう片方を開けば、ワークスペースとBoardの配置がそのまま引き継がれる。別名にすると状態ディレクトリが分かれ、切り替えのたびにレイアウトが空になる。

ソケットが同じなので、**2つのdailyを同時に起動してはいけない**。後から起動した側は`niwa`からの接続を受けられず、サイドバーのブランチ・エージェント状態も更新されない。必ず片方を閉じてからもう片方を起動する。wip（nsh版・Electrobun版どちらでも）はdailyと別のソケットを使うので、並べて動かしても問題ない。

### 初回の準備

1. nsh版の入ったブランチをmainへ取り込む。`src/`は残っているので、Electrobun版のdailyはそのまま動く
2. 状態ディレクトリを退避しておく。nsh版が書いた`workspaces.json`をElectrobun版が読めなかったときに、元に戻せるようにするため

   ```powershell
   Copy-Item -Recurse $env:APPDATA\niwaterm-daily $env:APPDATA\niwaterm-daily.electrobun-backup
   ```

3. main側の`vendor/libghostty/bin/`に`ghostty-vt.dll`・`conpty.dll`・`OpenConsole.exe`があるか確かめる。無ければmain側で`mise run build:vendor:win`・`mise run build:native`を流す
4. 設定ファイル（`~/.config/niwaterm/niwaterm.config.ts`）が`Bun.spawn`・`node:*`などBun・Node.jsにしか無いものを使っていないか確かめる。設定はwip・dailyとElectrobun版・nsh版のすべてで共有され、nsh版は設定専用のQuickJSで評価する（「設定ファイルの評価」）ので、両方で動く書き方にしておく
5. main側（WSLのmainブランチのディレクトリ）で`mise run nsh:package`を流す。mainなのでアプリ名`niwaterm-daily`、id`dev.eetann.niwaterm-daily`で作られる。main側の`target/`は空なので、初回はnshとRustの全体のビルドで数分かかる
6. nsh版のショートカットを、Electrobun版のもの（[Windowsの手順](./windows-build.md)の「タスクバーから起動する」）と並べて作る。表示名だけ変えて見分ける

   ```powershell
   $sh = New-Object -ComObject WScript.Shell
   $lnk = $sh.CreateShortcut($env:APPDATA + '\Microsoft\Windows\Start Menu\Programs\niwaterm-daily (nsh).lnk')
   $lnk.TargetPath = $env:USERPROFILE + '\niwaterm-worktrees\niwaterm\apps\desktop\.nsh\out\niwaterm-daily\niwaterm-daily.exe'
   $lnk.WorkingDirectory = $env:USERPROFILE
   $lnk.IconLocation = $lnk.TargetPath + ',0'
   $lnk.Save()
   ```

   スタートメニューに出た`niwaterm-daily (nsh)`を右クリックしてタスクバーへピン留めする。パッケージを作り直してもパスは変わらないので、作り直しは不要

### 切り替える

起動中のdailyのウィンドウを閉じてから、もう片方のショートカットで起動する。nsh版のdailyはmain側で`mise run nsh:stop`でも止められる（止まるのはmain側の`apps/desktop/`配下のプロセスだけで、Electrobun版のdailyは巻き込まない）。

Electrobun版へ戻したらレイアウトが崩れていた・起動しなかったときは、Electrobun版を閉じてから退避した状態ディレクトリを戻す。

```powershell
Remove-Item -Recurse $env:APPDATA\niwaterm-daily
Copy-Item -Recurse $env:APPDATA\niwaterm-daily.electrobun-backup $env:APPDATA\niwaterm-daily
```

### 更新する

main側で`mise run daily:merge-dev`を流すと、devの取り込みからnsh版のパッケージ（`nsh:package`）まで済む。取り込まずに作り直すときはmain側で`mise run nsh:package`。Electrobun版はビルドしないので、Electrobun版のdailyを更新するときはmain側で`mise run win:sync` → `mise run win:build`を流す。

- nsh版のdailyは起動したまま、dailyのタブの中から流してよい。新しい版は次にdailyを起動し直したときに使われる
- Electrobun版のdailyは、更新するdailyのタブの中から実行すると自分ごと止めてしまう。wipのタブかWindows Terminalから実行するか、もう片方のdailyへ切り替えてからそのタブで実行する。

### 起動中のパッケージを入れ替える（Windows）

Windowsでは起動中のexe・DLLを上書きも削除もできないが、名前は変えられる。`nsh:package`はこれを使って、起動中でもパッケージを入れ替える。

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
   - `apps/desktop/ext/niwaterm-native/Cargo.toml`の`nsh-*`
   - Rust拡張が`rquickjs`（`quickjs-jit`）・`oxc`に依存している場合はそれも。nshが使っている版に合わせないと、QuickJSのCライブラリが2つリンクされてシンボルが衝突する。nsh側の版はnshのリポジトリのルートの`Cargo.toml`（`[workspace.dependencies]`）で確かめる
   - このページの「必要なもの」「nshを入れる」
3. Windows・macOSの両方で、上の手順で新しい版のnshを入れ直す
4. `mise run nsh:test`（E2E込み）をWindows・macOSの両方で流す

## ハマりどころ

- **一時ウィンドウ（`window new`）の中身は、OSのウィンドウが出てから描く**。nshは開く途中で中身をメインウィンドウの大きさで一度並べるので、先に描くとターミナルがその大きさでPTYを起動・リサイズしてしまう（macOSで起きる）。`App.tsx`は`WindowRef.state()`が埋まるまで`BoardView`を出さない
- **Windowsでは起動中のexeがロックされる**。`nsh:start`で起動したままRustを直すと（`nsh:lint`・`cargo test`の同期でも）、`nsh run`が作り直そうとして書き込めずに失敗し、画面が真っ白になる。`mise run nsh:stop` → `nsh:start`で戻る。`nsh:package`は起動中のまま流してよい（「起動中のパッケージを入れ替える」）
- **`win:sync`は`target/`・`.nsh/`を同期から外している**。Windows側のビルド成果物なので、`rsync --delete`で消すと毎回nshとRustの全体を再ビルドすることになる（初回は数分かかる）
- **`ext/`の`Cargo.lock`はWindows側で書き換わる**。`win:sync`はWSL→Windowsの一方向なので、`nsh:test`・`nsh:package`の最後にWindows側のlockをWSL側へ取り戻している（`nsh:pull-lock`）。`nsh:start`だけで依存を変えたときは`mise run nsh:pull-lock`を手で叩く。なお、このlockが固定するのはクレート単体のビルド（`cargo test`）の依存で、アプリ本体はnshが`.nsh/rust/`に生成するワークスペースのlockで別に解決される
