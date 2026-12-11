---
id: MILESTONE-0018
title: Native Shell (nsh) への移行検討
status: planned
hidden: false
---


Electrobun（Bunメインプロセス＋WebView）から Native Shell（https://github.com/longbridge/nsh ）へ移るかを見極める。

## 動機

- macOSにバッテリー消費が大きいと判定される（TASK-0284）。ElectrobunはBunで動いている間、webview→bunのメッセージ受信を16ms間隔の常時ポーリングで行っており、上流の最新版でも変わらない。上流のメンテナは1人で、外部からのissue・PRに期待しないようREADMEで明言している
- ブラウザタブ（ネイティブWebView）を表示している間は、DOMで描いた右クリックメニューがその下に隠れる。TauriやElectronでもネイティブWebViewを重ねる構成は同じなので、乗り換えても解決しない。nshはデスクトップでメニューをネイティブのポップアップとして出すため、解決する見込みがある

## 進め方

- TASK-0293の試作（Windows）で、右クリックメニュー・ターミナル・設定ファイルの評価がいずれも成り立つと分かったため、移行タスク（TASK-0294〜0309）を積んだ
- TASK-0294（macOSでの確認と電力計測）を関門にする。ここで動機（macOSのバッテリー消費）が解消しそうにないと分かれば止める
- 機能を落とさないため、移行の実装より先に現行アプリへのE2Eテスト（TASK-0296・0297）と、純粋なロジックの切り出し・単体テスト（TASK-0298）を進める。E2Eが現行版とnsh版の両方で通ることを切り替え（TASK-0309）の条件にする
- 実際に移行の実装に入る場合は、devから専用のブランチを切って作業する（devで直接進めない）

## 2026-12時点の評価

- 作者（huacnlee）は長年OSSをメンテしてきた実績があり、longbridge（会社）の後ろ盾がある。外部PRも数時間でマージされる
- 一方で公開から2ヶ月で、毎週のようにRust APIの破壊的変更が入る。niwatermはターミナル描画をRust拡張で書くことになり、その影響を直接受ける。v1.0が出るか破壊的変更のペースが落ちるまでは試作止まりにする
- UIはTSX＋Tailwindで書けるがDOMではないため、React・shadcnの資産は使えない。JSはQuickJSで動くため、Bun.Terminal・bun:ffiも使えない
