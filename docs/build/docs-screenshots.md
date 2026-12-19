---
type: Runbook
title: ドキュメントサイトのスクリーンショットを撮り直す
description: トップページ・各ページの画像をスクリプト（scripts/screenshots/）で撮り直す手順と、シーンを足すときの決まり
---

# ドキュメントサイトのスクリーンショットを撮り直す

ドキュメントサイトの画像（`apps/website/public/screenshots/`のトップページ用と`apps/website/src/assets/jump-hint.png`）は、`scripts/screenshots/`のスクリプトで撮る。[E2Eテスト](./e2e-testing.md)と同じハーネスで隔離したniwatermを起動し、画面の組み立てはniwa CLI、CLIで届かない操作と撮影はWin32（`window.ps1`）で行う。UIを変えたら同じ構図で撮り直せる。

## 撮る

```sh
mise run docs:screenshots            # 全部
mise run docs:screenshots main cli   # シーン名の一部で絞る
```

- **WSLからだけ流せる**。撮影はWindows実機で行い、タブはWSLのシェルで開いてnvim・lazygitを動かすため（Windows側にはどちらも入れていない）
- テスト対象はE2Eと同じく`mise run package`で作ったwipのパッケージ。アプリを変えたら先にパッケージを作り直す
- 撮影中はウィンドウが前面に出て、キー入力とクリックを合成する。終わるまで手元で操作しない
- 撮れた画像だけがWindows側からこちらへ戻る。heroはffmpegでwebpへ変換する
- タブの中身はWSL側の作業ツリーと、そのディストロのシェル・nvim・lazygitの設定で決まる。lazygitの画面には撮った時点の変更が写るので、作業途中のものを写したくなければコミットしてから撮る
- 配色は`scripts/screenshots/theme.ts`。背景は不透明にしてある（透かすと後ろのウィンドウが写り込む）

### heroの背景の写真

heroはウィンドウを写真（`scripts/screenshots/assets/hero-background.jpg`）の上に重ねる。写真は[Unsplash](https://unsplash.com/photos/jADSDvEZJpM)（撮影: Marwan Abdalah、Unsplash License）のもので、無ければスクリプトが取得先のURLをエラーで出す。

## シーンを足す・直す

1回の起動を「シーン」と呼び、`scripts/screenshots/scenes/`に1ファイルずつ置いて`scenes/index.ts`へ並べる。1つのシーンから、切り抜きや直前の操作（`before`）を変えて何枚も撮れる（`main.ts`はトップページの5枚とジャンプヒントのページの画像を撮る）。

- ウィンドウの大きさ・切り抜きは物理ピクセルで書く。切り抜きの位置は、一度切り抜かずに撮って決める
- 画像の大きさを変えたら、`apps/website/src/components/home/FeatureCard.astro`の`sizes`（heroは`Hero.astro`の`width`・`height`）も揃える
- 起動時の最初のタブはホームで開くので、`shot.firstTab()`で取る（リポジトリへ移ってから返す）
- CLIで開けない画面は次の順で開く
  1. CLI（`tab hover reveal`でホバーボタンを開いたままにする、など）
  2. 設定の`niwa.on("bell")`から呼ぶ。タブで`printf '\a'`を打って鳴らす（`template.ts`）
  3. `shot.window.keys("ctrl+b f")`でアプリのキー割り当てを押す。`SendKeys`はアプリまで届かないことがあるので`keybd_event`で送っている
- 実物を動かせないもの（Claude Code）は`scripts/screenshots/fixtures/`の作り物を`cat`する。プロンプトの目次は`claudePromptJump`の`cli`を、固定の一覧を返すスクリプトへ差し替えて出す
- タブの中で`niwa`を叩くときは、注入された`NIWATERM_BRIDGE_PORT`があることを確かめてから叩く（`cli.ts`）。WSLのCLIはこれが無いと常用中のniwaterm-dailyへ繋がる
