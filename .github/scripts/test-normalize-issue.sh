#!/usr/bin/env bash
set -euo pipefail

# A nested heading must not turn a complete answer into an empty field.
for heading in '### Steps' '#### Steps'; do
  issue="### How can we reproduce it?

$heading
1. Run the tool

### MCP client

VS Code"
  actual=$(yq -o=json . .github/ISSUE_TEMPLATE/problem.yml |
    jq -r --arg issue "${issue//$'\n'/$'\r\n'}" -f .github/scripts/normalize-issue.jq)
  diff -u <(echo "${issue/"$heading"/## Steps}") <(echo "$actual")
done
