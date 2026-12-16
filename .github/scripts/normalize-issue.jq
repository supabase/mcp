# IssueOps treats any ### as a section break, even at the start of an answer.
# Keep only form headings in the copy sent to the parser.
[.body[] | select(.id) | "### " + .attributes.label] as $headings
| $issue
| split("\n")
| map(rtrimstr("\r") | . as $line
    | if $headings | index($line) then . else gsub("#{3,}"; "##") end)
| join("\n")
