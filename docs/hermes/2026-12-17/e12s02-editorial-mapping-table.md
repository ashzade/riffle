# e12s02 — editorial mapping table (PROPOSAL, owner approval required)

Status: **PROPOSAL — ADR-0013 D12 gate. Nothing in this table has been written.**
Phase A (mechanical repairs: `Category:` prefix re-adds + source-marker → group-level)
is separate, needs no approval, and is applied by riffle-ops after review.

Source of counts: live serving-set audit `2026-12-17T15:49:04.195Z` (archive-only mode, 946 servable cards; 400 cards across 60 editorial-candidate parents).
Every mapping target below was verified against `src/data/curationConfig.ts` `DISCOVERY_CATEGORIES` (exact match) and appears as a canonical parent on live cards.

## Decisions

| # | Proposal | Cards | Maps to (canonical, current count) | Rationale |
|---|----------|-------|-------------------------------------|-----------|
| M1 | Pseudoscience → Fringe science | 196 | Category:Fringe science (17 → 229) | Pseudoscience is the archetype of fringe science; closest canonical topic. 17 → 229. |
| M2 | Fringe-adjacent science → Fringe science | 16 | Category:Fringe science (same target as M1) | Direct hyponyms / clearly-fringe science topics. |
| M3 | Obsolete/disproved theory variants → Obsolete scientific theories | 15 | Category:Obsolete scientific theories (17 → 32) | Direct hyponyms of the canonical obsolete-theories topic. 17 → 32. |
| M4 | Science forgery → Hoaxes in science | 4 | Category:Hoaxes in science (30 → 34) | Forged finds are hoaxes; canonical topic already carries 30 cards. 30 → 34. |
| M5 | ARG subtypes → Alternate reality games (ADR-0012) | 4 | Category:Alternate reality games (0 → 4) | ADR-0012 made Alternate reality games the 4th INTERNET_FOLKLORE category; both subtypes map there (currently 0 cards). |
| M6 | Hermits variants → Hermits | 11 | Category:Hermits (2 → 13) | Christian/Women hermits are hyponyms of the canonical Hermits topic (2 → 13). |
| M7 | Specific-event/subject categories → matching HIST canonical | 16 | Missing aircraft / Undeciphered writing systems / Phantom islands / Ghost ships / Treasure / Ghost towns | Each is a specific subject with a clean canonical HIST home (see below). |
| M8 | Confidence tricksters → Confidence tricks | 1 | Category:Confidence tricks (4 → 5) | Confidence tricksters ≈ Confidence tricks (4 → 5). |
| M9 | Curse tablets → Curses | 2 | Category:Curses (8 → 10) | Curse tablets are curse artifacts; canonical Curses topic (8 → 10). |

If every MAP decision above is approved: **265 cards** gain a canonical subtopic parent; the remaining **135 cards** stay group-level (below).

## M7 target detail

- `Category:Linear A` ×3 → `Category:Undeciphered writing systems`
- `Category:Malaysia Airlines Flight 370` ×3 → `Category:Missing aircraft`
- `Category:Phantom islands of the Atlantic Ocean` ×3 → `Category:Phantom islands`
- `Category:Environmental disaster ghost towns` ×1 → `Category:Ghost towns`
- `Category:Fictional ghost towns` ×1 → `Category:Ghost towns`
- `Category:Inscriptions in undeciphered writing systems` ×1 → `Category:Undeciphered writing systems`
- `Category:Legendary ghost ships` ×1 → `Category:Ghost ships`
- `Category:Mary Celeste` ×1 → `Category:Ghost ships`
- `Category:Phantom subantarctic islands` ×1 → `Category:Phantom islands`
- `Category:Treasure hunting` ×1 → `Category:Treasure`

## Leave unrefined (default — no owner action needed; cards keep group-level serving)

These have no clean canonical home in the card's own group. Cross-group names (e.g. `Cryptids`, `Impostors`) are NOT auto-remapped: re-tagging a card's group would change which feed it serves, which is a bigger product decision than this story.

