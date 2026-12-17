# Serving-set measurement — cards per group & per subtopic

**Date:** 2026-12-16 · **Author:** riffle-ops (Hermes) · **Purpose:** quantify thin pools and non-canonical `parentCategory` coverage before locking the onboarding topic-filter decisions (plan: `docs/onboarding-topic-selection-plan.md`, owner concern #3).

## Method (read-only, reproducible)

A throwaway `tsx` script (Hermes scratch — not committed) did exactly what the server does at boot, then aggregated:

1. Loaded `data/contentPool.json` (the hot in-memory pool, 388 cards).
2. Hydrated `ArchiveStore` from Postgres (`.env` as configured locally) and applied the real serving gate `evaluateArchiveServability()` from `server/servingIndex.ts` (active + ≥5-card deck + safety verdicts) to all 1,022 active archive rows.
3. Built the serving set the same way `buildIndex()` does: pool cards ∪ servable archive stubs not already in the pool (deduped by id / normalized title).
4. Aggregated by `metadata.narrativeGroup` and effective parent category (`metadata.parentCategory ?? tags[1] ?? tags[0]` — the same fallback `archiveStubCard()` uses), checked against `DISCOVERY_CATEGORIES` in `src/data/curationConfig.ts` (59 categories, 9 groups).

No writes anywhere; no secrets printed. Re-running the measurement is part of story **e12s02** (normalization) acceptance — it should become a proper repo script then.

## Headline findings

| Finding | Number |
|---|---|
| Serving set total (what the feed can present) | **946 cards** |
| — from hot pool | 388 |
| — archive-only servable stubs | 558 |
| Archive active rows | 1,022 (76 rejected: deck < 5 cards; 0 safety rejections) |
| Groups with **zero** serving cards | **2 of 9** — `LOST_INGENUITY`, `CELESTIAL_ODDITIES` (no active archive rows at all) |
| Taxonomy subtopics with ≥1 serving card | **30 of 59** |
| Cards per canonical (group, subtopic) pair | min 1 · p25 2 · **median 5** · p75 11 · max 30 |
| Canonical pairs with <5 cards | **15** (<10: 21, <20: 28) |
| Serving items with **non-canonical** parent | **718 of 946 (76%)** across 84 distinct pairs |

### Per-group serving counts

| Group | Serving cards | Active archive rows | Rejected (deck <5) |
|---|---|---|---|
| SCIENTIFIC_PHENOMENON | 386 | 408 | 22 |
| HISTORICAL_MYSTERY | 196 | 202 | 6 |
| CULTURAL_LORE | 178 | 210 | 32 |
| BIOGRAPHICAL_INTRIGUE | 165 | 181 | 16 |
| CRIME_AND_DECEPTION | 11 | 11 | 0 |
| DISASTERS_AND_FAILURES | 6 | 6 | 0 |
| INTERNET_FOLKLORE | 4 | 4 | 0 |
| LOST_INGENUITY | **0** | **0 — no rows at all** | — |
| CELESTIAL_ODDITIES | **0** | **0 — no rows at all** | — |

`LOST_INGENUITY` and `CELESTIAL_ODDITIES` were added 2026-12-15 (ADR-0010); harvest has not produced cards for their categories yet. This is a pipeline-catch-up item (ops), not a gate failure.

### Canonical subtopic coverage per group (serving cards)

- **SCIENTIFIC_PHENOMENON:** Hoaxes in science=30, Fringe science=17, Obsolete scientific theories=17, Unexplained phenomena=13, Mass psychogenic illness=10, Unidentified sounds=2
- **HISTORICAL_MYSTERY:** Missing aircraft=18, Ghost ships=6, Phantom islands=6, Undeciphered writing systems=6, Undeciphered historical codes and ciphers=5, Treasure=3, Ghost towns=2
- **CULTURAL_LORE:** Urban legends=26, Curses=8, Mythological objects=5, Prophecy=2, Cryptids=1, Legendary creatures=1
- **BIOGRAPHICAL_INTRIGUE:** Fugitives=15, People who faked their own death=11, Feral children=4, Mass disappearances=4, Defectors=3, Hermits=2, Escapees=1, Fraudsters=1
- **CRIME_AND_DECEPTION:** Confidence tricks=4, Literary forgeries=4, Impostors=1
- **DISASTERS_AND_FAILURES:** *none* — all 6 cards carry non-canonical parents
- **INTERNET_FOLKLORE:** *none* — all 4 cards carry non-canonical parents (they are ARG harvests filed under `Category:Promotional alternate reality games` ×3 and `Category:Tie-in alternate reality games` ×1; the canonical ADR-0012 name is `Category:Alternate reality games`)

Worst-case single-subtopic picks: a first-time user who selects e.g. Cultural Myths + Cryptids, Biographical + Fraudsters, or Historical Mysteries + Ghost towns gets **1–3 cards** and hits the end-of-picks screen almost immediately.

### Non-canonical parent breakdown (the 718)

| Bucket | Examples (count) | Fix class |
|---|---|---|
| Prefix-stripped canonical names | `Historical mysteries` ×66, `Archaeological mysteries` ×22, `Cryptids` ×18 (also cross-group), `Obsolete scientific theories` ×5, `Treasure hunting`, `Feral children` variants | **Mechanical** — re-prefix `Category:` |
| Source markers as parent | `Wikipedia DYK` ×179 total, `Wiki` ×2, `Historical Archive`, `Notable Historical Figures`, `Historical Economics`, `Global Exploration`, `Ancient Engineering`, `Extreme Earth`, `Cosmic Anomalies` | **Mechanical** — no topic affinity; group-level only |
| Bare group names as parent | `CULTURAL_LORE` ×19, `SCIENTIFIC_PHENOMENON` ×5, `HISTORICAL_MYSTERY` ×3, `DISASTERS_AND_FAILURES` ×2, `BIOGRAPHICAL_INTRIGUE` ×1, `CRIME_AND_DECEPTION` ×1 | **Mechanical** — treat as unrefined group-level |
| Non-taxonomy Wikipedia categories | `Category:Pseudoscience` ×196, `Category:Fringe physics` ×12, `Category:Moral panic` ×12, `Category:Obsolete biology theories` ×10, `Category:Ancient Near Eastern cosmology` ×8, `Category:Bridge disasters caused by engineering error` ×4, ARG categories ×4 | **Editorial** — mapping table needs owner approval |
| Cross-group canonical categories | `Category:Impostors` ×27 on BIOGRAPHICAL rows (canonical home: CRIME_AND_DECEPTION), `Category:Christian hermits` ×6, `Category:Women hermits` ×5, fictional-\* categories ×~17 | **Editorial** — re-tag or map |
| Article titles as parent | `16th episode of the 7th season of Family Guy`, `Music from the vehicular soccer video game Rocket League`, `Village in American Samoa…`, `1970 aircraft hijacking` (~20 singletons) | **Editorial/drop** — no usable affinity |

### Caveats

- Numbers reflect the database `.env` points at (local run) and the pool JSON as of 2026-12-16 07:19 — the pool grows daily; re-measure before launch decisions.
- Pool cards are not re-gated inside `buildIndex()` (safety is applied at serve time in `feedEngine`), so 946 is a very slight over-count; archive stubs are gated exactly as served.
- Archive rows include pool cards (they are synced), so the set is counted once.

## Implications for the onboarding plan

1. **D2 (exhaustion) is confirmed by data** — thin refined picks exhaust fast; the end-of-picks screen + broaden CTA (mockup) is the right behavior. Strict filtering stands.
2. **Normalization (`parentCategory` hygiene) is a prerequisite for subtopic refine to be meaningful** — 76% of serving content would be invisible under refined picks without it. Split into its own story (e12s02), per owner suggestion. Group-level selection is unaffected.
3. **Picker must be data-aware about empty groups** — hiding (or marking) `LOST_INGENUITY` / `CELESTIAL_ODDITIES` until harvest fills them avoids dead-end picks; end-of-picks quick-add chips must likewise only offer groups with ≥1 serving card (the mockup's "+ Lost Ingenuity" chip is a trap today).
4. **Availability counts on chips (D7-B) are now quotable** — 29 of 59 subtopics have zero cards today; showing counts would be honest but exposes thin pools until normalization + harvest land.

## Appendix — full per-pair table (serving cards)

`group || parentCategory = count` · `[NON-CANONICAL]` = not in `DISCOVERY_CATEGORIES` for that group. This is the normalization worklist for e12s02.

```
SCIENTIFIC_PHENOMENON || Category:Pseudoscience = 196  [NON-CANONICAL]
CULTURAL_LORE || Wikipedia DYK = 93  [NON-CANONICAL]
HISTORICAL_MYSTERY || Historical mysteries = 66  [NON-CANONICAL]
BIOGRAPHICAL_INTRIGUE || Wikipedia DYK = 47  [NON-CANONICAL]
HISTORICAL_MYSTERY || Wikipedia DYK = 32  [NON-CANONICAL]
SCIENTIFIC_PHENOMENON || Category:Hoaxes in science = 30
BIOGRAPHICAL_INTRIGUE || Category:Impostors = 27  [NON-CANONICAL]
CULTURAL_LORE || Category:Urban legends = 26
HISTORICAL_MYSTERY || Archaeological mysteries = 22  [NON-CANONICAL]
CULTURAL_LORE || CULTURAL_LORE = 19  [NON-CANONICAL]
HISTORICAL_MYSTERY || Category:Missing aircraft = 18
SCIENTIFIC_PHENOMENON || Cryptids = 18  [NON-CANONICAL]
SCIENTIFIC_PHENOMENON || Category:Obsolete scientific theories = 17
SCIENTIFIC_PHENOMENON || Category:Fringe science = 17
BIOGRAPHICAL_INTRIGUE || Category:Fugitives = 15
SCIENTIFIC_PHENOMENON || Category:Unexplained phenomena = 13
SCIENTIFIC_PHENOMENON || Category:Fringe physics = 12  [NON-CANONICAL]
SCIENTIFIC_PHENOMENON || Category:Moral panic = 12  [NON-CANONICAL]
BIOGRAPHICAL_INTRIGUE || Category:People who faked their own death = 11
SCIENTIFIC_PHENOMENON || Category:Obsolete biology theories = 10  [NON-CANONICAL]
SCIENTIFIC_PHENOMENON || Category:Mass psychogenic illness = 10
SCIENTIFIC_PHENOMENON || Category:Ancient Near Eastern cosmology = 8  [NON-CANONICAL]
CULTURAL_LORE || Category:Curses = 8
SCIENTIFIC_PHENOMENON || Wikipedia DYK = 7  [NON-CANONICAL]
BIOGRAPHICAL_INTRIGUE || Category:Christian hermits = 6  [NON-CANONICAL]
SCIENTIFIC_PHENOMENON || Accidental discoveries = 6  [NON-CANONICAL]
HISTORICAL_MYSTERY || Category:Ghost ships = 6
HISTORICAL_MYSTERY || Category:Phantom islands = 6
HISTORICAL_MYSTERY || Category:Undeciphered writing systems = 6
SCIENTIFIC_PHENOMENON || Category:Internet mysteries = 5  [NON-CANONICAL]
BIOGRAPHICAL_INTRIGUE || Category:Women hermits = 5  [NON-CANONICAL]
BIOGRAPHICAL_INTRIGUE || Category:Fictional fraudsters = 5  [NON-CANONICAL]
HISTORICAL_MYSTERY || Category:Undeciphered historical codes and ciphers = 5
CULTURAL_LORE || Category:Mythological objects = 5
SCIENTIFIC_PHENOMENON || SCIENTIFIC_PHENOMENON = 5  [NON-CANONICAL]
BIOGRAPHICAL_INTRIGUE || Category:Mass disappearances = 4
BIOGRAPHICAL_INTRIGUE || Category:Fictional feral children = 4  [NON-CANONICAL]
DISASTERS_AND_FAILURES || Category:Bridge disasters caused by engineering error = 4  [NON-CANONICAL]
BIOGRAPHICAL_INTRIGUE || Category:Fictional faked deaths = 4  [NON-CANONICAL]
CRIME_AND_DECEPTION || Category:Confidence tricks = 4
BIOGRAPHICAL_INTRIGUE || Category:Fictional prison escapees = 4  [NON-CANONICAL]
CULTURAL_LORE || Category:Fiction about curses = 4  [NON-CANONICAL]
CULTURAL_LORE || Obsolete scientific theories = 4  [NON-CANONICAL]
CULTURAL_LORE || Historical mysteries = 4  [NON-CANONICAL]
BIOGRAPHICAL_INTRIGUE || Category:Feral children = 4
CRIME_AND_DECEPTION || Category:Literary forgeries = 4
HISTORICAL_MYSTERY || Category:Malaysia Airlines Flight 370 = 3  [NON-CANONICAL]
HISTORICAL_MYSTERY || Category:Linear A = 3  [NON-CANONICAL]
SCIENTIFIC_PHENOMENON || Category:Quantum mind = 3  [NON-CANONICAL]
SCIENTIFIC_PHENOMENON || Category:Disproved conjectures = 3  [NON-CANONICAL]
BIOGRAPHICAL_INTRIGUE || Category:Romulus and Remus = 3  [NON-CANONICAL]
BIOGRAPHICAL_INTRIGUE || Category:Works about feral children = 3  [NON-CANONICAL]
BIOGRAPHICAL_INTRIGUE || Category:Biographical films about fraudsters = 3  [NON-CANONICAL]
INTERNET_FOLKLORE || Category:Promotional alternate reality games = 3  [NON-CANONICAL]
CULTURAL_LORE || Category:Conspiracy theories = 3  [NON-CANONICAL]
HISTORICAL_MYSTERY || Category:Phantom islands of the Atlantic Ocean = 3  [NON-CANONICAL]
HISTORICAL_MYSTERY || HISTORICAL_MYSTERY = 3  [NON-CANONICAL]
HISTORICAL_MYSTERY || Category:Treasure = 3
BIOGRAPHICAL_INTRIGUE || Category:Defectors = 3
BIOGRAPHICAL_INTRIGUE || Notable Historical Figures = 2  [NON-CANONICAL]
CULTURAL_LORE || Historical Economics = 2  [NON-CANONICAL]
BIOGRAPHICAL_INTRIGUE || Wiki = 2  [NON-CANONICAL]
SCIENTIFIC_PHENOMENON || Category:Archaeological forgery = 2  [NON-CANONICAL]
SCIENTIFIC_PHENOMENON || Category:Fossil forgeries = 2  [NON-CANONICAL]
SCIENTIFIC_PHENOMENON || Category:Obsolete theories in chemistry = 2  [NON-CANONICAL]
CULTURAL_LORE || Category:Curse tablets = 2  [NON-CANONICAL]
CULTURAL_LORE || Category:Prophecy = 2
CULTURAL_LORE || Category:Mythological bridges = 2  [NON-CANONICAL]
BIOGRAPHICAL_INTRIGUE || Category:Missing or escaped animals = 2  [NON-CANONICAL]
BIOGRAPHICAL_INTRIGUE || Category:Hermits = 2
HISTORICAL_MYSTERY || Category:Ghost towns = 2
SCIENTIFIC_PHENOMENON || Category:Unidentified sounds = 2
DISASTERS_AND_FAILURES || DISASTERS_AND_FAILURES = 2  [NON-CANONICAL]
HISTORICAL_MYSTERY || Ancient Engineering = 1  [NON-CANONICAL]
BIOGRAPHICAL_INTRIGUE || Global Exploration = 1  [NON-CANONICAL]
SCIENTIFIC_PHENOMENON || Extreme Earth = 1  [NON-CANONICAL]
SCIENTIFIC_PHENOMENON || Cosmic Anomalies = 1  [NON-CANONICAL]
HISTORICAL_MYSTERY || Historical Enigmas = 1  [NON-CANONICAL]
HISTORICAL_MYSTERY || Category:Phantom subantarctic islands = 1  [NON-CANONICAL]
HISTORICAL_MYSTERY || Category:Treasure hunting = 1  [NON-CANONICAL]
HISTORICAL_MYSTERY || Category:Environmental disaster ghost towns = 1  [NON-CANONICAL]
HISTORICAL_MYSTERY || Category:Fictional ghost towns = 1  [NON-CANONICAL]
SCIENTIFIC_PHENOMENON || Category:Fringe science journals = 1  [NON-CANONICAL]
SCIENTIFIC_PHENOMENON || Category:Unexplained disappearances = 1  [NON-CANONICAL]
BIOGRAPHICAL_INTRIGUE || Category:Fictional hermits = 1  [NON-CANONICAL]
CULTURAL_LORE || Category:Demonic possession = 1  [NON-CANONICAL]
CULTURAL_LORE || Category:Cryptids = 1
BIOGRAPHICAL_INTRIGUE || Category:People who fabricated academic credentials = 1  [NON-CANONICAL]
BIOGRAPHICAL_INTRIGUE || Category:Fictional defectors = 1  [NON-CANONICAL]
INTERNET_FOLKLORE || Category:Tie-in alternate reality games = 1  [NON-CANONICAL]
BIOGRAPHICAL_INTRIGUE || Category:Missing ships = 1  [NON-CANONICAL]
CRIME_AND_DECEPTION || Category:Confidence tricksters = 1  [NON-CANONICAL]
HISTORICAL_MYSTERY || Music from the vehicular soccer video game Rocket League = 1  [NON-CANONICAL]
CRIME_AND_DECEPTION || Category:Impostors = 1
HISTORICAL_MYSTERY || Category:Inscriptions in undeciphered writing systems = 1  [NON-CANONICAL]
HISTORICAL_MYSTERY || Woodwind instrument used in South Asia = 1  [NON-CANONICAL]
CULTURAL_LORE || Common misconceptions = 1  [NON-CANONICAL]
HISTORICAL_MYSTERY || Village in American Samoa, United States of America = 1  [NON-CANONICAL]
HISTORICAL_MYSTERY || Historical Archive = 1  [NON-CANONICAL]
BIOGRAPHICAL_INTRIGUE || Category:Escapees = 1
CULTURAL_LORE || Category:Legendary creatures = 1
HISTORICAL_MYSTERY || 16th episode of the 7th season of Family Guy = 1  [NON-CANONICAL]
HISTORICAL_MYSTERY || Daily military border ceremony involving India and Pakistan = 1  [NON-CANONICAL]
HISTORICAL_MYSTERY || Soviet World War II sniper (1924–1945) = 1  [NON-CANONICAL]
SCIENTIFIC_PHENOMENON || Obsolete scientific theories = 1  [NON-CANONICAL]
HISTORICAL_MYSTERY || Category:Mary Celeste = 1  [NON-CANONICAL]
CRIME_AND_DECEPTION || CRIME_AND_DECEPTION = 1  [NON-CANONICAL]
HISTORICAL_MYSTERY || 1970 aircraft hijacking = 1  [NON-CANONICAL]
BIOGRAPHICAL_INTRIGUE || BIOGRAPHICAL_INTRIGUE = 1  [NON-CANONICAL]
HISTORICAL_MYSTERY || 2025 Indian film by Advait Chandan = 1  [NON-CANONICAL]
BIOGRAPHICAL_INTRIGUE || Obsolete scientific theories = 1  [NON-CANONICAL]
BIOGRAPHICAL_INTRIGUE || Category:Fraudsters = 1
SCIENTIFIC_PHENOMENON || Category:Cryptids = 1  [NON-CANONICAL]
HISTORICAL_MYSTERY || Category:Legendary ghost ships = 1  [NON-CANONICAL]
```