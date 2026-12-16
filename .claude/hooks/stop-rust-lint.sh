#!/usr/bin/env bash
# Stopフック: この応答で.rsを編集していたら（post-edit.shが付けた印があれば）、
# mise run lint:rust（cargo fmt --check・cargo clippy）を1回だけ回し、
# 警告が出たらexit 2でClaudeへ差し戻す。
# 印は回す前に消す。直さずに止まろうとしたときに同じ警告で何度も差し戻さないため
set -uo pipefail

cd "$CLAUDE_PROJECT_DIR" || exit 0

flag=$(git rev-parse --path-format=absolute --git-path niwaterm-rust-dirty)
[ -f "$flag" ] || exit 0
rm -f "$flag"

if ! out=$(mise run lint:rust 2>&1); then
	echo "mise run lint:rust が失敗した（Rust拡張のclippy・rustfmt）:" >&2
	echo "$out" | tail -n 80 >&2
	exit 2
fi

exit 0
