# ADR-0010: Three new narrative groups — LOST_INGENUITY, CELESTIAL_ODDITIES, INTERNET_FOLKLORE

**Status:** Accepted (owner ruling via chat, 2026-12-15)
**Date:** 2026-12-15
**Decider:** Owner (Ash Zade) · **Author:** riffle-ops (Hermes)
**Relates:** ADR-0009 (discovery category additions — landed `343aecb`, released v1.10.0); `docs/hermes/2026-12-15/02-new-group-proposals.md` (evaluation pack); `docs/hermes/2026-12-15/03-taxonomy-hierarchy.md` (generated hierarchy view)

## Context

The evaluation pack (`02-new-group-proposals.md`) assessed six new top-level
group hypotheses against four yardsticks: product vision (`PRODUCT.md`), repo
invariants (`tests/curationConfig.test.ts`), live Wikipedia verification
(2026-12-15), and harvest reality. The owner ruling (verbatim, 2026-12-15):

> "Add both lost ingenuity and celestial oddities + internet folklore but
> maintain content sensitivity rules for this category."

The ruling (a) approves LOST_INGENUITY and CELESTIAL_ODDITIES, (b) overrides the
pack's rejection of INTERNET_FOLKLORE conditioned on maintaining content
sensitivity rules, and (c) drops the pack's sequencing condition for
CELESTIAL_ODDITIES (recursion fix first).

Evidence baseline at ruling time:

- 48 categories across six groups live on main (`src/data/curationConfig.ts` at
  `343aecb`); `tests/curationConfig.test.ts` 10/10 green; v1.10.0 tagged.
- The ≥3-categories-per-group invariant (`tests/curationConfig.test.ts`) forced
  INTERNET_FOLKLORE to find a third category — the pack had verified only two
  (Internet culture 205 pp / 31 subcats; Internet memes 245 pp / 14 subcats).
  Post-ruling verification (en.wikipedia API, 2026-12-15) identified
  `Category:Internet hoaxes` — **107 pages / 3 subcats** (Fake news,
  Lonelygirl15, Virus hoaxes), zero list pages in sample, clean narrative fit
  (Alan MacMasters hoax, Antifa supersoldiers, Baidu 10 Mythical Creatures,
  Henryk Batuta hoax).
- Full hierarchy generated from the live API: **9 groups / 58 categories / 411
  direct subcategories** (`03-taxonomy-hierarchy.md`).

## Decision

Add three narrative groups (six → nine groups; 48 → 58 categories).

### 1. LOST_INGENUITY — "Lost Knowledge & Ancient Ingenuity"

| Category | Direct pages | Subcats |
|---|---|---|
| `Category:Ancient Greek technology` | 27 | 6 |
| `Category:Ancient Egyptian technology` | 38 | 7 |
| `Category:Traditional knowledge` | 58 | 8 |

Boundary rule vs HISTORICAL_MYSTERY: unsolved / lost / mysterious framing →
HISTORICAL_MYSTERY; documented engineering, whether it survived or was lost →
LOST_INGENUITY. Category sets are disjoint, so the one-group-per-category
invariant holds.

### 2. CELESTIAL_ODDITIES — "Cosmic Oddities"

| Category | Direct pages | Subcats |
|---|---|---|
| `Category:Solar phenomena` | 87 | 2 |
| `Category:Comets` | 25 | 27 |
| `Category:Meteorites` | 16 | 12 |
| `Category:Impact events` | 14 | 11 |

Accepted with reduced yield: three of four categories are subcat-rich /
direct-thin, and the walker reads direct pages only — yield stays capped until
ADR-0009 structural gap #1 (subcategory recursion) lands. The owner explicitly
accepted this trade-off. Excluded: `Category:Unidentified flying objects` —
conspiracy-theory members conflict with the recorded exclusion policy.

### 3. INTERNET_FOLKLORE — "Internet Folklore"

| Category | Direct pages | Subcats |
|---|---|---|
| `Category:Internet culture` | 205 | 31 |
| `Category:Internet memes` | 245 | 14 |
| `Category:Internet hoaxes` (anchor, added by this ruling) | 107 | 3 |

### Sensitivity rules (hard requirement — "maintain content sensitivity rules")

Global rules (already in the pipeline; must keep applying to the new groups):

- "List of…" title gate (harvest loop skip — `server/contentPool.ts:1846–1920`).
- No living pop celebrities — `isBiography` + ban logic.
- Card text = unmodified source prose; ≥5 grounded facts; no stubs; no repeats.
- License-verified PD/CC media with visible attribution.
- No conspiracy-theory framing.