| Group | Parent | Cards | Note |
|-------|--------|-------|------|
| BIOGRAPHICAL_INTRIGUE | `Category:Impostors` | 27 | cross-group; canonical home CRIME_AND_DECEPTION. Alt: Fraudsters if owner agrees overlap is close. |
| SCIENTIFIC_PHENOMENON | `Cryptids` | 18 | cross-group; canonical home CULTURAL_LORE. Alt: map to Unexplained phenomena if owner agrees the science framing fits. |
| SCIENTIFIC_PHENOMENON | `Category:Moral panic` | 12 |  |
| SCIENTIFIC_PHENOMENON | `Category:Ancient Near Eastern cosmology` | 8 |  |
| BIOGRAPHICAL_INTRIGUE | `Category:Fictional fraudsters` | 5 |  |
| SCIENTIFIC_PHENOMENON | `Category:Internet mysteries` | 5 |  |
| BIOGRAPHICAL_INTRIGUE | `Category:Fictional faked deaths` | 4 |  |
| BIOGRAPHICAL_INTRIGUE | `Category:Fictional feral children` | 4 |  |
| BIOGRAPHICAL_INTRIGUE | `Category:Fictional prison escapees` | 4 |  |
| CULTURAL_LORE | `Category:Fiction about curses` | 4 |  |
| CULTURAL_LORE | `Historical mysteries` | 4 |  |
| CULTURAL_LORE | `Obsolete scientific theories` | 4 |  |
| DISASTERS_AND_FAILURES | `Category:Bridge disasters caused by engineering error` | 4 |  |
| BIOGRAPHICAL_INTRIGUE | `Category:Biographical films about fraudsters` | 3 |  |
| BIOGRAPHICAL_INTRIGUE | `Category:Romulus and Remus` | 3 |  |
| BIOGRAPHICAL_INTRIGUE | `Category:Works about feral children` | 3 |  |
| CULTURAL_LORE | `Category:Conspiracy theories` | 3 |  |
| BIOGRAPHICAL_INTRIGUE | `Category:Missing or escaped animals` | 2 |  |
| CULTURAL_LORE | `Category:Mythological bridges` | 2 |  |
| BIOGRAPHICAL_INTRIGUE | `Category:Fictional defectors` | 1 |  |
| BIOGRAPHICAL_INTRIGUE | `Category:Fictional hermits` | 1 |  |
| BIOGRAPHICAL_INTRIGUE | `Category:Missing ships` | 1 |  |
| BIOGRAPHICAL_INTRIGUE | `Category:People who fabricated academic credentials` | 1 |  |
| BIOGRAPHICAL_INTRIGUE | `Obsolete scientific theories` | 1 |  |
| CULTURAL_LORE | `Category:Demonic possession` | 1 |  |
| HISTORICAL_MYSTERY | `16th episode of the 7th season of Family Guy` | 1 |  |
| HISTORICAL_MYSTERY | `1970 aircraft hijacking` | 1 |  |
| HISTORICAL_MYSTERY | `2025 Indian film by Advait Chandan` | 1 |  |
| HISTORICAL_MYSTERY | `Daily military border ceremony involving India and Pakistan` | 1 |  |
| HISTORICAL_MYSTERY | `Music from the vehicular soccer video game Rocket League` | 1 |  |
| HISTORICAL_MYSTERY | `Soviet World War II sniper (1924–1945)` | 1 |  |
| HISTORICAL_MYSTERY | `Village in American Samoa, United States of America` | 1 |  |
| HISTORICAL_MYSTERY | `Woodwind instrument used in South Asia` | 1 |  |
| SCIENTIFIC_PHENOMENON | `Category:Cryptids` | 1 | cross-group; same as above. |
| SCIENTIFIC_PHENOMENON | `Category:Unexplained disappearances` | 1 |  |

## What happens after approval

1. riffle-ops writes an approved-mapping backfill (same narrow merge-UPDATE pattern as the Phase-A repair, gated on an explicit approved list).
2. Before/after re-measurement with `npm run archive:parent-audit` (canonical coverage report).
3. Existing archive behaviors (share routes, topic pages) re-verified — tests green.

*Generated from live audit data; no database writes. ADR-0013 D12: editorial mapping backfill requires owner approval — this document is the proposal, nothing here is applied.*
