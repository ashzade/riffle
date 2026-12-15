# ADR-0011 — Harvest-time sensitivity filter (generic recency/victim rules)

**Status:** Accepted
**Date:** 2026-12-15
**Origin:** kanban t_6e63a57c — ADR-0009 gap #2 ("recency/sensitivity filter"), owner-dispatched card (2026-12-15). Decision recorded by the riffle-ops agent session; rule design follows the ratified ADR-0009 follow-up framing and `docs/v2/v2-categories.md` "Things to watch".
**Relates:** ADR-0004 (content-note tier), ADR-0009 (discovery-category additions), ADR-0010 (group-scoped exclusion patterns).

## Context

- ADR-0009 added three discovery categories while deferring the recency/sensitivity
  filter ("recent-victim articles may still appear from the new categories … until
  the recency/sensitivity filter lands"). Two category follow-ups are blocked on it:
  aviation-collision categories (`src/data/curationConfig.ts:81-84` — "the pipeline
  has no recency/sensitivity filter yet") and `Category:Forensic genetics`
  (`src/data/curationConfig.ts:95-96`).
- The only sensitivity machinery today: (a) the eligibility gate
  (`server/eligibility.ts`) — hard-ban category/title regexes (`:23-51`) reject
  outright, while violence/disaster/murder categories are advisory (`:54-66`) and
  eligible with a content note per ADR-0004; and (b) group-scoped harvest patterns
  `GROUP_EXCLUSION_PATTERNS` (`src/data/curationConfig.ts:203-215`), whose docblock
  explicitly defers "the generic recency/sensitivity filter … ADR-0009 gap #2, a
  separate story".
- The eligibility gate runs **after** the expensive Wikipedia fetch, and
  advisory-tier recent events (disasters, attacks) pass it and serve with a content
  note. There is no title/category-level gate before the fetch and no platform-wide
  recency rule.
- Harvest path: `server/contentPool.ts` `refreshContentPool` (`:1818`) — candidates
  built at `:1875-1880` (titles only), batch metadata with full categories at
  `:1891`, quality-ranked at `:1896-1901`, fetched one-by-one at `:1902-1904`.

Live API evidence (2026-12-15, en.wikipedia.org API):

- The three recent-victim articles named in ADR-0009 all carry catchable year
  signals: **2024 Manila Bay oil spill** (year in title; `Category:2024 disasters
  in the Philippines`, `Category:Maritime incidents in 2024`); **Chibok
  schoolgirls kidnapping** (canonical title "2014 Nigeria schoolgirls abduction";
  `Category:April 2014 crimes in Africa`, `Category:Attacks on schools in 2014`,
  `Category:Mass kidnappings in the 2010s`, `Category:Child abduction in Nigeria`,
  `Category:Missing person cases in Nigeria`); **2020 Twitter account hijacking**
  (year in title).
- **Satanic panic** — reachable today as a direct member of `Category:Mass
  psychogenic illness` (a DISCOVERY category) — carries both `Category:Satanic
  ritual abuse` and `Category:Day care sexual abuse allegations`: the card's named
  subcategories are present on a harvest-reachable article (regression case).
- Year-category shapes vary (`Category:2024 disasters` exists; `Category:2014
  kidnappings` and `Category:Kidnappings in 2014` do not) — the rule must match any
  four-digit year token, not fixed shapes.

## Decision

Add a platform-wide, config-driven sensitivity filter (`server/sensitivityFilter.ts`)
that runs on all group titles in `refreshContentPool` before they enter the content
pool — once at the title-only candidate stage (saves fetches) and again once full
categories are available — rejecting a title when any of:

1. **recent sensitive event** — the title or any complete category carries a
   four-digit year ≥ `currentYear − recencyWindowYears` (default window: **15
   years**), AND the title or any category carries a sensitive-context keyword
   (victim-adjacent + disaster/attack/crime stems, configurable).
2. **excluded category** — any complete category matches a configured
   category-name rule. Defaults: `satanic ritual abuse`, `day care sexual abuse
   allegations` (the mass-psychogenic-illness subcategories named in the card),
   `living people` (living-person detection).

The recency window, the keyword list, and the category rules are configurable via
`data/sensitivityConfig.json` under `DATA_DIR` (re-read each harvest run; missing
or malformed → built-in defaults), mirroring `server/sourcing/config.ts`.

Default sensitive-context keywords (stems, case-insensitive; stems cover
inflected forms): victim-adjacent — `kidnapping, abduct, disappear, missing,
victim, hostage, assault, abuse`; events — `disaster, accident, crash, collision,
explosion, sinking, shipwreck, collapse, spill, terror, attack, shooting, murder,
killing, violence, fire`.

**In scope:** the discovery harvest path (`refreshContentPool`); title + complete
category signals; documented, configurable defaults.
**Out of scope:** subcategory recursion (the other ADR-0009 follow-up — the rules
apply automatically once it lands); aviation-collision / forensic-genetics category
reconsideration (separate follow-up stories this unblocks); other ingest paths
(backfill, pre-narrated, sourcing pipeline — the eligibility gate remains their
sensitivity authority); retrospective scans of the existing pool/archive (existing
content stays governed by the eligibility gate + content notes).

## Why recency-coupled, not unconditional

- ADR-0004 keeps historical violence/death/mass-casualty topics eligible with a
  content note. An unconditional victim-keyword rejection at harvest would quietly
  kill the advisory tier for harvest sources and shrink the archive's violence
  coverage — an unratified policy change. Coupling to recency excludes recent real
  victims while historical topics keep flowing to the advisory tier.
- ADR-0009's own rationale ("the trend remains reachable through existing
  `Category:Unsolved murders` articles") holds: historical unsolved-murder articles
  carry no recent year signal and are unaffected; recent ones are excluded — which
  is the point.
- The filter is defense in depth, not a replacement: the downstream hard-ban list
  already catches child-sexual-abuse / abduction / pedophilia categories. The filter
  adds an early gate that saves API calls under 429 throttling and catches sibling
  articles whose categories the downstream regex misses.
- Living-person rule: `Living people` category membership is Wikipedia's own
  living-person signal; historical biographies (Hermits, Fugitives, Defectors
  harvest) are unaffected. The deep gate (`probeLivingPeople` / `strictPersonGate`)
  remains authoritative for person-shaped titles.
- `witch hunting` and `moral panic` are deliberately **not** default rules: witch
  trials and moral-panic history are historical/advisory-eligible topics, and the
  card names the two abuse-allegation subcategories specifically. Operators can add
  them via config without a code change.

## Consequences

- Recent-victim / recent-disaster content stops entering the content pool from
  discovery harvest; the advisory tier keeps serving historical topics with content
  notes (ADR-0004 unchanged).
- The blocked category follow-ups (aviation collisions, forensic genetics) are
  unblocked — each still needs its own story and evidence.
- **Not yet true:** the filter ships in the code story that follows this ADR. Until
  it lands, gap #2 remains open; this ADR records the decision ahead of the
  implementation.
- Known limitation: decade-only year signals ("in the 2010s") do not fire the
  recency rule; an article whose only year evidence is a decade category can pass.
  Accepted — such articles also lack the hard recent-event shapes the rule targets.
- Yield: historical topics remain harvestable (recency is coupled to sensitivity
  context), so the growth plan's harvest assumptions are largely unaffected; the
  reduction is limited to recent-event topics.

## Alternatives considered

- **Unconditional victim-keyword rejection** — rejected: contradicts ADR-0004's
  advisory tier and ADR-0009's Unsolved-murders rationale (above).
- **Recency rule without sensitivity coupling** (reject any recent year token) —
  rejected: would gut harvest yield on benign recent topics (establishments, recent
  discoveries) and over-reject beyond the card's concern (recent victims/disasters).
- **Extend `GROUP_EXCLUSION_PATTERNS` per group** — rejected: the card asks for
  platform-wide rules, not per-group lists; the same rule would be duplicated
  across nine groups. The ADR-0010 patterns stay for group-specific content hygiene.
- **Filter inside the eligibility gate** — rejected: the gate runs post-fetch (API
  cost) and is shared by all ingest sources; the card scopes the filter to
  harvest-time group titles, and the gate's advisory tier must keep serving
  historical topics.
- **Pageview-based recency signal** — rejected: measures current attention, not
  event recency; historically significant topics draw pageviews and would
  over-reject.