#!/usr/bin/env bash
# Prints a JSON array of the test suites under plugins/: one entry per deno.json with a "test" task.
#   [{"plugin": "architecture", "dir": "plugins/architecture/skills/adr-draft", "name": "architecture: skills/adr-draft"}]
# Fixture, eval and node_modules folders are skipped: they hold test data, not suites.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

find plugins -name deno.json \
  -not -path '*/node_modules/*' -not -path '*/fixtures/*' -not -path '*/evals/*' -print0 |
  sort -z |
  while IFS= read -r -d '' config; do
    if jq -e '.tasks.test' "$config" >/dev/null; then
      dir=$(dirname "$config")
      plugin=$(cut -d/ -f2 <<<"$dir")
      rest=${dir#plugins/"$plugin"}
      jq -nc --arg plugin "$plugin" --arg dir "$dir" --arg name "$plugin: ${rest#/}" \
        '{plugin: $plugin, dir: $dir, name: (if $name | endswith(": ") then $plugin else $name end)}'
    fi
  done |
  jq -sc .
