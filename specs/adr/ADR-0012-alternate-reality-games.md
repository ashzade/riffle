# ADR-0012 — Alternate reality games: the 4th INTERNET_FOLKLORE category

**Status:** Accepted
**Date:** 2026-12-15
**Origin:** kanban t_7701ff54 — owner-dispatched card (2026-12-15), executing the
follow-up ADR-0010's deferral pre-committed to. Decision recorded by the
riffle-ops agent session; category measurements and sensitivity evidence verified
live against en.wikipedia.org the same day.
**Relates:** ADR-0009 (discovery-category additions), ADR-0010 (deferred the ARG
candidate — §Exclusions), ADR-0011 (harvest-time sensitivity filter — sibling
story t_6e63a57c; defense in depth, not a prerequisite for this category).

## Context

- Owner card (t_7701ff54, 2026-12-15): "I want Alternate reality games added as
  the 4th category for INTERNET_FOLKLORE, so that we have more content surface
  for internet-based mysteries and viral phenomena." The card also requires the
  sensitivity gate to "allow ARG content while still blocking living-person /
  streamer titles."
- ADR-0010 deferred exactly this category (ADR-0010 §Exclusions): "**Deferred:**
  Alternate reality games (46 pp / 2 subcats — Ben Drowned is a perfect folklore
  fit, but living-person members (Jay Bushman) and promotional-ARG skew; revisit
  as a follow-up if the owner wants a fourth category)." This ADR is that
  follow-up.
