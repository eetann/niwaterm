---
type: Runbook
title: macOSでのビルド・実行手順
description: macOS実機でniwatermを動かすための準備（libghostty-vtのローカルビルドと、vendorの更新が必要かの見分け方）
---

# macOSでのビルド・実行手順

macOSでniwatermを動かすための準備。アプリ本体のビルド・起動・パッケージのコマンドは[アプリのビルド・実行手順](./nsh-build.md)にまとめてあり、ここにはmacOS固有の準備を書く。

## 全体像

macOSはWindowsと違い、アプリ本体もlibghostty-vtもすべて**ローカル環境だけでビルドが完結する**（クロスコンパイル不要）。

```
opensrc でghosttyソース取得
  └─ zig build (ローカル) ──▶ vendor/libghostty/lib/libghostty-vt.dylib
                          └─▶ vendor/libghostty/include/
nsh run / nsh package  ← アプリのビルド・起動（mise run start / package）
```

## 1. 前提を整える

nsh・Rust・Xcodeのコマンドラインツールは[アプリのビルド・実行手順](./nsh-build.md)の「必要なもの」を参照。ほかに次のものが要る。

| ツール                           | 用途                                                                              | 確認コマンド                          |
| -------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------- |
| Bun                              | CLI・E2E・`scripts/`の実行                                                        | `bun --version`                       |
| mise                             | タスクの実行・Zigのバージョン管理                                                 | `mise --version`                      |
| Zig 0.17.0以上                   | libghostty-vtのビルド（`build.zig.zon` が `minimum_zig_version = 0.17.0` を要求する） | `mise exec zig@0.17.0 -- zig version` |

Zigはmiseがオンデマンドでインストールしてくれるので、事前に個別インストールする必要はない
（`mise exec zig@0.17.0 -- ...` の初回実行時に自動で入る）。
使うghosttyのリリースタグとZigのバージョンは`mise.toml`の`[vars]`（`ghostty_ref`・`zig_version`）にまとめてある。
ghosttyを上げるときは、新しいタグの`build.zig.zon`の`minimum_zig_version`に合わせて両方を見直す。

## 2. libghostty-vtをビルドする

`vendor/` は `.gitignore` 対象なので、**各環境・各clone先で自分でビルドする**必要がある。

### 2-1. ghosttyのソースを取得する

```bash
opensrc path ghostty-org/ghostty@v1.4.0   # 取得先パスが返る（タグはmise.tomlのghostty_ref）
```

初回は数分かかる（ghosttyリポジトリはそこそこ大きい）。

> `opensrc path` は一度取得済みだとキャッシュされたパスを即座に返すだけで、最新化はしない。
> タグ指定（`@v1.4.0`）ならタグごとに別のキャッシュになるので問題ないが、タグを付けずに
> `ghostty-org/ghostty`（main）を取った場合は古いままのことがある。mainを取り直すときは
> 先にキャッシュを消す:
>
> ```bash
> opensrc remove ghostty-org/ghostty
> opensrc path ghostty-org/ghostty
> ```

### 2-2. libghostty-vt をビルドする（vendor生成）

```bash
mise run build:vendor:mac
```

ghosttyソースの場所解決・ビルド・ビルド後のコード署名までこのタスクが行う。

> **手でビルドする場合は `-Doptimize=ReleaseFast` を必ず付けること**。zigの既定は `Debug` で、
> Debugビルドのlibghostty-vtは画面スクロール1行あたり約700µsかかる（ReleaseFastの1万倍以上）。
> ターミナルとしては致命的に遅く、PTY読み取りごと数百ms止まる
> （詳細: [/known-issues/libghostty-vt-debug-build-makes-scrolling-slow.md](/known-issues/libghostty-vt-debug-build-makes-scrolling-slow.md)）。
> 同じパスのdylibを差し替えるとdyldが記憶しているadhoc署名と食い違い、`dlopen`時に
> `SIGKILL (Code Signature Invalid)` で落ちるため、`codesign -f -s -` で署名し直すことも必要。

生成物:

```
vendor/libghostty/lib/libghostty-vt.dylib   ← 実行時に必要
vendor/libghostty/include/                  ← ヘッダ（packages/term/src/vt/ffi.rsと突き合わせる）
```

## 3. 起動する

```bash
mise run start
```

`start`タスクは現在のブランチからアプリ名を決め（`main`なら`niwaterm-daily`、それ以外は
`niwaterm-wip`）、`nsh run`をフォアグラウンドで動かす。Ctrl+Cで止まる。
wip/dailyの棲み分けとパッケージの作り方は[アプリのビルド・実行手順](./nsh-build.md)を参照。

## vendorの更新が必要かどうかの見分け方

`packages/term/src/vt/ffi.rs`がlibghostty-vtの新しいAPIに追随するコミットの後、
**手元の `vendor/libghostty` を再生成し忘れる**とコードとdylibのAPIがズレる。
実行時に読み込むので型チェックが効かず、存在しないシンボルを要求すると起動時に落ち、
構造体・enumの値がズレていると不正な値になって初めて気づく、という事故が起きやすい。

再生成が必要かどうかは、廃止/変更されたシンボルが手元のdylibにまだ残っているかで判断できる:

```bash
nm -gU vendor/libghostty/lib/libghostty-vt.0.1.0.dylib | grep ghostty_terminal
```

例えば `ghostty_terminal_mode_get` は将来的に `ghostty_terminal_get(DATA_MODE)` へ統合されて
廃止されている。このシンボルがまだ残っている＝手元のvendorがコードより古い、という合図になる。
併せてヘッダの関数シグネチャも確認できる:

```bash
grep -n -A3 "ghostty_terminal_new" vendor/libghostty/include/ghostty/vt/terminal.h
```

疑わしい場合は「1. 前提を整える」〜「2. libghostty-vtをビルドする」を最初からやり直す。

## トラブルシューティング

| 症状                                                                        | 原因・対処                                                                                 |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `zig build` が `does not meet the required build version of v0.17.0` で失敗 | Zig 0.16系以前を使っている。`mise exec zig@0.17.0 --` を使う                                   |
| `nsh run`・`cargo test`でlibghostty-vtが見つからない                        | 「2-2. libghostty-vt をビルドする」が未実施                                                |
| 起動はするがターミナル入出力がおかしい・即クラッシュする                    | vendorがコードより古い可能性が高い。上記「vendorの更新が必要かどうかの見分け方」で確認する |
| スクロールだけが極端に遅い・描画が引っ掛かる                                | vendorがDebugビルドになっている。`mise run build:vendor:mac` で作り直す                    |
| dlopen時に `SIGKILL (Code Signature Invalid)` で落ちる                      | dylibを手で差し替えた。`codesign -f -s - vendor/libghostty/lib/libghostty-vt.0.1.0.dylib`  |
| `opensrc path` が古いバージョンのソースを返しているように見える             | キャッシュ済みで最新化されていない。`opensrc remove ghostty-org/ghostty` してから取り直す  |

## 参考

- Windows向けの手順: [Windowsでのビルド・実行手順](./windows-build.md)（WSL側からのクロスビルドとWindows側への同期が要る点が異なる）
