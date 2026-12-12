---
type: Known Issue
title: "新しいワークツリーでbun run lintが型の解決に失敗する"
description: bun run lintの型チェックは、Hutchが投影するElectrobunのSDK（.hutch/devkit/）、website/の依存とastro syncの生成物、nshが生成する型定義（apps/desktop/.nsh/）に頼る。どれもgitignoreで、無いとTS7016・TS2307・tsconfigエラーで落ちる
---

# 新しいワークツリーでbun run lintが型の解決に失敗する

`bun run lint`は型チェックを兼ねる（`.oxlintrc.json`の`options.typeCheck`）が、型の一部はリポジトリに無く、各ワークツリーで生成する必要がある。ルートの`bun install`だけでは揃わない。

| 症状 | 足りないもの | 用意の仕方 |
| --- | --- | --- |
| `electrobun/bun`・`electrobun/view`でTS7016、連鎖して`Parameter 'e' implicitly has an 'any' type`（TS7006） | `.hutch/devkit/`（`tsconfig.json`の`paths`が指すElectrobunのSDK） | `./node_modules/.bin/electrobun prepare` |
| `website/tsconfig.json`のtsconfigエラー、`astro`・`@astrojs/starlight`でTS2307 | `website/node_modules/` | `cd website && bun install` |
| `astro:content`でTS2307 | `website/.astro/`（Astroが生成する型） | `cd website && bunx astro sync` |
| `apps/desktop/tsconfig.json`のtsconfigエラー | `apps/desktop/.nsh/`（nshが生成する型定義） | WSLは`mise run nsh:pull-types`、macOSは`nsh run`・`nsh test`で生成される（[nsh版の手順](../build/nsh-build.md)） |

npmの`electrobun`パッケージ（2.x）はHutchを呼ぶだけの起動役で、`electrobun/*`のimportは型の無い`lib/moved.cjs`へ解決される。SDKの本体はHutchがプロジェクトの`.hutch/devkit/`へ投影するので、`tsconfig.json`の`paths`でそちらへ向けている。

WSLで`electrobun prepare`を流すと、最後に`cottontail: fatal runtime signal SIGSEGV`・`ConfigLoadFailed`で異常終了する。それでも`.hutch/devkit/api/`は投影されており、型チェックには足りる。

gtrで作るワークツリーは、`.gtrconfig`の`postCreate`で上の3つ（nsh以外）を済ませる。
