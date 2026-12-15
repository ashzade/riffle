# New Narrative Group Proposals — December 2026

**Status:** RULED 2026-12-15 — the owner approved LOST_INGENUITY,
CELESTIAL_ODDITIES, and INTERNET_FOLKLORE (the pack's rejection of the latter
was overridden, conditioned on maintaining content-sensitivity rules). Recorded
in `specs/adr/ADR-0010-new-narrative-groups.md`; implementation is a pi story.

Companion to `01-discovery-trend-research.md` (category additions within the
existing six groups — those landed in `343aecb`) and
`specs/adr/ADR-0009-discovery-category-additions.md`.

## Why this pack exists

The additions research was scoped to the existing six groups. This pack evaluates
whether any trend or coverage signal justifies **new top-level narrative groups**,
against four yardsticks:

1. **Product vision** (`PRODUCT.md`): "structural events and phenomena over
   celebrity biographies"; "intrigue without outrage, learning without the feeling
   of homework"; ≥5 grounded facts per topic; license-verified PD/CC media with
   visible attribution; no living pop celebrities; anonymous by default.
2. **Repo invariants** (`tests/curationConfig.test.ts`): every group needs ≥3
   discovery categories; every category belongs to exactly one group; client and
   server discovery sets must stay identical.
3. **Live Wikipedia verification** (en.wikipedia API, 2026-12-15): category
   existence, direct-member counts (the harvest walker reads direct pages only —
   subcategory recursion is a known structural gap, ADR-0009), and member samples
   screened for narrative fit, list-pages, and sensitivity.
4. **Harvest reality:** the December 2026 trend signals (con artists, engineering
   disasters, faked deaths, mass disappearances) were all absorbed into existing
   groups by the `343aecb` additions. The new groups below are therefore strategic
   taxonomy expansions, not trend chasers.

## Hypotheses evaluated (six)

| Hypothesized group | Verdict | Evidence (direct pages / subcats) |
|---|---|---|
| **LOST_INGENUITY** — lost knowledge & ancient technology | **PROPOSE** | 3 viable categories (below); strongest brand fit |
| **CELESTIAL_ODDITIES** — cosmic phenomena | **PROPOSE (conditional)** | 4 categories meet the ≥3 invariant, but 3 of 4 are subcat-rich/direct-thin — capped yield until the recursion fix lands |
| ABANDONED_PLACES — urbex / lost places | reject | Only 1 viable category (Urban exploration, 30/4); `Abandoned buildings`, `Abandoned homes`, `Abandoned places` are all missing pages; invariant needs ≥3; urbex media carry license risk (user-generated photos rarely PD/CC) |
| DEEP_OCEAN_ODDITIES | reject | Ocean exploration 5/6 (dead end); Underwater archaeology 28/3 but institutional content (advisory councils, legal conventions) and overlaps Ghost ships + Maritime disasters; `Deep-sea creatures` missing |
| CULTS_AND_CONTROL | reject | `Cults` is an empty shell (0/0); New religious movements 18/19 with Cargo cult overlap (already CULTURAL_LORE) and sensitive members; Mind control 42/8 mixed ("2 + 2 = 5"); living-person and litigation risk throughout |
| INTERNET_FOLKLORE | reject | Infrastructure exists (Internet culture 205/31; Internet memes 245/14) but content is off-brand: addiction discourse, viral-challenge list pages, misfiled entries ("69 (sex position)" under Internet memes); Lost media = 0 members (01 doc) |

## Proposal 1 — LOST_INGENUITY (recommended)

Candidate label: **"Lost Knowledge & Ancient Ingenuity"** (alt: "Lost Ingenuity").
Candidate ID: `LOST_INGENUITY`.

Verified categories (en.wikipedia, 2026-12-15):

- `Category:Ancient Greek technology` — **27 pages / 6 subcats**. Sample:
  Antikythera mechanism, Astrolabe, Automaton, Bellows. Strong narrative fit.
- `Category:Ancient Egyptian technology` — **38 pages / 7 subcats**. Sample:
  Aeolipile, Ancient Egyptian pottery/architecture, Baris (ship). Quality flag:
  contains a misfiled "Air conditioning" entry — the existing quality scoring and
  title gates should catch it.