INTERNET_FOLKLORE-specific (new — implemented in the story):

- Harvest-time exclusion patterns for the group's three categories:
  addiction / mental-health discourse (e.g. "Internet addiction camp",
  "Internet addiction disorder"), sexual content (e.g. "69 (sex position)"
  misfiled under Internet memes), and list pages ("List of viral videos",
  "List of internet challenges", "List of viral music videos") are skipped at
  harvest.
- Living-person coverage of viral figures stays under the existing
  `isBiography` / ban logic — no new exceptions.

CELESTIAL_ODDITIES-specific:

- The harvest must skip non-article namespaces (`Category:Meteorites` contains
  "Template:Infobox meteorite" entries) — verified during the story.
- Misfiled non-astronomical entries ("1988 Lubbock apparition of Mary") are
  handled by existing quality scoring.

LOST_INGENUITY-specific:

- Institutional members of `Traditional knowledge` (e.g. Biological Diversity
  Act 2002) are filtered by existing quality gates; the category stays (it
  satisfies the ≥3 invariant and adds breadth).

### Exclusions (verified — recorded so they are not re-proposed)

- **Missing pages:** Creepypasta, Web culture, Deep web, Online subcultures,
  Brainwashing, Lunar phenomena, Prehistoric technology, Greek fire, Roman
  technology, Medieval technology.
- **Empty:** `Category:Online communities` (0 members); `Category:Cults` (0/0).
- **Content-rejected:** Internet slang (sexual content in sample — "Body count
  (sexual partners)", "/b/tard"); Virtual communities (institutional /
  platform-biased; Online support groups sensitivity surface; 2 list pages);
  Dark web (unverified — HTTP 429; crime-adjacent and off-brand regardless).
- **Deferred:** Alternate reality games (46 pp / 2 subcats — Ben Drowned is a
  perfect folklore fit, but living-person members (Jay Bushman) and
  promotional-ARG skew; revisit as a follow-up if the owner wants a fourth
  category).

## Consequences

- Rotation rebalances automatically: `DISCOVERY_TARGETS`
  (`src/services/curationSources.ts:50`) and `categoryToGroup`
  (`server/contentPool.ts:612–643`) derive from `DISCOVERY_CATEGORIES`.
- Code surface for the story: `NARRATIVE_GROUPS` union
  (`src/data/curationConfig.ts:17`), group label map (`:37`),
  `DISCOVERY_CATEGORIES` (`:93+`), backfill gate map
  (`scripts/backfillArchive.ts:223` — an exhaustive `Record<NarrativeGroup,…>`
  fails typecheck when a new group lacks an entry), client UI group rendering
  (audit during the story), and `tests/curationConfig.test.ts` parity
  invariants (derived — must stay green).
- New code: the INTERNET_FOLKLORE harvest exclusion gate (pattern list
  co-located with the group in `curationConfig.ts`, consumed by the harvest
  loop).
- **What is not yet true:** the groups do not exist in code until the pi story
  lands; the subcategory-recursion gap (ADR-0009 #1) is still open, so
  CELESTIAL_ODDITIES under-yields (~3 cards per category per refresh from
  direct pages) until then; the generic recency/sensitivity filter (ADR-0009
  #2) remains a separate story — the INTERNET_FOLKLORE exclusion gate is
  group-specific, not a platform-wide filter.
- Pool growth: 10 new categories × ≤3 pages per refresh ≈ up to 30 additional
  candidates per refresh cycle (against `TARGET_NEW_CARDS=36`).

## Alternatives considered

- **Hold (pack Option C)** — re-evaluate after the recursion and sensitivity
  gaps land. Owner rejected: approved now.
- **Recursion-first sequencing for CELESTIAL_ODDITIES** (pack condition) —
  owner rejected: add now, accept reduced yield.
- **Pack's rejection of INTERNET_FOLKLORE** ("off-brand: addiction discourse,
  viral junk") — owner overrode, conditioned on sensitivity rules. The
  junk-content evidence is addressed by (a) the exclusion gate, (b) Internet
  hoaxes as the anchor category, (c) existing quality scoring. The rejection
  stands on record; this ruling supersedes it.
- **Alternate reality games as the third internet category** — deferred
  (living persons + promotional skew) in favor of Internet hoaxes (107 pp,
  clean sample, zero list pages).
- **Replacing `Traditional knowledge`** (pack open item) — kept: satisfies the
  invariant; breadth outweighs institutional-member noise filtered by existing
  gates.