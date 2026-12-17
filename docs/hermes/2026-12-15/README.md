# Trend research pack — 2026-12-15

Created 2026-12-15 by a Hermes session, grounded in the repo at HEAD `594c288`
(branch `main`); file 03 was generated from the live Wikipedia API against
`eaaed38`. No application source was modified.

## Files

| File | What it is |
|---|---|
| `01-discovery-trend-research.md` | What is trending on Reddit / YouTube / web (December 2026), candidate Wikipedia categories verified against the live API, recommended additions + skips + structural gaps |
| `02-new-group-proposals.md` | Evaluation of new top-level narrative groups — six hypotheses verified against the live Wikipedia API. Ruled 2026-12-15: three groups approved (ADR-0010). |
| `03-taxonomy-hierarchy.md` | Generated hierarchy view: 9 groups / 59 discovery categories / 411 direct subcategories (live Wikipedia API, 2026-12-15; 58 at generation, +ARG per ADR-0012), including the three ADR-0010 groups. |

## Outcome

Owner approved three additions on 2026-12-15 ("Yes proceed with the additions"):
`Category:Confidence tricks` → CRIME_AND_DECEPTION, `Category:Maritime
disasters` → DISASTERS_AND_FAILURES, `Category:Mass disappearances` →
BIOGRAPHICAL_INTRIGUE. Recorded in
`specs/adr/ADR-0009-discovery-category-additions.md`; the code side landed as
`343aecb` (`feat(curation): add 3 trend-verified discovery categories`, tests
green on main) and shipped in v1.10.0.

The follow-up evaluation of new top-level groups (`02-new-group-proposals.md`)
was ruled on 2026-12-15: the owner approved **LOST_INGENUITY**,
**CELESTIAL_ODDITIES**, and **INTERNET_FOLKLORE** — the pack's rejection of the
last was overridden, conditioned on maintaining content-sensitivity rules
(INTERNET_FOLKLORE gets a harvest-time exclusion gate: addiction /
mental-health discourse, sexual content, list pages, living-person coverage).
Recorded in `specs/adr/ADR-0010-new-narrative-groups.md`; the full hierarchy
was generated in `03-taxonomy-hierarchy.md` (9 groups / 59 categories / 411
subcategories; 58 at generation, +ARG per ADR-0012). Implementation landed as `6e143ce` (`feat(curation): add 3 new
narrative groups`, tests 11/11 green); the v1.11.0 release is cut by CI.

## Channel status notes

- The agent-reach reddit channel was network-blocked (HTTP 403 "blocked by
  network security") — Reddit was read via public web search (`site:reddit.com`)
  instead.
- Exa web search (agent-reach `web`) was rate-limited — web trends came from
  built-in search.
- YouTube via agent-reach succeeded: 8/8 queries, ~75 videos, all `ok`.