- `Category:Traditional knowledge` — **58 pages / 8 subcats**. Mixed:
  wonder-adjacent (Ainu bark cloth, Brain tanning, Archaeoastronomy) alongside
  institutional members (Biological Diversity Act, 2002). It is the third
  category that satisfies the ≥3 invariant; its institutional members will be
  filtered by existing gates, or it can be replaced in a follow-up verification
  pass if the owner prefers a stronger third category.

**Vision fit:** pure phenomenon wonder ("how did they build it?") — structural
phenomena over people ✓; no victims, no living persons, no conspiracy surface ✓;
intrigue without outrage ✓; 5-fact floor easily met by artifact-heavy articles ✓.

**Media:** museum and artifact photography is abundant in PD/CC (metropolitan
museum open-access programs, British Museum CC0, Wikimedia Commons) ✓.

**Coverage tie-in:** the megalith/ancient-structure trend signal (01 doc), and the
content pool already carries one-off legacy tags (COMPUTATIONAL HISTORY — the
Antikythera mechanism is analog computing) that sit outside all six groups. That
is evidence of unmet demand, not speculation.

**Boundary rule vs HISTORICAL_MYSTERY:** unsolved / lost / mysterious framing →
HISTORICAL_MYSTERY; documented engineering, whether it survived or was lost →
LOST_INGENUITY. The category sets stay disjoint, so the one-group-per-category
invariant holds.

**Open items:** third-category quality (above); final label/ID; UI treatment of a
seventh group (client group rendering needs an audit during the story).

## Proposal 2 — CELESTIAL_ODDITIES (conditional)

Candidate label: **"Cosmic Oddities"** (alt: "Celestial Wonders").
Candidate ID: `CELESTIAL_ODDITIES`.

Verified categories:

- `Category:Solar phenomena` — **87 pages / 2 subcats** (walker-viable today).
  Quality flag: contains misfiled non-astronomical entries ("1988 Lubbock
  apparition of Mary").
- `Category:Comets` — 25 pages / 27 subcats.
- `Category:Meteorites` — 16 pages / 12 subcats. Sample includes template entries
  ("Template:Infobox meteorite") — the harvest loop must skip non-article
  namespaces (worth verifying during the story).
- `Category:Impact events` — 14 pages / 11 subcats.

Four categories satisfy the ≥3 invariant — but three of four are subcat-rich and
direct-thin, so the walker's direct-members-only limitation (ADR-0009 structural
gap #1) caps yield at ~3 cards per category per refresh until subcategory
recursion lands.

**Vision fit:** cosmic wonder ✓; PD NASA/ESA imagery ✓✓; no sensitivity surface ✓.

**Trend:** no fresh signal from the December 2026 round (no space queries were
run); demand evidence is indirect — pool legacy tags HELELENISTIC/ATMOSPHERIC
ASTROPHYSICS and EXTREME GEOPHYSICS sit outside all six groups.

**Prerequisite:** the subcategory-recursion fix (ADR-0009 gap #1) should land
before or with this group, or it under-yields.

**Excluded:** `Category:Unidentified flying objects` — conspiracy-theory members
conflict with the recorded exclusion policy (01 doc).

## What adopting a new group costs

- **Code surface:** `NARRATIVE_GROUPS` union + group metadata (label /
  displayLabel), `DISCOVERY_CATEGORIES` entries, rotation derivation
  (`DISCOVERY_TARGETS`, `categoryToGroup` derive automatically), client UI group
  rendering (audit needed), test invariant updates (parity sets).
- **Process:** ADR-0010 (Proposed → owner ruling → Accepted), then a pi story via
  the riffle-feature-handoff workflow.
- **Guardrails any new group must carry** (from `docs/v2/v2-categories.md` notes,
  which remain valid): `isBiography` + ban logic if the group can surface people;
  per-group "List of…" title gates; recency/sensitivity filter for
  crime/disaster-adjacent categories. Both proposals here surface no people —
  they are the lowest-risk expansion available.

**Note on a stale doc:** the "New groups worth considering" section in
`docs/v2/v2-categories.md` is a planning-era artifact — it lists
CRIME_AND_DECEPTION and DISASTERS_AND_FAILURES as prospective, and both were
adopted into the current six. Its guardrail notes remain valid; the candidate
list does not.

## Decision needed

1. Approve **LOST_INGENUITY** for ADR-0010 + implementation story? (recommended)
2. Approve **CELESTIAL_ODDITIES** — now, or after the recursion fix lands?
3. Or hold taxonomy expansion and re-evaluate after the recursion and
   sensitivity-filter gaps land?