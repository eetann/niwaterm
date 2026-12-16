---
type: ADR
title: "ADR 0010: アプリの基盤をElectrobunからNative Shell（nsh）へ移す"
description: macOSでのバッテリー消費とWebViewに隠れるメニューを解消するため、アプリの基盤をElectrobun（Bun＋WebView）からNative Shell（TSX＋Rust拡張）へ移し、Electrobun版を撤去する意思決定
---

# ADR 0010: アプリの基盤をElectrobunからNative Shell（nsh）へ移す

## Status

Accepted

## Context

niwatermは[Electrobun](https://github.com/blackboardsh/electrobun)で作っていた。メインプロセスはBun（Bun Worker）で動き、PTYは`Bun.Terminal`、libghostty-vtは`bun:ffi`で呼び、画面はWebView上のDOM（React＋Tailwind＋shadcn/ui、ADR 0003）で描いていた。

この構成で、基盤そのものに起因する問題が2つ残っていた。

- **macOSにバッテリー消費が大きいと判定される**。ElectrobunはBunで動いている間、WebView→Bunのメッセージ受信を16ms間隔の常時ポーリングで行う。アイドル中もbunプロセスが約70回/秒の割り込みで起きる。上流の最新版でも変わらず、メンテナは1人で、外部からのissue・PRに期待しないようREADMEで明言している
- **ブラウザタブの上に右クリックメニューが出せない**。ブラウザタブはネイティブのWebViewを重ねて表示しており、DOMで描いたメニューはその下に隠れる。TauriやElectronでもネイティブのWebViewを重ねる構成は同じなので、乗り換えても解決しない

### 解決したい課題

- アイドル中（背面・カーソル点滅中）の起床回数とCPU時間を、ターミナルとして妥当な水準まで下げる
- ブラウザタブ・customViewを表示したまま、メニュー・ダイアログをその上に出す
- 既存の機能（ターミナル描画・IME・設定ファイル・CLIとのIPC・WSL対応）を落とさない

### 検討した選択肢

- A: Electrobunのまま、ポーリングを自前のパッチで止める
- B: Tauri・Electronへ移る
- C: [Native Shell（nsh）](https://github.com/longbridge/nsh)へ移る。UIはTSX（QuickJSで動く）で書き、ネイティブの処理はRust拡張（nshm）に置く。メニュー・ダイアログはネイティブのポップアップとして出る

### 各選択肢の評価

試作（nshでターミナル1枚＋WebView1枚＋右クリックメニュー）を、Windows実機とmacOSで動かして比べた。

| 観点 | A: Electrobunにパッチ | B: Tauri・Electron | C: nsh |
| --- | --- | --- | --- |
| アイドル時の電力（macOS） | 上流の作りに手を入れ続ける必要があり、追従の負担が大きい | Electronは常駐プロセスが多い。Tauriは未計測 | 背面でCPU 0.00%・Idle Wake Ups 0回/秒（Electrobun版は0.15〜0.24%・6.5〜18回/秒） |
| WebViewの上のメニュー | 解決しない | 解決しない（WebViewを重ねる構成は同じ） | ContextMenu・Popover・DialogがWebViewの上に出る（Windows・macOS） |
| 上流の継続性 | メンテナ1人、外部の貢献を受け付けない | 成熟している | 企業（longbridge）の後ろ盾があり外部PRも速く入るが、公開から2ヶ月で毎週のようにRust APIの破壊的変更が入る |
| 既存のUI資産（React・shadcn/ui） | そのまま使える | そのまま使える | 使えない（DOMではなくnshのTSX） |
| Bun API（`Bun.Terminal`・`bun:ffi`・設定ファイルでの`Bun.spawn`） | そのまま使える | 作り直し（Node.js・Rust） | 使えない。PTY・libghostty-vtはRust拡張へ、設定ファイルは専用のQuickJSで評価する |

## Decision

**アプリの基盤をnshへ移し、移行後はElectrobun版のコード・依存・ビルド手順を撤去する。**

### 1. 層の分け方

```
apps/desktop/（nsh）
├── TSX（QuickJS）   画面・状態の配線。src/core/の純粋なロジックを呼ぶ
└── ext/niwaterm-native/（Rust拡張）
      PTY（ConPTY・制御端末）・libghostty-vt・IPCサーバー・設定VM・状態ファイル
src/core/            アプリの実装に依存しないロジック（Electrobun版から引き継ぐ）
packages/cli         niwa CLI（Bun）。IPCソケット越しに話すだけなので変えない
```

- Electrobun版のうちBun・DOMに依存しないロジックは`src/core/`に切り出してあったので、そのままnsh版のTSXから使う
- Bunでしか動かなかった処理（PTY・FFI・ソケットの待ち受け・ファイル）はRust拡張へ移す

### 2. 設定ファイルの扱い

設定ファイル（`niwaterm.config.ts`）はBunではなく、Rust拡張の中の設定専用のQuickJSで評価する。アプリのVMはrelease版で`eval`・`Function`が使えないため、TypeScriptはoxcで型を剥がして読む。

- 書き方（`@niwaterm/config`の`defineConfig`・`niwa.*`のAPI）は変えない
- `Bun.spawn`・`node:*`などBun・Node.jsにしか無いAPIは使えなくなる。外部コマンドは`niwa.shell.run`を使う

### 3. 互換を保つもの

- 設定ディレクトリ・状態ディレクトリ（`workspaces.json`など）・IPCソケットの場所と形式は変えない。CLI・シェル統合・エージェント統合のhookはそのまま動く
- wip/dailyの棲み分け（アプリ名・ブランチでの判定）も変えない

### 4. 移行の進め方

移行前に現行アプリへのE2E（`niwa` CLIだけで操作するテスト）を用意し、Electrobun版とnsh版の両方で通ることを切り替えの条件にした。dailyをnsh版で常用して問題が無いことを確かめてから、Electrobun版を撤去する。

### 採用理由

- 動機だったmacOSのバッテリー消費が、試作の段階で背面ほぼゼロまで下がった
- WebViewの上のメニューは、ネイティブのWebViewを重ねる限りTauri・Electronでも解決せず、ネイティブのポップアップを持つnshでしか解決しない
- 上流の破壊的変更は多いが、外部PRが受け入れられるので、詰まったときに直しを送れる

## Consequences

### Positive

- アイドル中の起床回数・CPU時間がほぼゼロになり、macOSでバッテリー消費が大きいと判定されなくなる
- ブラウザタブを表示したまま、右クリックメニュー・ダイアログが使える
- ターミナル描画・PTY・IPCがRust拡張にまとまり、Bun Workerでネイティブのコールバックが発火しない問題（ConPTYの中継exeを挟んでいた理由）が無くなる

### Negative

- React・shadcn/ui・Storybookの資産を捨て、UIをnshのTSXで書き直す（ADR 0003はこの決定で置き換わる）
  - → 色・寸法のトークンの考え方は引き継ぎ、nshのテーマ（`apps/desktop/theme/app-theme.ts`）へ移す（`.agents/rules/ui-styling.md`）
- nshのRust APIは毎週のように壊れ、niwatermのRust拡張が直接影響を受ける
  - → nshの版を`nsh.json`・`Cargo.toml`で固定し、上げるときは手順（`docs/build/nsh-build.md`の「nshのバージョンを上げる」）に沿ってE2Eまで流す
- 設定ファイルで`Bun.spawn`・`node:*`が使えなくなる（利用者への破壊的変更）
  - → `niwa.shell.run`などniwa APIで代わりを用意し、ドキュメントサイトの設定のページで断る
- WSLではアプリをビルドできず、Windows側のnsh・cargoを呼ぶ
  - → miseのタスクがWindows側への同期とビルドを1コマンドで行う

### Risks

- nshの開発が止まる、または方針が大きく変わる
  - → ロジックは`src/core/`、ネイティブの処理はRust拡張に寄せてあり、nshに依存するのはTSXの画面の層に留まる。乗り換えるときもE2Eで振る舞いを確かめられる
- Windowsでは起床回数がGPUドライバ（NVIDIA）のスレッドで下がり切らない
  - → D3Dを使う他のアプリでも同じで、nsh・niwatermの側では対処しない

## Notes

### 参考資料

- [Native Shell（nsh）](https://github.com/longbridge/nsh)
- [ADR 0003: UIにReact + Tailwind CSS + shadcn/uiを導入する](./0003-adopt-react-tailwind-shadcn-for-ui.md)（この決定で置き換わる）
- [ADR 0009: WindowsのPTYは、同梱した新しいConPTYを中継プロセス経由で使う](./0009-bundle-new-conpty-via-relay-process-on-windows.md)（同梱するConPTYは引き継ぎ、中継exeは要らなくなる）
- [アプリのビルド・実行手順](/build/nsh-build.md)
