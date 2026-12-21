---
type: Runbook
title: Windowsでのビルド・実行手順
description: WSLからWindows実機のniwatermをビルド・実行するための手順（Windows側への同期、libghostty-vt・ConPTYのWSLからの用意、WSLディストロからのCLI接続）
---

# Windowsでのビルド・実行手順

WSLで開発しつつ、Windows実機でniwatermをビルド・実行するための手順。アプリ本体のビルド・起動・パッケージのコマンドは[アプリのビルド・実行手順](./nsh-build.md)にまとめてあり、ここにはWindows固有の準備を書く。

## 全体像

アプリ本体（nshとRust拡張）はWindowsのexeへリンクするため、**Windows実機**でビルドする。miseのタスクはWSL側のソースをWindows側へ同期してから、Windowsのnsh・cargoを呼ぶ。

一方でlibghostty-vtはZigのクロスコンパイルでWSL側から作れ、同梱するConPTYもWSL側で取得できる。**Windows側にZigは不要**。

```
[WSL/Linux側]                              [Windows側]
zig build (クロスコンパイル)
  └─ ghostty-vt.dll  ────win:sync────▶ vendor/libghostty/bin/
fetch:conpty
  └─ conpty.dll・OpenConsole.exe ─────▶ vendor/libghostty/bin/
ソース一式 ─────────────win:sync────▶ %USERPROFILE%\niwaterm-worktrees\<ワークツリー名>\
                                           nsh run / nsh package  ← アプリのビルド・起動
```

## 1. Windows側の前提を整える

### 必要なもの

nsh・Rust・MSVC Build Toolsは[アプリのビルド・実行手順](./nsh-build.md)の「必要なもの」を参照。ほかに次のものが要る。

| ツール           | 用途                                         | 確認コマンド    |
| ---------------- | -------------------------------------------- | --------------- |
| Bun              | CLI・E2E・`bun install`                      | `bun --version` |
| Git              | リポジトリのclone（同期だけなら不要）        | `git --version` |
| WebView2 Runtime | ブラウザタブ・customViewの表示               | 下記参照        |

