---
type: Known Issue
title: "新しいワークツリーでbun run lintが型の解決に失敗する"
description: bun run lintの型チェックは、website/の依存とastro syncの生成物、nshが生成する型定義（apps/desktop/.nsh/）に頼る。どれもgitignoreで、無いとTS2307・tsconfigエラーで落ちる
---

# 新しいワークツリーでbun run lintが型の解決に失敗する

`bun run lint`は型チェックを兼ねる（`.oxlintrc.json`の`options.typeCheck`）が、型の一部はリポジトリに無く、各ワークツリーで生成する必要がある。ルートの`bun install`だけでは揃わない。

| 症状 | 足りないもの | 用意の仕方 |
| --- | --- | --- |
| `website/tsconfig.json`のtsconfigエラー、`astro`・`@astrojs/starlight`でTS2307 | `website/node_modules/` | `cd website && bun install` |
| `astro:content`でTS2307 | `website/.astro/`（Astroが生成する型） | `cd website && bunx astro sync` |
| `apps/desktop/tsconfig.json`のtsconfigエラー | `apps/desktop/.nsh/`（nshが生成する型定義） | WSLは`mise run win:pull-types`、macOSは`nsh run`・`nsh test`で生成される（[アプリのビルド・実行手順](../build/nsh-build.md)） |

gtrで作るワークツリーは、`.gtrconfig`の`postCreate`でwebsite/の2つを済ませる。
