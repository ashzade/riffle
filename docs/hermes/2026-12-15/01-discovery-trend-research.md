# Discovery trend research — December 2026

**Sources:** Reddit (via public web search, `site:reddit.com` — the agent-reach
reddit channel was network-blocked HTTP 403), YouTube (agent-reach search, 8
queries), open web (built-in search; Exa was rate-limited).
**Date:** 2026-12-15. **Repo baseline:** HEAD `594c288`,
`data/contentPool.json` at 130 cards.

**Outcome:** owner approved the three additions on 2026-12-15; decision recorded
in `specs/adr/ADR-0009-discovery-category-additions.md`. This report is the
evidence trail.

## What's trending (December 2026)

### Reddit (r/UnresolvedMysteries, r/HistoryMemes, r/whatisthisthing, r/Scams, r/NetSec)

- **DNA cold-case breakthroughs** dominate: FBI ECAP uploads (John Doe 8, 1,171
  pts), 1968 Jackie Dunleavy solved via DNA (419), "Little Rock Slasher" DNA
  match (450), Amber Hagerman 40th anniversary (324).
- **Mass disappearances** remain a top theme: unidentified-person cases, the
  Narain family vanishing (2.2K upvotes), ghost-ship threads (Mary Celeste, MV
  Joyita) recurring across 6+ subreddits.
- **Con artists / scams** are a live r/Scams thread genre: the "$75K
  international con" (78pevh), "Puppet Master" con, Victor Lustig's Eiffel Tower
  schemes (1f686l9, 1iiyo2v), Cassie Chadwick (1lj5y4d, 1l5evl0), Natwarlal
  (sng276).
- **Megaliths / archaeology**: 12,000-year-old megalith threads, "240,000 years
  before the Great Flood" archaeology debate.
- **Internet mysteries**: rabbit-hole compilations, the Ammanford Incident.
- **Faked deaths**: Roblox death fakers, missing-dad faked-death cases, staged
  kayaker deaths.

### YouTube (agent-reach, 8 queries, all ok)

- Con artists: "25 Greatest Con Artists", "Top 10 Notorious Scam Artists",
  Melissa Caddick (60 Minutes), a $45M con-artist profile.
- Engineering disasters: Massive Engineering Mistakes docs series, "construction
  disasters" (30,000 workers), a 40m-tsunami engineering-failure explainer.
- History/archaeology: UnXplained 2026 episodes, megalith deep-dives.
- Science anomalies: 3-part series; unexplained: 2026 year-end roundups.
- Urban legends: iceberg explainers, 8-minute explainers.

### Web

- AARO released 81 UAP files (2026-12-11); a mirage "ghost ship" video went
  viral.
- True-crime podcast pipeline keeps DNA-cold-case solves as the top format.

## Current pool distribution (contentPool.json, 130 cards)

- HISTORICAL MYSTERY 44, CULTURAL LORE 44, BIOGRAPHICAL INTRIGUE 25,
  SCIENTIFIC PHENOMENON 6, plus 11 legacy one-off tags — including a single
  `CRIME AND_DECEPTION` variant and zero disasters tags. Crime and Disasters
  are effectively uncovered (1 and 0 cards).

## Recommended additions (user-approved 2026-12-15)

| Category | Group | Why |
|---|---|---|
| `Category:Confidence tricks` (164 members, 8 subcats) | CRIME_AND_DECEPTION | Con-artist trend is hot on Reddit + YouTube; complements existing `Category:Fraudsters` (individuals) with scams/events. Members verified: Advance-fee scam, 1992 Indian stock market scam, etc. |
| `Category:Maritime disasters` (32 members, 12 subcats) | DISASTERS_AND_FAILURES | Engineering-disaster trend dominates YouTube; thinnest group (4 categories) gains coverage. Members verified: ABT Summer, Capsizing, Cleggan Bay Disaster, etc. |
| `Category:Mass disappearances` (33 members, 4 subcats) | BIOGRAPHICAL_INTRIGUE | Top r/UnresolvedMysteries theme; event-focused complement to person-focused `People who disappeared mysteriously`. Members verified: Franklin's lost expedition, ghost-ship investigation, Beaumont children, etc. |

Resulting group counts: Historical 12 (unchanged), Scientific 7 (unchanged),
Biographical 8→9, Cultural 9 (unchanged), Crime 5→6, Disasters 4→5.

## Skips (recommended, implicitly approved with the additions)

- **DNA cold-case category** — `Category:Forensic genetics` rejected: members
  mix named murder cases (recent-victim sensitivity, no recency filter yet) with
  technical stubs; the trend is already reachable via existing `Unsolved
  murders`. Revisit after a recency/sensitivity filter lands.
- **UFO/UAP** — `Category:Unidentified flying objects` rejected: contains "UFO
  conspiracy theories", conflicting with the repo's conspiracy-exclusion policy
  (curationConfig.ts header).

## Rejected candidates (verified against live Wikipedia API 2026-12-15)

- **Dead ends (0 members):** Industrial fires, Lost media.
- **Missing pages:** Cold cases, Cover-up, Financial scams, Investment fraud,
  Megalithic tombs, Megalithic structures, Prehistoric monuments, Mirage(s),
  Fata Morgana, Atmospheric optics, Internet phenomena, Disasters by type.
- **Too thin for the walker (direct-members-only):** Archaeological discoveries
  (effectively 1 article), Stone circles (8 members/3 subcats), Mining disasters
  (13/10, also contains recent-victim `2026 Sorange coal mine disaster`).
- **Too broad / off-narrative:** Internet culture (236/31), Identity theft
  (43/7), Optical phenomena (72/9 — gemology terms; Fata Morgana not a member).

## Structural gaps (documented; both landed 2026-12-15)

1. **Subcategory recursion** — the harvest walker uses `cmtype=page` only, so
   266 subcategories / 6,641 articles under existing + new categories are
   invisible (blocks the archaeology + megalith trends). Recommended in
   `docs/v2/v2-categories.md`; this research adds evidence.
   **Landed one-level as `74831db` (story t_0723c823).**
2. **Recency/sensitivity filter** — crime/disaster categories can surface
   articles about recent real victims (Maritime disasters contains `2024 Manila
   Bay oil spill`; Mass disappearances contains `Chibok schoolgirls kidnapping`;
   Confidence tricks contains `2020 Twitter account hijacking`). The repo docs
   advise a recency cutoff or sensitivity filter; landing it would also unlock
   Mining disasters and DNA case articles. **Landed as `a632cee` (ADR-0011).**

## Research artifacts

Raw channel JSON (26 result files: 8 ok YouTube queries, 7 reddit failures,
4 web failures, batch runner) retained in the research session's scratch
directory; not committed.