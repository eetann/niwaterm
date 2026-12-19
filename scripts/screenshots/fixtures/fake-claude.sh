#!/usr/bin/env bash
# Claude Codeの画面に似せた表示を出して居座る。スクリーンショット用の作り物で、何も実行しない
#   fake-claude.sh work     作業を終えて結果を報告したところ
#   fake-claude.sh blocked  コマンドの実行の許可を求めているところ
dim=$'\e[2m'; bold=$'\e[1m'; reset=$'\e[0m'
orange=$'\e[38;2;215;119;87m'; green=$'\e[32m'; gray=$'\e[90m'; cyan=$'\e[36m'; yellow=$'\e[33m'
printf '\e[?25l\e[2J\e[H'
cols=$(tput cols)
rule() { local line; printf -v line '%*s' "$cols" ''; printf '%s%s%s\n' "$gray" "${line// /─}" "$reset"; }

printf '%s✻%s %sClaude Code%s\n' "$orange" "$reset" "$bold" "$reset"
printf '%s  ~/ghq/github.com/eetann/niwaterm%s\n\n' "$dim" "$reset"

if [ "$1" = blocked ]; then
  printf '%s>%s ドキュメントサイトをビルドして、リンク切れがないか見て\n\n' "$gray" "$reset"
  printf '%s●%s ビルドしてリンクを確かめます。\n\n' "$orange" "$reset"
  rule
  printf ' %sBash command%s\n\n' "$bold" "$reset"
  printf '   bun run build\n'
  printf '   %sドキュメントサイトをビルドする%s\n\n' "$dim" "$reset"
  printf ' この操作を実行しますか？\n'
  printf ' %s❯ 1. Yes%s\n' "$cyan" "$reset"
  printf '   2. Yes, and don'"'"'t ask again for bun run build\n'
  printf '   3. No\n'
else
  printf '%s>%s サイドバーのBoard名の横に、作業フェーズのバッジを出したい。\n' "$gray" "$reset"
  printf '  設定でフェーズの一覧と色を決められるようにして\n\n'
  printf '%s●%s %sRead%s(packages/config/src/board.ts)\n' "$green" "$reset" "$bold" "$reset"
  printf '  %s⎿  Read 182 lines%s\n\n' "$dim" "$reset"
  printf '%s●%s %sUpdate%s(packages/config/src/board.ts)\n' "$green" "$reset" "$bold" "$reset"
  printf '  %s⎿  Updated with 24 additions and 2 removals%s\n\n' "$dim" "$reset"
  printf '%s●%s %sBash%s(bun test packages/core/board.test.ts)\n' "$green" "$reset" "$bold" "$reset"
  printf '  %s⎿  42 pass, 0 fail%s\n\n' "$dim" "$reset"
  printf '%s●%s 設定の %sboard.phases%s にフェーズの一覧を書けるようにしました。\n' "$orange" "$reset" "$cyan" "$reset"
  printf '  - 各フェーズは %sid%s・%slabel%s・%scolor%s を持ちます\n' "$cyan" "$reset" "$cyan" "$reset" "$cyan" "$reset"
  printf '  - %sniwa board phase set <id>%s でBoardのフェーズを切り替えます\n' "$cyan" "$reset"
  printf '  - サイドバーのBoard名の下に、色付きのバッジで出ます\n\n'
  printf '  テストは全部通っています。\n\n'
fi
rule
printf '%s>%s \n' "$gray" "$reset"
rule
printf '  %s⏵⏵ auto mode on%s %s(shift+tab to cycle)%s\n' "$yellow" "$reset" "$dim" "$reset"
# 居座る（プロンプトを出さない）
exec sleep infinity
