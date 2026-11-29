# ADR — Architectural Decision Records

This directory is the decision record for SmartScroll. E04 opens it with
`ADR-0001-accessibility-posture.md`.

## When to write one

Write an ADR when a choice is expensive to reverse, is likely to be re-litigated later, or
constrains future work without an obvious source. Accessibility posture, storage boundaries, the
Gemini contract, and deploy topology all qualify. Routine implementation detail does not.

## House template

Follow the three-section structure established by `ADR-0001-accessibility-posture.md`:

1. **Header** — Status (`Proposed | Accepted | Superseded by ADR-NNNN`), date, the story that
   produced it, and any requirement it supersedes.
2. **Context** — the forces at work, with evidence. Every claim about current behaviour carries a
   `file:line` read from the repository at the commit the ADR lands on.
3. **Decision** — one sentence a reader can act on, followed by the scope it applies to stated as
   an inclusion list *and* an exclusion list.
4. **Consequences** — what the decision commits the project to, **including what is not true yet**.
   A decision that has been recorded but not implemented must say so, or a later reviewer will read
   the ADR as a conformance claim.
5. **Alternatives considered** — the options rejected and the reason each was rejected.

## Rules

- Keep them short. ADRs are read by agents at session start, so length costs context.
- Never rewrite an accepted ADR to change its meaning; supersede it with a new number.
- ADRs follow Conventional Commits and ride feature branches like any other spec change.
- Separate **verified numbers** from **inherited ones**. If a figure in an existing document cannot
  be reproduced, say so rather than repeating it (ADR-0001 does this for two contrast measurements).
