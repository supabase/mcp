#!/usr/bin/env bash
set -euo pipefail

check_answer() {
  local actual
  local issue="### How can we reproduce it?

$1

### MCP client

VS Code"
  actual=$(yq -o=json . .github/ISSUE_TEMPLATE/problem.yml |
    jq -r --arg issue "${issue//$'\n'/$'\r\n'}" -f .github/scripts/normalize-issue.jq)
  diff -u <(echo "${issue/"$1"/$2}") <(echo "$actual")
}

check_answer '### Steps' '## Steps'
check_answer '#### Steps' '## Steps'
check_answer '### MCP client' '## MCP client'
check_answer $'Run the tool\n### How can we reproduce it?' $'Run the tool\n## How can we reproduce it?'
