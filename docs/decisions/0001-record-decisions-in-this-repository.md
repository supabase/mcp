---
status: proposed
date: 2026-12-17
applies-to: docs/decisions/
supersedes: none
superseded-by: none
authors: Supabase AI team
linear: none
---

# Record decisions in this repository

## Decision

We keep settled decisions about this repository in `docs/decisions/`, one short file per decision.

## How to apply

- Write a record when the decision meets the criteria in the [README](README.md).
- In other documents, link to the record by title. Do not repeat the decision.

**Enforced by:** Nothing yet. We check each pull request in review.

## Context

We kept decisions in pull request threads and issue comments. Contributors and their agents read the repository before changing code. They could not find those decisions there.

## Alternatives

- Keep decisions only in pull requests and issues. Readers have to search long threads to find out why we made a choice.
- Keep every record in the team's internal shared records. Outside contributors and their agents cannot read them.
- Keep all decisions in one file. Branches can conflict when both add entries at the end. Readers have to load every entry, including decisions we have superseded.

## Consequences

We list public decisions that span repositories by title only, so outside readers can see they exist but cannot read them.

Records need upkeep. Repeating what the code already shows gives us a second copy to maintain. We keep records short and state the rules.

We have no script to number or check records. Reviewers check them by hand.

## References

None.
