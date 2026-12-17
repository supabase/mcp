# A repeated label can be part of an answer. Prefer the last occurrence
# with content before the next field. Keep unique labels in any order.
def field_index($lines; $next):
  if length == 1 then first
  else
    map(select(. < $next)) as $matches
    | $matches[-1] as $last
    | if $last != null and any($lines[$last + 1:$next][]; test("\\S")) then $last else $matches[0] end
  end;

# IssueOps treats any ### as a section break. Restore only the form headings.
[.body[] | select(.id) | "### " + .attributes.label] as $headings
| ($issue | split("\n") | map(rtrimstr("\r"))) as $lines
| ($lines | map(gsub("#{3,}"; "##"))) as $normalized

| reduce ($headings | reverse[]) as $heading (
    {lines: $normalized, next: ($lines | length)};
    .next as $next
    | ($lines | indices($heading) | field_index($lines; $next)) as $index
    | if $index != null then
        .lines[$index] = $heading | .next = $index
      end
  )
| .lines | join("\n")
