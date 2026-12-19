---
title: インストール
description: niwatermをソースからビルドして起動する手順（macOS・Windows）
---

niwatermには、まだインストーラーなどの配布物がない。使うにはソースコードからビルドする。対応しているのはmacOSとWindows（x64）。

アプリは[Native Shell（nsh）](https://github.com/longbridge/nsh)で作っており、ビルドにはnshとRustが要る。ターミナルの解析に使うライブラリのコンパイラ（Zig）などはmiseが自動で入れるので、下の表にあるものだけ用意すればよい。

## macOS

### 必要なもの

| ツール                                            | 確認コマンド      | 入れ方                                                            |
| ------------------------------------------------- | ----------------- | ----------------------------------------------------------------- |
| [Bun](https://bun.sh/)                            | `bun --version`   | 公式サイトの手順                                                  |
| [mise](https://mise.jdx.dev/)                     | `mise --version`  | 公式サイトの手順                                                  |
| [Rust](https://rustup.rs/)（stable）              | `cargo --version` | rustupで入れる。Homebrewのrustは古いことがあるので使わない        |
| nsh 0.10.1                                        | `nsh --version`   | `curl -fsSL https://nsh.dev/install.sh \| NSH_VERSION=v0.10.1 sh` |
| Xcode Command Line Tools                          | `cc --version`    | `xcode-select --install`                                          |
| [opensrc](https://github.com/vercel-labs/opensrc) | `opensrc --help`  | `bun add -g opensrc`（ghosttyのソース取得に使う）                 |

nshは版を固定して入れる。`nsh upgrade`で新しい版に上げると、niwatermをビルドできなくなる。

### ビルドして起動する

```sh
git clone https://github.com/eetann/niwaterm.git
cd niwaterm
mise trust
bun install
mise run build:vendor:mac
mise run start
```

- `mise trust` — リポジトリの`mise.toml`に書いたタスクを実行できるようにする
- `build:vendor:mac` — niwatermが使うライブラリをビルドする。初回はソースの取得に数分かかる
- `start` — アプリを開発モードで起動する。初回はアプリ全体のビルドで数分かかる

起動したコマンドは、アプリを開いているあいだ終わらない。止めるときはそのターミナルで`Ctrl+C`を押す。2回目以降の起動は`mise run start`だけでよい。

普段使いには、`mise run package`で作ったアプリ（`apps/desktop/.nsh/out/niwaterm-daily.app`）を開いてもよい。

## Windows

Windowsでは、ライブラリのビルドをWSL（Linux）側で行い、アプリのビルドと起動はWindows側で行う。コマンドはどちらもWSL側から実行する。

### 必要なもの

Windows側（PowerShell）で次を入れる。入れたあとはPATHを反映させるため、ターミナルを開き直す。

```powershell
winget install --id Oven-sh.Bun -e
winget install --id Git.Git -e
winget install --id Rustlang.Rustup -e
$env:NSH_VERSION = "v0.10.1"; irm https://nsh.dev/install.ps1 | iex
```

RustはMSVCのリンカを使うので、[Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/)の「C++によるデスクトップ開発」も入れる。

WSL側には、macOSの表のうちBun・mise・opensrcとrsyncを入れる。

### WSL側でライブラリを用意する

```sh
git clone https://github.com/eetann/niwaterm.git
cd niwaterm
mise trust
bun install
mkdir -p vendor/libghostty
cp -r "$(opensrc path ghostty-org/ghostty@v1.4.0)/." vendor/libghostty/
mise run build:vendor:win
mise run fetch:conpty
```

`fetch:conpty`は、Windowsのターミナルの出力を正しく受け取るためのライブラリ（ConPTY）を取得する。

### Windows側へコピーして起動する

WSL側のリポジトリ直下に`mise.local.toml`を作り、Windows側のコピー先を書く。コピー先は`C:\Users\<ユーザー名>\niwaterm-worktrees`で固定なので、`<ユーザー名>`だけ自分のものに置き換える。

```toml
[env]
NIWATERM_WIN_WORKTREES_ROOT = "/mnt/c/Users/<ユーザー名>/niwaterm-worktrees"
```

普段使いには、アプリをパッケージにしてタスクバーから起動する。WSL側で次を実行する。

```sh
mise run package
```

ソースとライブラリを`niwaterm-worktrees\niwaterm`へコピーし、Windows側でビルドしてパッケージを作る。初回はビルドに数分かかる。できあがるのは`C:\Users\<ユーザー名>\niwaterm-worktrees\niwaterm\apps\desktop\.nsh\out\niwaterm-daily\niwaterm-daily.exe`になる。

続けて、Windows側のPowerShellで次を実行し、これを指すショートカットをスタートメニューへ作る。

```powershell
powershell -ExecutionPolicy Bypass -File $env:USERPROFILE\niwaterm-worktrees\niwaterm\scripts\create-windows-shortcut.ps1
```

スタートメニューに出た`niwaterm-daily`を右クリックして、タスクバーにピン留めする。ショートカットを自分で作ってピン留めすると、起動したときにピン留めとは別のアイコンがタスクバーに増えるので、このスクリプトで作る。niwatermを開いたまま`mise run package`し直してもよく、新しい版は次に起動したときに使われる。

開発モードで起動するなら`mise run start`、止めるときは`mise run stop`を実行する。起動中のログは`/tmp/niwaterm-nsh-daily.log`に出る。

## 起動するアプリの名前

`mise run start`・`mise run package`は、`main`ブランチでは`niwaterm-daily`という名前でアプリを作る。それ以外のブランチでは開発中の変更を試すための`niwaterm-wip`になる。2つはワークスペースの保存先とCLIの接続先が別々なので、同時に起動しても干渉しない（設定ファイルはどちらも同じ`~/.config/niwaterm/`を読む）。普段使いには`main`ブランチのまま使えばよい。

## 次にやること

アプリが起動したら、[セットアップ](/niwaterm/getting-started/)で`niwa`コマンドを使えるようにし、設定ファイルを置くディレクトリを作る。画面の作りは[画面の構成](/niwaterm/concepts/)で説明している。
