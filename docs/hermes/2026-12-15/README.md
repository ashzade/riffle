# Trend research pack — 2026-12-15

Created 2026-12-15 by a Hermes session, grounded in the repo at HEAD `594c288`
(branch `main`). No application source was modified.

## Files

| File | What it is |
|---|---|
| `01-discovery-trend-research.md` | What is trending on Reddit / YouTube / web (December 2026), candidate Wikipedia categories verified against the live API, recommended additions + skips + structural gaps |
| `02-new-group-proposals.md` | Evaluation of new top-level narrative groups — six hypotheses verified against the live Wikipedia API: LOST_INGENUITY proposed, CELESTIAL_ODDITIES conditional, four rejected. Awaits owner decision. |

## Outcome

Owner approved three additions on 2026-12-15 ("Yes proceed with the additions"):
`Category:Confidence tricks` → CRIME_AND_DECEPTION, `Category:Maritime
disasters` → DISASTERS_AND_FAILURES, `Category:Mass disappearances` →
BIOGRAPHICAL_INTRIGUE. Recorded in
`specs/adr/ADR-0009-discovery-category-additions.md`; the code side landed as
`343aecb` (`feat(curation): add 3 trend-verified discovery categories`, tests
green on main).

The follow-up evaluation of new top-level groups (`02-new-group-proposals.md`)
awaits an owner decision: LOST_INGENUITY (recommended), CELESTIAL_ODDITIES
(conditional on the subcategory-recursion fix), or hold.

## Channel status notes

- The agent-reach reddit channel was network-blocked (HTTP 403 "blocked by
  network security") — Reddit was read via public web search (`site:reddit.com`)
  instead.
- Exa web search (agent-reach `web`) was rate-limited — web trends came from
  built-in search.
- YouTube via agent-reach succeeded: 8/8 queries, ~75 videos, all `ok`.