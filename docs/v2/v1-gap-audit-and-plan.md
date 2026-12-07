# Riffle — V1 Vision Gap Audit & Remediation Plan

## 0. State of play

| Measure | Now | Vision asks |
| :--- | :--- | :--- |
| Archive topics (total / active) | 918 / 508 | §6.2 ≥ ~1,000 launch-ready, archive only grows |
| Active topics with a stored deck | 415 (82%) | §5.2 every topic = hook + 5–10 cards |
| **Topics the feed can actually serve** | **107** | §5.1 endless feed |
| Active topics with ≥1 chapter (Dive deeper) | 243 (48%) | §5.3 P0 |
| Active topics with 3–5 stored related ids | 413 (81%) | §5.3 P0 |
| Fact cards carrying an image | 1,950 of 3,563 (55%) | §5.2 "each with its own relevant image" |
| Hook slides with no media at all | 28 | §5.2 hook is image-forward |
| Video slides | 139 (hooks only, 0 fact cards) | §6.6 prioritise video over images |
| Active topics with **no** `source_name` / `source_url` | 94 | §2.2 / §6.4 credit |
| Recorded source version stored anywhere | **none** | §6.4 P0 |
| Hooks over the 45-word cap | 1 ("Baltic Sea anomaly", 46w) | §5.2 P0 |

> 2026-12-07: the "Recorded source version" row is ruled on —
> `specs/adr/ADR-0005-source-revision-provenance.md`. The pipeline already
> records `revision_id` in every published document; app-side card storage
> (`metadata.sourceRevisionId`) is the companion implementation change, and the
> phase-doc guardrails that blocked it are rescoped there. **Implemented:**
> pipeline-sourced cards now stamp `metadata.sourceRevisionId` (bridge, fast-path
> rule, archive round-trip) and the hook card renders an oldid permalink beside
> the source line — a reader affordance that feeds no ranking signal.

What already matches the vision (verified in code + tests, not assumed):
vertical/horizontal snap feed with prefetch and TTFC telemetry; Today's Topic pinned
at slot 0 with `?t=` shared-topic override; new-since-last-visit ordering; 5-pool blend
with anchor/wildcard/probation; variety guard on category **and** media feel, enforced
across batch seams; "Show less like this" with tag-level nudge + session dampening;
"why you're seeing this" reasons; first-visit-only intro and zero tip nags; Dive deeper
pagination; related-topics trail + "← Back to feed"; device-only Save with drawer and
honest disclosure; retired-link landing (never a 404); native share sheet with PNG
fallback and tracking-free URLs; funnel + guardrail metrics (hook 3s, deck open/complete,
deeper action, D1/D7/D30, TTFC p50/p95, thumbs-down and media-report per 1k); license
allowlist and graphic/nudity/non-subject media filters; source clicks excluded from all
ranking.

The gaps below are ordered by blast radius. A, B, C and K are launch blockers.

---

## 1. Findings

### F-01 · The permanent archive does not reach the feed — P0, blocker (§5.1, §6.2) · ✅ IMPLEMENTED

`generateFeed()` serves exclusively from the in-memory content pool
(`server/feedEngine.ts:521` → `getCardsInPool()`, `server/contentPool.ts:2476`), which is
loaded from `data/contentPool.json`: **107 cards**. The Postgres archive holds 508 active
topics, 415 of them with full stored decks. The backfill CLI writes to Postgres and the
JSON snapshot only (`scripts/backfillArchive.ts:289,357`) — those topics are invisible to
readers. Measured: 306 of the 408 snapshot topics are unreachable in the feed.

