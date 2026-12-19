#!/usr/bin/env bash
# PostToolUse(Edit|Write)フック: 編集したファイルを言語ごとに整形し、自動修正できずに残った
# エラーだけexit 2でClaudeへフィードバックする。
#   - src・packages・apps配下の.ts/.tsx: oxlint --fix → oxfmt → oxlint
#   - apps/desktop/ext/・packages/term/・packages/config-vm/・apps/server/配下の.rs: cargo fmt。clippyは重いのでここでは回さず、
#     応答の終わりにstop-rust-lint.shが回せるよう印を付けるだけにする
set -uo pipefail

command -v jq >/dev/null 2>&1 || exit 0

input=$(cat)
file=$(printf '%s' "$input" | jq -r '.tool_input.file_path // empty')
[ -z "$file" ] && exit 0
[ -f "$file" ] || exit 0

cd "$CLAUDE_PROJECT_DIR" || exit 0

lint_ts() {
	case "$file" in
	*/src/* | src/* | */packages/* | packages/* | */apps/* | apps/*) ;;
	*) exit 0 ;;
	esac

	local bin="$CLAUDE_PROJECT_DIR/node_modules/.bin"
	"$bin/oxlint" --fix "$file" >/dev/null 2>&1 || true
	"$bin/oxfmt" "$file" >/dev/null 2>&1 || true

	local out
	if ! out=$("$bin/oxlint" "$file" 2>&1); then
		echo "$out" >&2
		case "$out" in
		*".nsh/tsconfig.json"*)
			echo "apps/desktop/の型定義が無い。WSLなら mise run win:pull-types でWindows側から取り戻す" >&2
			;;
		esac
		exit 2
	fi
}

format_rust() {
	case "$file" in
	*/apps/desktop/ext/* | */packages/term/* | */packages/config-vm/* | */apps/server/*) ;;
	*) exit 0 ;;
	esac

	# 編集したファイルが属するクレート（最寄りのCargo.toml）を探す
	local dir manifest=""
	dir=$(dirname "$file")
	while [ "$dir" != "/" ] && [ "$dir" != "." ]; do
		if [ -f "$dir/Cargo.toml" ]; then
			manifest="$dir/Cargo.toml"
			break
		fi
		dir=$(dirname "$dir")
	done
	[ -z "$manifest" ] && exit 0

	# rustはmise.tomlの[tools]で入れており、hookの環境ではPATHに載っていないことがある
	local out
	if ! out=$(mise exec -- cargo fmt --manifest-path "$manifest" 2>&1); then
		echo "$out" >&2
		exit 2
	fi

	touch "$(git rev-parse --path-format=absolute --git-path niwaterm-rust-dirty)"
}

case "$file" in
*.ts | *.tsx) lint_ts ;;
*.rs) format_rust ;;
esac

exit 0
