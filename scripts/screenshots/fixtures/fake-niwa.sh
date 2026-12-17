#!/usr/bin/env bash
# claudePromptJumpのcliの差し替え。本物のniwa claude prompt listの代わりに、固定のプロンプト一覧を返す
cat "$(dirname "$0")/claude-prompts.json"