Consequences: the feed exhausts after ~10 batches and then falls back to client-side live
Wikipedia harvesting (`src/App.tsx:848,859` → `src/services/wikipediaService.ts`), which
bypasses the archived deck pipeline (media verification, chapters, related graph,
labels). §6.2's "1,000 launch-ready topics" is currently a database number, not a reader
experience. Also: 94 active archive topics have **no deck rows at all** and must not be
served until hydrated (the client's 5-fact backstop would silently drop them anyway).

Fix: make the archive the serving source of truth, with a compact index for ranking and
lazy full-deck payloads for the batch actually returned.

**Landed as:** `server/servingIndex.ts` builds the serving set as *active ∧ safe ∧ decked*
(`evaluateArchiveServability`, cached and invalidated by archive/pool writes and by the
sweep); `feedEngine` draws from it, so archive-only topics reach the feed
(boot log: `serving 392 topics (pool=106 archive-only=286) … decked=392`). Full stored decks
are hydrated in one batched query for the returned slots only (`hydrateServingCards`); a stub
whose deck cannot be rebuilt is dropped, never degraded — verified live over 60 feed slots:
0 short decks. Tests: `tests/v1GapF01.test.ts`.

### F-02 · Shared/retired deep links lose images, labels and credit — P0 (§5.4, §5.2, §6.4) · ✅ IMPLEMENTED

`ArchiveStore.getTopicCardPayload()` (`server/archiveStore.ts:919-960`) rebuilds a card
from `topic_cards` rows but hardcodes every fact to `mediaType: 'text_dominant'`
(`:947`), ignoring the stored `media_type`/`media_url`, and drops `disputeLabel`,
`sourceName`/`sourceLabel`, `takeaways`, `estimatedReadSeconds` and video slides; it also
caps at 20 slides. The client then suppresses the media it still has
(`src/components/cards/StatementTwistCard.tsx:91` requires `mediaType !== 'text_dominant'`).

Verified live: `GET /api/share/topic?cardId=025570b5…` (William Henry Perkin — 8 of 9
stored facts have images) returns 9 facts, all `text_dominant`, 7 with a `mediaUrl` that
will never render, no dispute label, no source name. So "links look great where they're
posted" and the myth/disputed labelling silently fail for every archive-only topic — and
for any topic once it leaves the pool. Same payload feeds `exportSnapshot()`, so fresh
environments hydrate degraded decks too.

Fix: faithful slide→card mapping + a parity test (same topic, pool path vs archive path).

**Landed as:** `server/archiveDeck.ts` — `archiveDeckToCard` rebuilds a faithful card from a
stored deck (lead image, per-fact `mediaUrl`/`mediaType`/`mediaTier`/`mediaSource`/
`mediaAttribution`/`mediaCaption`, `leadAttribution`, source URL, citations) and backs the
serving index, `getTopicCardPayload` and the daily feature. `/api/share/topic` resolves
retired and archive-only ids through the 5-fact floor instead of the old verbatim bypass.
Verified live: an archive-only card returned 6 facts with 6 images, captions and
"Public domain · via Wikimedia Commons" credit. Tests: `tests/v1GapF02.test.ts`.

### F-03 · Living-person biographies are in the archive and in the feed — P0 (§6.3) · ✅ IMPLEMENTED

§6.3 excludes biographies of living people. Served right now from the pool:
**"Maher al-Assad"**. In the archive: Bashar al-Assad, RuPaul, Tanita Tikaram, Mamoru
Samuragochi, Mike Warnke, Hwang Woo-suk, Sarah Wilson (impostor), Jane Goldman, Carlos
Kaiser, Roberto Hernández (starting pitcher), Alicia Esteve Head, John Textor, Laurie
Bembenek, Joe Murray (animator)…

Root causes:
1. The living-person gate is category-driven (`server/eligibility.ts`,
   `LIVING_PERSON_CATEGORY_RE = /\bliving\b/i`), but the batched metadata fetch caps
   categories at 20 (`server/contentPool.ts:682`, `cllimit=20`) — `Category:Living people`
   is routinely truncated away on biography articles.
2. Two ingest paths call the gate with **no categories at all**: pre-narrated
   (`server/preNarrated.ts:127`) and sourcing expand (`server/sourcing/expand.ts:47`).
3. The standing audit re-runs the gate with `categories: []`
   (`scripts/archiveStats.ts:66-72`), so `safety violations=0` is a false green.
4. The client fallback gate fails open when the server is unreachable
   (`src/services/eligibilityService.ts:48,58`) — exactly the conditions under which
   ungated live topics are published.

Fix: complete category coverage (paginate `clcontinue`) or an explicit
`cltitles=Category:Living people` membership probe; add Wikidata P569/P570
birth/death resolution for person-shaped titles (`server/wikidataService.ts` already has
`isPersonEntity`); pass categories on every ingest path; make the audit hydrate real
categories; fail closed on live-topic gating.

Note: F-03 must land **before or with** F-01, otherwise widening the serving set widens
the leak.

**Landed as:**
- `server/wikiSafety.ts` — `fetchCompleteCategories` paginates `clcontinue` (no more 20-category
  cap) and answers under the *requested* title as well as the canonical one (redirects);
  `probeCategoryMembership` runs the exact `Category:Living people` membership probe;
  `gatherSafetySignals` resolves Wikidata P569/P570 for person-shaped titles and marks the set
  incomplete when the API fails.
- `server/eligibility.ts` — the gate now reads Wikipedia's own tense convention from the lead
  sentence (`is a <role>` vs `was a <role>`) alongside living-category / membership / infobox
  signals, and `strictPersonGate` fails an unverifiable biography **closed**. Nouns that are as
  often a thing as a person (model, host, artist, forward, author…) only count for a
  person-shaped subject — which is why "Cow tipping", "Flyby anomaly", "Eskimo words for snow"
  and "Archaeology of Igbo-Ukwu" stay served.
- `server/preNarrated.ts` and `server/sourcing/expand.ts` pass categories;
  `scripts/archiveStats.ts` hydrates real signals, so `safety violations=0` is now a true green
  instead of a vacuous one. The client fallback (`src/services/eligibilityService.ts`) fails closed.
- `npm run archive:safety -- --apply --all --pool` retires violators, stamps verified signals
  (`safetySignalsVersion`) on rows and pool cards, and `--restore` re-admits anything a
  superseded gate over-retired (audit trail: `retiredReason='safety_sweep'`). Current state:
  469 active / 469 stamped / 0 violations / 0 unverified / 392 servable, 0 duplicate groups.
- Boot self-heals: `server.ts` runs the stamping sweep in the background on start.
- The client's parity gate, `POST /api/topics/eligibility`, was admin-gated (`requireAdminAuth`) and
  its only caller is a browser, which sends no admin key: every real request answered 503, the
  client failed closed and live discovery returned nothing. It is a read-only classifier over public
  Wikipedia data, so it is now open to any client with its own rate budget (`eligibility` in
  `LIMIT_POLICIES`); `npm run deck:e2e` checks it answers 200 with no `Authorization` header.
- `sweepPoolSafety` re-checks a card when its stored verdict is *not current*, not merely when a
  field is missing: staleness is `safetySignalsVersion !== SAFETY_SIGNALS_VERSION || 
  !safetyVerified || no categories`. Without the version term, bumping `SAFETY_SIGNALS_VERSION`
  to change the gate's rules re-gated nothing — every card verified under the old rules stayed
  verified forever, and the bump was decoration. A title the gate could not resolve is left
  alone (and stays stale, so the next sweep tries again); only a verdict of *not safe* deletes.
- Tests: `tests/v1GapF03.test.ts` (pagination, membership probe, fail-closed, tense taken from
  the lead sentence only, and a corpus of real archive/pool lead sentences) and
  `tests/safetySweep.test.ts` (which cards the sweep asks about, what a missing verdict does to
  content, with the gate injected so the outage path is pinned without network).
