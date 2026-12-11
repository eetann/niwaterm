---
type: Runbook
title: niwa CLI経由のE2Eテストを流す・足す
description: アプリをブラックボックスとしてniwa CLIで操作するE2Eテスト（e2e/）の実行方法、隔離の仕組み、テストを書くときの決まり
---

# niwa CLI経由のE2Eテストを流す・足す

`e2e/`のテストは、ビルド済みのアプリを起動して`niwa` CLIだけで操作・確認する。アプリの実装（RPC・内部の型）には触れないので、実装を差し替えても（Electrobun版からnsh版へ移るときなど）同じテストを流して結果を比べられる。

## 実行する

```sh
mise run e2e            # 全部
mise run e2e tabs popup # ファイル名の一部で絞る
```

- **ビルドはしない**。テスト対象はwipのビルド済みlauncherなので、アプリ側を変えたら先にビルドしておく（Windowsは`mise run win:build`、macOSは`mise run start`）。ビルドの出力先が複数残っているときは新しいほうを使い、隔離用の環境変数に未対応の古いビルドなら起動せずにエラーにする
- WSLからは自動でWindows側へ同期し、WindowsのBunで実行する。WSL上ではアプリを起動できないうえ、CLIが`NIWATERM_SOCKET`を見ずにTCPブリッジで既定のインスタンス（daily）へ繋がるため、ハーネスはWindows・macOS以外では起動を拒否する
- Windows・macOS上で直接流すなら`bun e2e/run.ts [ファイル名の一部...]`
- 起動中のwip・dailyはそのままでよい。テスト用のインスタンスは別に立ち上がり、終われば消える。テスト中はウィンドウが何度か開閉するので、その間は手元で操作しない（フォーカスを奪い合う）

### 環境変数

| 変数                 | 用途                                                                                             |
| -------------------- | ------------------------------------------------------------------------------------------------ |
| `NIWA_E2E_LAUNCHER`  | 起動する実行ファイル。別実装（nsh版など）を流すときに指定する。省略時はwipビルドのlauncherを探す |
| `NIWA_E2E_CLI`       | `niwa` CLIの起動コマンド（空白区切り）。省略時はこのリポジトリの`packages/cli`をBunで実行する     |
| `NIWA_E2E_KEEP`      | 付けると、テスト後に使い捨てディレクトリ（設定・状態・`app.log`）を消さずに残す                  |

失敗したときは、エラーに出る「最後の画面」（`tab capture`の内容）と、`NIWA_E2E_KEEP=1`で残した`app.log`を見る。

## 隔離の仕組み

テストファイルごとに`niwa-e2e-*`という一時ディレクトリを作り、アプリを次の環境変数付きで起動する。

- `NIWATERM_STATE_DIR` — IPCソケット・`workspaces.json`・ウィンドウ位置などの置き場所。既定ではアプリ名（`APP_VARIANT`）別の固定パスなので、同じwipビルドを2つ立ち上げると奪い合う
- `NIWATERM_CONFIG_DIR` — 設定ディレクトリ。ハーネスが`niwaterm.config.ts`を書く
- CLI側は`NIWATERM_SOCKET`で上のソケットを指す。起動元から`NIWATERM_*`は引き継がない（niwatermのタブ内から流しても、常用中のインスタンスへ繋がらないように）

electrobun devを経由せずlauncherを直接起動するのは、Hutchのグローバルなビルドロックで常用中のインスタンスとぶつかるため（[Hutchのロックの件](/known-issues/hutch-electrobun-release-lock-blocks-concurrent-dev.md)）。止めるときは起動したPIDから子孫ごと止める。プロセス名や実行パスで探すと、同じビルドで動いている手元のwipまで巻き込む。

別実装をこのテストに載せるには、上の2つの環境変数（`NIWATERM_STATE_DIR`・`NIWATERM_CONFIG_DIR`）を同じ意味で受け付ければよい。

## テストを書くときの決まり

- ファイルは`e2e/scenarios/*.e2e.ts`。`.test.ts`にしないのは、通常の`bun test`（単体テスト）に拾わせないため。`e2e/run.ts`が明示的なパスで`bun test`へ渡す
- `launchApp()`でインスタンスを立て、`app.niwa`（`e2e/harness/niwa.ts`）経由でCLIを叩く。1ファイルに1インスタンスを`beforeAll`で立て、ファイル内のテストは前のテストの状態を引き継いでよい
- 状態の確認は`niwa list --json`の結果で行う。CLIの表示用の出力（色・並び）には依存しない。新しく作ったIDは`pickId()`で`tab: tab-3`形式の出力から取る
- シェルの出力は固定のsleepで待たず、`waitForCapture`・`echoAndWait`で`tab capture`をポーリングする
- 起動するシェルはrcを読まない素のシェル（Windowsは`powershell.exe -NoProfile`、macOSは`bash --norc`）に固定している。打ち込むコマンドは両方で同じ結果になるものにする（`echo`など）
- `echoAndWait`は目印を`""`で分断して打ち込む（`echo abc""def`）。打ち込んだ行そのものが画面に出るので、分断しないと出力を待つ前に一致してしまう
- 設定を変えるテストは`launchApp({ config })`か`app.writeConfig()`を使う。JSONで表せる値だけを書ける