- **Verified live (2026-12-15, en.wikipedia API — reproduces ADR-0010's inherited
  numbers, not a copy):** `Category:Alternate reality games` = 46 pages / 2
  subcats (`Promotional alternate reality games`, `Tie-in alternate reality
  games`). The harvest walker reads direct pages only (`cmtype=page`), so the
  subcats stay unreachable (ADR-0009 structural gap #1); expected contribution
  is bounded by the 46 direct pages, ≤3 candidates per refresh.
- **Sensitivity analysis — all 46 direct titles triaged; the person-shaped and
  lore subsets probed live (leads + complete categories, 2026-12-15):**
  - Six living-person creator pages — Jay Bushman, Adrian Hon, Laura E. Hall,
    Maureen F. McHugh, Michael Acton Smith, Steve Peters (game designer) — all
    carry a `living` category (`Category:Living people`, plus missing-birth-year
    variants) → hard-rejected by `LIVING_PERSON_CATEGORY_RE`
    (`server/eligibility.ts:75`, checked at `:406–408`) and by the direct
    membership probe (`assessTopicSafety`, `server/wikiSafety.ts:318`).
  - Dave Szulborski — deceased (the article carries `Category:1957 births` +
    `Category:2009 deaths`; external sources corroborate 1957–2009). His lead is
    past tense ("was the first professional independent alternate reality game
    developer") → correctly passes as historical content: `DEAD_COPULA_RE`
    (`server/eligibility.ts:223`) disables both the present-tense gate (`:429`)
    and the strict fail-closed gate (`:449`). Year categories do not trip
    `LIVING_PERSON_CATEGORY_RE` (it matches only the token "living").
  - Jamie Kane — not a person page ("Jamie Kane is an alternate reality game
    created by the BBC"); its lead mentions "pop star", so the existing
    contemporary-figure ban rejects it (`server/contentPool.ts:925` →
    `isDisallowedContemporaryTopic`, `src/utils/snippetPipeline.ts:1589–1593`) —
    pre-existing over-block, unchanged by this ADR.
  - The lore/mystery core — Ben Drowned, Cicada 3301, Ong's Hat, Publius Enigma,
    Majestic, Lost Experience, What Happened in Skinner, Xi (alternate reality
    game), The Institute (2012 film), This House Has People in It, Who's Lila?,
    No Players Online — carries no biography evidence. Ben Drowned (verified):
    lead "is a three-part multimedia alternate reality game" matches no
    occupation regex (no strict or ambiguous occupation token); 24 categories,
    all work/fandom; zero `born|died` in the lead → passes every gate, including
    the person-shaped fail-closed strict gate (no biography evidence to reject).
  - "List of alternate reality games" → blocked by the existing `/list of/i`
    group pattern (`src/data/curationConfig.ts:204–209`).
  - None of the 46 titles matches any existing INTERNET_FOLKLORE exclusion
    pattern (addiction / disorder / sex position / list of,
    `src/data/curationConfig.ts:203–210`).

## Decision

Add `Category:Alternate reality games` as the 4th category of the
`INTERNET_FOLKLORE` group (`src/data/curationConfig.ts:180–184`; 58 → 59
discovery categories) with the **gate stack unchanged** — verified above to
already block living-person and streamer/celebrity titles inside this category.

**In scope:**

- The category entry, plus updating the group doc comment
  (`src/data/curationConfig.ts:104–105`, which currently records the ADR-0010
  deferral). The group label ("Internet Folklore", `:49`) is unchanged and
  already pinned.
- Tests pinning: membership + single-group ownership
  (`tests/curationConfig.test.ts:59`); exclusion-gate behavior for ARG samples
  (`tests/curationConfig.test.ts:189`); living-person gate behavior for ARG
  fixtures — a living-creator lead ("is an American transmedia writer and book
  author") rejected, a deceased-pioneer lead ("was the first professional
    independent … developer") passed, a fictional-lore lead ("is a three-part
  multimedia alternate reality game") passed. Deterministic fixtures from the
  verified leads; no live API in tests.

**Out of scope:**

- New exclusion patterns or name-based exceptions — none needed (verified);
  ADR-0010 rules living-person coverage "stays under the existing `isBiography`
  / ban logic — no new exceptions" (ADR-0010 §Decision).
- Subcategory recursion — the Promotional/Tie-in ARG subcats stay unreachable
  (ADR-0009 structural gap #1); the promotional-ARG skew ADR-0010 flagged lives
  in `Category:Promotional alternate reality games` and remains excluded.
- The generic harvest-time sensitivity filter (ADR-0011 — sibling story
  t_6e63a57c). Its `living people` category rule adds harvest-time defense in
  depth for creator pages; this category does not depend on it — every verified
  living member is already rejected by the eligibility gate.

## Consequences

### What must now be true

- The internet-folklore rotation includes ARG lore (Ben Drowned, Cicada 3301,
  Ong's Hat, Majestic, Lost Experience, …).
- Tests pin the 4th category and the gate behavior above. Parity invariants stay
  green with no extra edits: `DISCOVERY_TARGETS`
  (`src/services/curationSources.ts:50`) and `categoryToGroup`
  (`server/contentPool.ts:609`) derive from `DISCOVERY_CATEGORIES`, and the
  backfill gate already covers the group (`scripts/backfillArchive.ts:233`).

### What is no longer true

- "ARG deferred" — ADR-0010's deferral is executed here. (ADR-0010 stays
  Accepted; per `specs/adr/README.md` rules it is not rewritten.)

### What is not yet true (at record time)

- The code change and tests ship in the implementation story that follows this
  ADR (kanban t_7701ff54); this ADR records the decision ahead of the
  implementation.
- Subcat content (Promotional / Tie-in ARG) — pending ADR-0009 gap #1.
- Material pool growth is bounded: +≤3 candidates per refresh from 46 direct
  pages, further bounded by quality scoring (depth / langlinks / pageviews;
  harvest yield measured in card t_c6b8f749). The pending ADR-0011 harvest
  filter would add `living people` exclusion — extra creator-page coverage; this
  category does not wait for it.

## Alternatives considered

- **Keep the ADR-0010 deferral** — rejected: the owner explicitly asked for the
  4th category, and the deferral's blocking concern (living-person members) is
  verified handled by the existing gate stack.
- **Name-based exclusion patterns for ARG creators** (e.g. `/Jay Bushman/i`) —
  rejected: fragile, does not scale beyond this category, redundant with the
  Living-people probe and ADR-0011's `living people` rule, and against
  ADR-0010's no-new-exceptions rule.
- **Wait for the ADR-0011 filter to land first** — rejected: the eligibility
  gate already rejects every verified living member; the harvest filter saves
  API calls under 429 throttling and catches sibling articles, but is defense in
  depth, not a prerequisite. The two stories land independently.