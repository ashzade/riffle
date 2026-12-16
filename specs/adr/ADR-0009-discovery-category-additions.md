# ADR-0009 — Discovery category additions from December 2026 trend research

Status: Accepted | Date: 2026-12-15 | Story: owner ruling recorded directly in chat
("Yes proceed with the additions", 2026-12-15); no epic | Supersedes: —

## Context — what was true in the repo when this decision was recorded

Evidence read at `594c288` (main), plus live Wikipedia API measurements on
2026-12-15. Trend evidence: `docs/hermes/2026-12-15/01-discovery-trend-research.md`.

- The discovery taxonomy is single-sourced in `src/data/curationConfig.ts:82–140`
  (`DISCOVERY_CATEGORIES`, 45 categories: Historical 12, Scientific 7,
  Biographical 8, Cultural 9, Crime 5, Disasters 4). The server re-exports it
  (`server/contentPool.ts:462–471`); the client rotation is a flatMap
  (`src/services/curationSources.ts:50`); the harvest loop iterates
  groups→categories (`server/contentPool.ts:1846–1850`), ≤3 pages/category/refresh,
  `cmtype=page` only — subcategories are structurally unreachable (266 subcats /
  6,641 articles measured 2026-12-13, card t_c6b8f749).
- The live pool (`data/contentPool.json`, 130 cards, measured 2026-12-15) carries
  focusTags Historical 44 / Cultural 44 / Biographical 25 / Scientific 6 plus 11
  legacy one-offs — including a single `CRIME AND_DECEPTION` variant tag and zero
  disasters tags. Crime and Disasters are effectively uncovered (1 and 0 cards).
- Trend signal (December 2026): con-artist/scam stories, mass-disappearance
  stories, and engineering/maritime-disaster stories dominate the discussion.
  Reddit was read via public web search (`site:reddit.com` — the agent-reach
  reddit channel is network-blocked, HTTP 403); YouTube via agent-reach (8
  queries, ~75 videos, all ok); web via built-in search (Exa rate-limited).
- `tests/curationConfig.test.ts` pins invariants, not exact lists (≥3 categories
  per group, `Category:` format, one group per category, no "List of…" entries,
  client/server parity) — additions stay green without test edits.
- Category sizes verified live 2026-12-15 (`prop=categoryinfo`): Confidence
  tricks 164 members/8 subcats; Maritime disasters 32/12; Mass disappearances
  33/4.
- The file's header block already records editorial decisions in this shape —
  including a skipped-category note with its reason (`src/data/curationConfig.ts:78–80`,
  `Category:Industrial disasters`). The additions follow that convention.

## Decision

Add three trend-verified categories to `DISCOVERY_CATEGORIES`, each verified to
exist, be member-rich, and be unique per group, with a dated header note
recording the trend basis and the two skips below:

- `Category:Confidence tricks` → CRIME_AND_DECEPTION
- `Category:Maritime disasters` → DISASTERS_AND_FAILURES
- `Category:Mass disappearances` → BIOGRAPHICAL_INTRIGUE

**In scope:**

- The three `DISCOVERY_CATEGORIES` entries + the header note (one story, one
  commit — the code side).
- This ADR + the trend-research pack (the docs side, landed ahead of the code
  story).

**Out of scope:**

- DNA cold-case categories (`Category:Forensic genetics`,
  `Category:Genetic genealogy`) — skipped; see Alternatives. The DNA-solve trend
  stays reachable through the existing `Category:Unsolved murders`.
- `Category:Unidentified flying objects` — skipped; members include "UFO
  conspiracy theories", which conflicts with the conspiracy exclusion recorded
  in the `curationConfig.ts` header.
- Subcategory recursion and the recency/sensitivity filter — separate
  follow-ups, both already recommended in `docs/v2/v2-categories.md`; this ADR
  adds evidence for both.
- `scripts/backfillArchive.ts` query lists and the `categoryToGroup` seed-display
  map (`server/contentPool.ts:612–643`) — not discovery paths; untouched.

## Consequences

**What must now be true:**

- Harvest rotation includes the three new categories (45→48 targets in the
  flatMap); Crime and Disasters gain discovery coverage.
- `tests/curationConfig.test.ts` stays green unmodified.

**What is no longer true:**

- Crime and Disasters are no longer effectively-uncovered groups; within-group
  variety grows and the flat target list skews slightly toward the three
  thinnest groups (Crime 5→6, Disasters 4→5, Biographical 8→9).

**What is not yet true:**

- Recent-victim articles can still surface from the new categories (Mass
  disappearances contains the 2014 Chibok schoolgirls kidnapping; Maritime
  disasters the 2024 Manila Bay oil spill; Confidence tricks the 2020 Twitter
  account hijacking) — only the existing quality and eligibility gates filter
  them until the recency/sensitivity filter lands. **Landed as `a632cee`
  (ADR-0011, 2026-12-15).**
- Subcategories of the new categories remain unreachable (the walker is
  `cmtype=page` only). **Landed one-level as `74831db` (2026-12-15, story
  t_0723c823).**

## Alternatives considered

- **`Category:Forensic genetics` → CRIME_AND_DECEPTION** (the DNA cold-case
  trend was the top r/UnresolvedMysteries signal). Rejected: its members mix
  named murder cases (recent-victim sensitivity, no recency filter yet) with
  technical stubs (DNA extraction, DNA phenotyping) that fail the narrative
  gates; the trend is already reachable through existing `Unsolved murders`
  articles, which is where the solve stories live. Revisit after the recency
  filter.
- **`Category:Unidentified flying objects` → SCIENTIFIC_PHENOMENON** (AARO
  released 81 UAP files 2026-12-11; a mirage "ghost ship" video went viral).
  Rejected: members include "UFO conspiracy theories" — the conspiracy
  exclusion is recorded editorial policy — and only 15 direct members.
- **Archaeological discoveries / Stone circles / Mining disasters** (the
  archaeology + megalith trend). Rejected: the walker sees direct members only —
  Archaeological discoveries has exactly 1, Stone circles 5 obscure, Mining
  disasters 13 including a recent-victim article (2026 Sorange coal mine
  disaster). Near-zero yield until subcategory recursion lands; that follow-up
  unlocks them.
- **Lost media / Industrial fires** (the internet-mystery trend). Rejected: 0
  members each — dead ends, verified 2026-12-15. (The header already records
  the same finding for `Category:Industrial disasters` at `:78–80`.)
- **Internet culture / Identity theft / Optical phenomena.** Rejected: too broad
  or off-narrative — 236 mostly non-narrative members; 43 modern/technical
  (account takeover, commercial lenders); 72 gemology/optics terms (Fata
  Morgana is not a member, so the mirage trend has no category home yet).
- **Missing pages** — Cold cases, Cover-up, Financial scams, Investment fraud,
  Megalithic tombs/structures, Prehistoric monuments, Mirage(s), Fata Morgana,
  Atmospheric optics, Internet phenomena: do not exist as Wikipedia categories
  (verified 2026-12-15); nothing to add.