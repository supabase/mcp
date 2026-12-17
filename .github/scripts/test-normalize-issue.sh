#!/usr/bin/env bash
set -euo pipefail

check_issue() {
  local issue=$1 expected=$2 actual
  actual=$(yq -o=json . .github/ISSUE_TEMPLATE/problem.yml |
    jq -r --arg issue "${issue//$'\n'/$'\r\n'}" -f .github/scripts/normalize-issue.jq)
  diff -u <(echo "$expected") <(echo "$actual")
}

check_answer() {
  local issue="### How can we reproduce it?

$1

### MCP client

VS Code"
  check_issue "$issue" "${issue/"$1"/$2}"
}

check_answer '### Steps' '## Steps'
check_answer '#### Steps' '## Steps'
check_answer '### MCP client' '## MCP client'
check_answer $'Run the tool\n### How can we reproduce it?' $'Run the tool\n## How can we reproduce it?'

reordered=$'### MCP client\n\nVS Code\n\n### How can we reproduce it?\n\nRun the tool'
check_issue "$reordered"$'\n### How can we reproduce it?\nMore steps' \
  "$reordered"$'\n## How can we reproduce it?\nMore steps'
