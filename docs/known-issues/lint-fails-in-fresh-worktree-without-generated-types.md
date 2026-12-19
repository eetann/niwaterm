---
type: Known Issue
title: "新しいワークツリーでbun run lintが型の解決に失敗する"
description: bun run lintの型チェックは、apps/website/の依存とastro syncの生成物、nshが生成する型定義（apps/desktop/.nsh/）に頼る。どれもgitignoreで、無いとTS2307・tsconfigエラーで落ちる
---

# 新しいワークツリーでbun run lintが型の解決に失敗する

`bun run lint`は型チェックを兼ねる（`.oxlintrc.json`の`options.typeCheck`）が、型の一部はリポジトリに無く、各ワークツリーで生成する必要がある。ルートの`bun install`だけでは揃わない。

| 症状 | 足りないもの | 用意の仕方 |
| --- | --- | --- |
| `apps/website/tsconfig.json`のtsconfigエラー、`astro`・`@astrojs/starlight`でTS2307 | `apps/website/node_modules/` | `cd apps/website && bun install` |
| `astro:content`でTS2307 | `apps/website/.astro/`（Astroが生成する型） | `cd apps/website && bunx astro sync` |
| `apps/desktop/tsconfig.json`のtsconfigエラー | `apps/desktop/.nsh/`（nshが生成する型定義） | WSLは`mise run win:pull-types`、macOSは`nsh run`・`nsh test`で生成される（[アプリのビルド・実行手順](../build/nsh-build.md)） |

gtrで作るワークツリーは、`.gtrconfig`の`postCreate`でapps/website/の2つを済ませる。