WebView2 Runtimeは Windows 11 および最近のWindows 10には標準で入っている。
未導入なら [Microsoft公式](https://developer.microsoft.com/microsoft-edge/webview2/) から Evergreen Runtime を入れる。

確認方法（PowerShell）:

```powershell
(Get-ItemProperty 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}').pv
```

### インストール

PowerShellで実行する:

```powershell
winget install --id Oven-sh.Bun -e
winget install --id Git.Git -e
```

インストール後はPATHを反映させるためターミナルを開き直す。

### WSLからWindows側を操作する場合

`powershell.exe -NoProfile -Command "..."` で叩ける。定型として次の2つを覚えておくとよい。

```bash
powershell.exe -NoProfile -Command "[Console]::OutputEncoding=[Text.Encoding]::UTF8; \
  \$env:PATH=[Environment]::GetEnvironmentVariable('PATH','User')+';'+[Environment]::GetEnvironmentVariable('PATH','Machine'); \
  bun --version"
```

- `[Console]::OutputEncoding=...` — これが無いと日本語が文字化けする（WindowsのCP932出力をUTF-8として読むため）
- `$env:PATH=[Environment]::GetEnvironmentVariable(...)` — **wingetでのインストール直後は必須**。
  WSL interop経由のプロセスはWSL起動時のPATHを引き継ぐので、インストールで更新されたPATHが見えない。
  レジストリから読み直すことで解決する

## 2. Windows側にリポジトリを配置する

`\\wsl$` 越しにWSL側のリポジトリを直接ビルドする方法もあるが、ファイルI/Oが遅く
パス解決やファイル監視で問題が出やすいため、**Windows側に実体を置く**。

wip用（gtrで追加したgit worktree、devブランチ）とdaily用（このリポジトリ本体、mainブランチ）は
別々の実体で動かす（理由は[アプリのビルド・実行手順](./nsh-build.md)の「wip/dailyの棲み分け」）。
Windows側もそれぞれ`$env:USERPROFILE\niwaterm-worktrees\<ディレクトリ名>`へ配置する。

置き場所は`mise.local.toml`（`.gitignore`対象）に書く（`mise.toml`の先頭のコメント参照）。

```toml
[env]
NIWATERM_WIN_WORKTREES_ROOT = "/mnt/c/Users/<ユーザー名>/niwaterm-worktrees"
```

あとは`mise run win:sync`がWSL側のソースをrsyncで写し、Windows側で`bun install`まで行う。
`mise run start`・`package`・`test`は先にこれを呼ぶので、普段は手で叩かなくてよい。

- `node_modules`は同期しない（ネイティブなbunバイナリが要るため）。Windows側で毎回`bun install`し直す。依存が変わっていなければキャッシュが効き高速
- `vendor/`はghosttyソース全体（数百MB）を含むため同期しない。実行時に要る`vendor/libghostty/bin/`・`include/`だけを個別に写す
- `apps/desktop/`の`target/`・`.nsh/`はWindows側のビルド成果物なので、同期から外している（消すと毎回全体の再ビルドになる）

## 3. libghostty-vtとConPTYを用意する（WSL側）

`vendor/`はgit worktree間で共有されない（`.gitignore`対象のため）。gtrでdev用worktreeを
作成した際は`.gtrconfig`の`postCreate`フックがmainブランチ側から`vendor/`を丸ごとコピーするため、
通常このセクションを新規worktreeごとに実行する必要はない。以下は初回セットアップ、または
libghostty-vtのバージョンを上げるなどvendorそのものを更新する場合の手順（更新後は
`mise run daily:update`実行時にdev側からmain側へ同様にコピーされる）。

### 3-1. ghosttyのソースを取得する

`vendor/` は `.gitignore` 対象なので、各環境で取得する。

```bash
opensrc path ghostty-org/ghostty@v1.4.0   # 取得先パスが返る（タグはmise.tomlのghostty_ref）
```

取得したソースを `vendor/libghostty/` に配置する。

### 3-2. libghostty-vt をWindows向けにビルドする

**Zig 0.17.0以上が必要**（ghosttyのbuild.zig.zonが `minimum_zig_version = 0.17.0` を要求する。バージョンは`mise.toml`の`[vars]`の`zig_version`）。

```bash
mise run build:vendor:win
```

中身は次のコマンド:

```bash
cd vendor/libghostty
mise exec zig@0.17.0 -- zig build -Demit-lib-vt \
  -Dtarget=x86_64-windows-gnu \
  -Doptimize=ReleaseFast \
  --prefix "$PWD"
```

`-Dtarget=x86_64-windows-gnu` の **`-gnu` は必須**。
ghosttyのbuild.zigはWindowsターゲット時にABIをMSVCへ自動で切り替えるため、
省略するとWSL上に無いMSVCツールチェーンを要求されて失敗する。

生成物:

```
vendor/libghostty/bin/ghostty-vt.dll   ← 実行時に必要
vendor/libghostty/lib/ghostty-vt.lib   ← インポートライブラリ（使わない）
vendor/libghostty/include/             ← ヘッダ
```

macOSの `.dylib` と違い、**DLL本体は `lib/` ではなく `bin/` に出力される**点に注意。
Rust拡張もWindowsでは `vendor/libghostty/bin` を探す。

### 3-3. 同梱するConPTYを取得する

```bash
mise run fetch:conpty
```

`mise.toml`の`[vars]`にある`conpty_version`の版をNuGetからダウンロードし、`conpty_sha256`と照らし合わせてから
`vendor/libghostty/bin/`へ`conpty.dll`・`OpenConsole.exe`を置く。取得済みの版と同じなら何もしない。
版を上げるときは2つの値を一緒に書き換える。

どちらかが欠けているとOS標準のConPTYで起動し、OSC 133の位置ずれなどが起きる
（[ADR 0009](/adr/0009-bundle-new-conpty-via-relay-process-on-windows.md)）。

## 4. 起動する

WSL側のworktreeディレクトリ内で`mise run start`する（Windows側へ同期してバックグラウンドで`nsh run`する）。
止めるのは`mise run stop`。詳細は[アプリのビルド・実行手順](./nsh-build.md)の「コマンド」。

### wipにだけ別の設定を読ませる

永続化状態とIPCソケットはアプリ名別に分かれるが、設定ディレクトリ（`~/.config/niwaterm/`）は
wipとdailyで共有している。設定まわりの検証で`niwaterm.config.ts`を書き換えると普段遣い側にも
そのまま効いてしまうため、検証用の設定ディレクトリを`mise.local.toml`へ書いておく。

```toml
[env]
NIWATERM_WIP_CONFIG_DIR = 'C:\Users\<ユーザー名>\.config\niwaterm-wip'
```

`mise run start`が、wip起動時にだけこの値を`NIWATERM_CONFIG_DIR`としてWindows側へ渡す
（dailyには渡さないので普段遣いの設定は変わらない）。

パスは**Windows側のもの**で書く（TOMLのリテラル文字列`'...'`ならバックスラッシュのエスケープは不要）。
アプリはWindows実機で動くためWSL側のパスは見えず、`\\wsl.localhost\...`を指すリンクを置いても
ホットリロードが変更を拾えない。

中身はWindows側で用意する。`NIWATERM_CONFIG_DIR`を付けて`niwa init`を実行すると、
`niwaterm.config.ts`・`tsconfig.json`の雛形と補完用の型定義（`.niwaterm-types/`）ができる。
`node_modules`は要らない（`@niwaterm/config`はアプリ自身が解決する）。

```powershell
$env:NIWATERM_CONFIG_DIR = "$env:USERPROFILE\.config\niwaterm-wip"; niwa init
```

あとは`niwaterm.config.ts`を書き換えれば読み直される。実際に読まれている設定ディレクトリは
`niwa-dev config show`の先頭行（`config: <パス>`）で確認できる。

### `browser screenshot` が動かない（Bun本体の既知issue）

アプリはブラウザタブを撮れないので、`niwa browser screenshot`はCLI側がheadlessの`Bun.WebView`でページを開き直して撮る
（`apps/cli/src/capture-url.ts`）。Windowsではこれが次の例外で失敗する:

```
error: Failed to spawn Chrome (set BUN_CHROME_PATH, backend.path, or install Chrome/Chromium)
 code: "ERR_DLOPEN_FAILED"
```

`BUN_CHROME_PATH` にEdge/Chromeの実行ファイルパスを明示的に指定しても再現し、素のBunで`new Bun.WebView(...)`を呼ぶだけの最小再現でも同じエラーになる。
Bun本体のWindows版`Bun.WebView`（Chromeバックエンド）がChromeプロセスの起動に失敗する既知issue（[oven-sh/bun#29102](https://github.com/oven-sh/bun/issues/29102)）で、
niwaterm側での回避策は無い。

## 5. WSLディストロからniwaterm CLIを使う

niwatermはWSLディストロ（NixOS等）をシェルプロファイルとしてタブに開ける。そのタブ内から
`niwa` CLI（シェル統合のブランチ表示・エージェント統合のhooksが内部で呼び出す）を
使うには、以下の2つの対応が要る。

### 5-1. WSLディストロ内でも別途CLIセットアップが要る

CLI本体はWindows側リポジトリで`bun link`しても、WSLディストロは別のLinux環境なので
そちらには反映されない。**WSLディストロの中でも別途セットアップする**:

```bash
# WSLディストロ内で、対象のワークツリーのルートで実行
mise run cli:link
```

コマンド名はワークツリーによって変わる。

| ワークツリー          | コマンド        | 接続先の既定    |
| --------------------- | --------------- | --------------- |
| `main`（daily側）     | `niwa`      | niwaterm-daily  |
| それ以外（devなど）   | `niwa-dev`  | niwaterm-wip    |

**wipの動作確認では`niwa-dev`を使う**。`bun link`はパッケージ名(`@niwaterm/cli`)で登録するため、
複数のワークツリーから実行すると後勝ちで`niwa`を奪い合い、devで作業していても`niwa`が
daily側のソースを指したままになる（CLI側の変更が反映されていないことに気づきにくい）。
これを避けるため、wip側は`bun link`を使わず`niwa-dev`という別名の薄いラッパーにしている。

WSL側のソースを直接指すので、`niwa-dev`はワークツリーを更新すれば即座に反映される
（`niwa`側は`mise run daily:update`でmainへ取り込んだ時点で反映される）。
`niwa --version` / `niwa-dev --version`で疎通確認する。

WSL側の設定ディレクトリ（`~/.config/niwaterm`）の補完用型定義（`.niwaterm-types/`）は、アプリの起動時には
更新されない（アプリが同期するのはWindows側の設定ディレクトリだけ）。WSL側で`niwa init` / `niwa-dev init`を
実行すると、そのワークツリーの`.config-types-build/`からコピーされる。`.config-types-build/`は`mise run package`が
WSL側で作る。niwatermを更新して設定ファイルで型エラーが出たら、パッケージを作り直したあとに`niwa init`を実行し直す。

### 5-2. WSL→WindowsはTCPブリッジ経由で接続する

WSLディストロからは、Windows側アプリが開いているUnix domain socketへ
**直接は接続できない**。ソケットファイルは`/mnt/c/...`（9p/drvfs）越しにWSL側から見えるが、
`stat`すると`regular empty file`と出る（＝Linux側からはUnix domain socketとして認識されない）。
DrvFsはNTFS上にソケット等の特殊ファイルを表現できないため、これはWSL自体の制約であり、
niwaterm固有の問題ではない。

この制約を回避するため、サーバー（`apps/server/src/bridge.rs`）は
Windows限定で（GUIが`--bridge`を付けて起動する）、Unix domain socketに加えて**WSL用のTCPブリッジ**も追加でlistenする。
TCPの上でもUnix domain socketと同じフレーム・制御チャネルで話す:

- **待受先**: `0.0.0.0`ではなく、ループバック(`127.0.0.1`)と、WSL用Hyper-V仮想アダプタ
  （`vEthernet (WSL)`等、名前に`wsl`を含むもの）のIPv4アドレスに限定する。
  WSLからどちらに届くかはWSL2のネットワークモード次第で、ミラーモード
  （`.wslconfig`の`networkingMode=mirrored`）ならループバック、NATモード（既定）なら
  仮想アダプタのIPになるため、両方でlistenする。どちらもLANの他端末からは到達できない
  （`0.0.0.0`だと同一LAN上の他端末からも到達しうるため、意図的に避けている）
- **ポート**: 固定せずOSに割り当てさせる。固定ポートは他アプリと
  衝突しうるうえ、WSL2のミラーモードではWSL側のエフェメラルポート範囲と重なるとbindすらできない
  （[WSLミラーモードでTCPブリッジがlistenできず、CLIが繋がらない](/known-issues/wsl-mirrored-mode-breaks-tcp-bridge.md)参照）。
  割り当てられた実ポートは、状態ディレクトリ（`server.sock`と同じ場所）の`bridge-port`ファイルへ書き出す。
  複数アドレスでlistenする場合も番号は揃える（CLIが1つのポートだけ見れば済むようにするため）
- **認証**: ループバックには同じPCの別のユーザー・別のプロセスも繋げるので、サーバーは起動のたびに
  ランダムなトークンを作り、helloの`auth`に同じトークンが無い接続を`auth`の理由で断る。
  トークンは状態ディレクトリの`bridge-token`ファイル（そのユーザーしか読めない）へ`bridge-port`より先に書き、
  タブのシェルには`NIWATERM_BRIDGE_TOKEN`でも渡す。Unix domain socketはOSのファイルの権限で守られているので、
  トークンを求めない
- **接続元(WSL側)の判定**: `apps/cli/src/ipc-client.ts`が`/proc/version`の内容で
  WSL上かどうかを判定し、WSL上であればループバック→`/proc/net/route`のデフォルトゲートウェイ
  （＝NATモードでのWindowsホスト側アダプタのIP）の順にTCP接続を試す。ゲートウェイIPは
  WSL VM再起動のたびに変わりうるため、実行のたびに動的に読み直す（キャッシュしない）。
  ポート番号は、niwatermが起動したPTY内であれば`NIWATERM_BRIDGE_PORT`環境変数
  （サーバーが渡す自インスタンスの値）を優先し、未設定なら上記の`bridge-port`ファイルを読む
  （ソケットと違いただのregular fileなので、DrvFs越しでもWSLから読める）。トークンも同じく、
  `NIWATERM_BRIDGE_PORT`を使うときは`NIWATERM_BRIDGE_TOKEN`を、ファイルを読むときは`bridge-token`を読む。
  ファイルの場所はcmd.exeで`%APPDATA%`を解決してから`wslpath`でLinuxパスへ変換して求める
- **接続先インスタンスの切り替え**: `bridge-port`ファイル（およびUnix domain socket）を
  どのインスタンスから読むかは`NIWATERM_APP_VARIANT`で指定する（既定は`niwaterm-daily`）。
  ポートが動的なため、タブ外から開発中ビルドへ繋ぎたい場合はポート番号ではなくこちらを使う:
  `NIWATERM_APP_VARIANT=niwaterm-wip niwa ping`。
  この変数はniwaterm自身がPTYへも注入するので、タブ内から叩く分には指定不要。
  **ただしタブ内では`NIWATERM_BRIDGE_PORT`（自インスタンスのポート）も注入済みで、
  そちらがAPP_VARIANTによる解決より先に使われる**。そのため普段遣いビルドのタブ内から
  `NIWATERM_APP_VARIANT=niwaterm-wip`だけ付けても、接続先はそのタブのインスタンスのまま
  変わらない。別インスタンスへ繋ぐときは注入された変数をunsetする（タブ変数を扱うなら
  自タブ扱いを避けるため`NIWATERM_TAB_ID`も外す）。
  `niwa-dev`のラッパー（`mise run cli:link`が生成）は、wip以外のタブ内から叩かれたとき
  これらを自動で外して必ずniwaterm-wipへ繋ぐので、dailyのタブ内からでも`niwa-dev ping`だけでよい。
  どのインスタンスのタブ内かは`NIWATERM_SOCKET`のパス（アプリ名を含む）で見分ける。
  `NIWATERM_APP_VARIANT`は接続先を選ぶために手で付けられることがあるので、判定には使わない。
  wipのタブIDを明示して叩くときは`env -u NIWATERM_SOCKET NIWATERM_TAB_ID=<wipのtabId> niwa-dev ...`
  （`NIWATERM_SOCKET`が無ければ、渡した`NIWATERM_TAB_ID`は外さずに残す）。
  さらにCLIはTCPブリッジ越しのリクエストに狙っているアプリ名を載せ、別インスタンスは処理せずに断る
  （`x-niwaterm-expected-app-variant`ヘッダ。応答のアプリ名だけを確かめると、弾いた時点で別インスタンスが処理済みになるため）。
  実際にどちらへ繋がったかは、`ping`が返すpid（サーバーのプロセス）をWindows側のプロセス一覧と突き合わせ、
  そのプロセスのコマンドラインの`--app-variant`（`niwaterm-wip`/`niwaterm-daily`）で確認する

macOS・Windows実機（PowerShell等、WSL外）からの接続はUnix domain socketのみを使う。
WSL判定に該当しない限りTCPブリッジ側は使われない。

## トラブルシューティング

| 症状 | 原因・対処 |
| --- | --- |
| `zig build` が `does not meet the required build version of v0.17.0` で失敗 | Zig 0.16系以前を使っている。`mise exec zig@0.17.0 --` を使う |
| クロスビルドがMSVC関連で失敗する | `-Dtarget` に `-gnu` を付け忘れている |
| `nsh run`・`cargo test`でlibghostty-vtが見つからない | `.dll` は `lib/` ではなく `bin/` に出る。Windows側の`vendor/libghostty/bin/`に`ghostty-vt.dll`があるか確認する（`win:sync`が写す） |
| `browser screenshot` が失敗する | Bun本体のWindows版`Bun.WebView`の既知issue（上の「`browser screenshot` が動かない」）。niwaterm側の回避策は無い |
| WSLディストロのタブ内で`niwa`が`command not found` | WSLディストロには別途`bun link`が要る（「5-1. WSLディストロ内でも別途CLIセットアップが要る」参照）。Windows側リポジトリでのlinkとは独立 |
| WSLディストロのタブ内で`niwa ping`等が「アプリが起動していない可能性があります」「接続できませんでした」等で失敗する | 「5-2. WSL→WindowsはTCPブリッジ経由で接続する」参照。ブリッジのポートがbindできずlistenしていない可能性がある（[WSLミラーモードでTCPブリッジがlistenできず、CLIが繋がらない](/known-issues/wsl-mirrored-mode-breaks-tcp-bridge.md)参照） |

## 既知の差異・制約

- **アーキテクチャはx64のみ**
- **デフォルトシェルはPowerShell**（`powershell.exe -NoLogo`）。設定で変更できる
- PTYはOS標準のConPTYではなく、同梱した新しいConPTY（`conpty.dll`＋`OpenConsole.exe`）を使う。
  OS標準のConPTYは子の出力を描き直すため、OSC 133の位置ずれやAPCの欠落が起きる
  （[ADR 0009](/adr/0009-bundle-new-conpty-via-relay-process-on-windows.md)）
- ConPTYの仕様上、入力の `\r` → `\n` 変換（POSIXのICRNL相当）が行われない
- ConPTYは子プロセスの出力より前に短いVT初期化シーケンス（`\x1b[?9001h\x1b[?1004h...`）を出力する
- Windowsにはプロセスグループもシグナルも無いため、macOSで行っているSIGINT/SIGWINCHの補完送出は行わない
  （ConPTY側がCtrl+Cとサイズ変更を子へ伝える）
- キーバインドの既定値のうち、コピー・ペースト用の`direct`（prefix不要の即時ショートカット）だけOSで違う。
  macOSはCmd+C/V、WindowsはCtrl単独がターミナルの制御文字と衝突するため`ctrl+shift+c`/`ctrl+shift+v`
