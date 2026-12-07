# Riffle deck pipeline → app: the bridge

Implements §8 of [riffle-deck-pipeline.md](./riffle-deck-pipeline.md): how a deck that
`riffle-pipeline/` publishes reaches a reader in the app. The pipeline is a separate,
hermetic Python project; it does not import app code and the app does not import it. The
document on disk is the only seam.

```
riffle build --url …            →  out/published/<slug>.json        (§8 document)
npm run dev                     →  imports it, no CLI run           →  data/contentPool.json
```

`npm run deck:import -- <run dir>` still exists for an explicit, one-off import (and prints the
deep link), but a running dev server imports on its own: 8 seconds after boot and every 15
minutes after that. `DECK_AUTOREIMPORT=0` turns it off, `=1` turns it on in production (off
there by default — the pipeline's output directory does not ship, and an unattended publish
belongs where someone is watching the log), `DECK_AUTOREIMPORT_INTERVAL_MINUTES` and
`DECK_AUTOREIMPORT_LIMIT` set the cadence and the per-pass cap, and `RIFFLE_DECK_DIR` says where
the pipeline publishes (default `riffle-pipeline/out/published`).

| File | Role |
| --- | --- |
| `server/deckPipeline/document.ts` | the §8 shape in TypeScript, plus strict reading |
| `server/deckPipeline/index.ts` | document → `RiffleCard`, the safety gate, the pool merge |
| `scripts/deck-import.ts` | the CLI (`npm run deck:import`) |
| `publishedDeckToStatementCards()` in `src/services/feedService.ts` | renders a published deck as published |
| `tests/deckPipeline.test.ts` + `tests/riffleDeckDocument.json` | the mapping, against the pipeline's real output |

## What a document becomes

| §8 field | app field | why |
| --- | --- | --- |
| `teaser` | `hookSection.rawText` | the app caps a hook at 45 words / 260 chars, and `_teaser` exists in the pipeline to satisfy exactly that cap |
| `chapters[].cards[]` (all of them) | `deck` | the deck is the artifact; card 1 keeps its place because E-CARD-009 is a rule about the deck, not the hook |
| same list, one entry each | `facts` | `isValidCard` and the archive floor count facts, and media used to ride on them positionally |
| `chapters[].image` | the deck card that opens its chapter, and the matching fact | images belong to chapters, and the app caps its fact list at 10 — see "the app eats decks" below |
| `attribution` | `leadAttribution` | Wikipedia's attribution requirement, verbatim, not the `"Via Wikipedia"` default |
| `revision_id` + `source_url` | `id` (sha256) | a re-cut at a new revision is a new card; the import supersedes the card of that title either way, so the curated deck is what gets served |
| `revision_id` | `metadata.sourceRevisionId` | ADR-0005: the card records the exact source revision it was cut from, so the app can answer "which version of the article?" without re-deriving it from prose — and the hook card renders it as an oldid permalink. A missing stamp is a fast-path miss, so pool cards imported before the stamp existed are rebuilt and stamped exactly once. Ids stay hash-keyed; no new archive columns |
| `validation.passed` | the import gate | `false` → refused. A review-queue deck is not a publish |
| `language` | the import gate | anything but `en` → refused |
| `validation.tracking.cards_final` | the import gate | must equal the cards actually present |

`deck` cards carry `passed: true` and empty `failReasons` / `repairs`: a card in a published
document survived the judge and the repair loop, and §8 records that log per *deck* in the
pipeline's own strategy names (`extend_back`, `shift_start`, `insert_intro`, `drop`), which are
not the app's `RepairKind` vocabulary. Translating them here would put a guess in the one field
whose job is to say what happened to a card.

## The app eats decks; the provenance marker stops it

`flowingDeckToStatementCards()` was written for decks the app chunked itself, where its filters
*are* the validator. Run against a pipeline-published document — 28 cards, all of them validated upstream — it
rendered 13 slides: **12 of the 28 cards, and 3 of the document's 5 images**. Cards failed the
app's §C checks, the hook-overlap rule or the word bounds, and images fell past `MAX_FACTS = 10`
(the fact list caps at 10 and media is carried positionally from it, so every image past the
tenth card is gone).

A deck the pipeline published is not raw material. So:

* `metadata.deckProvenance: 'riffle-pipeline'` marks a bridge-imported card;
* `publishedDeckToStatementCards()` maps such a deck straight to statement cards — no
  `chunkIntoCards`, no §C filter, no hook-overlap drop — with media read from the deck card itself;
* `DeckCard` gained optional `mediaUrl` / `mediaType` / `mediaAttribution` / `mediaCaption`, so a
  deck's images travel with the deck. App-chunked decks leave them unset and keep the positional
  carry-over unchanged.

With the marker: 29 slides — the hook plus all 28 cards, in order, each with the image its
chapter opened on. (The app's media cadence then pads some text-only slides with the lead image,
as it does for every deck; that is the app's visual rhythm, not the deck's.) The test
`without the provenance marker the app eats the deck, which is why it exists` asserts the
opposite case, so the exemption cannot rot into something that does nothing.

The marker had to be honoured in two places, and for a day it was honoured in only one.
`publishedDeckToStatementCards()` governs what a *reader* is served; the pool's own loader
(`cleanCard()`) still ran `standardizeFacts()` over every card it read back from
`contentPool.json`, and that trims to `MAX_FACTS = 10`. A 30-slide deck was therefore written to
disk whole and came back as 10 slides on the next start: curated while the process that imported it
was alive, silently un-curated after a restart. `cleanCard()` now skips its dropping filters and
the trim for a marked deck — text and media sanitizing still apply — pinned by
`pool cleanup keeps a curated deck whole` and proven end to end by `npm run deck:e2e`.

## Who may overwrite a deck

A deck and the app's mechanically chunked card for the same article end up with the same id —
both are derived from the title — so only one of them can be in the pool, and "who writes last"
is the whole question. Two rules settle it:

- **An import supersedes.** `importDeckDocuments` replaces the card of that title, because a
  planned, rewritten and judged deck is a better version of the topic than sentence extraction.
  `--add-only` publishes only topics the app has never served.
- **A deterministic writer may not evict one.** `metadata.deckProvenance` is a write lock: the
  live-upgrade path — `POST /api/topics/curate`, which re-harvests one title in the background —
  refuses a title whose card came from a published document and answers
  `{"queued": false, "reason": "pipeline_deck"}`, so the caller is told instead of left guessing.
  Without the lock, a routine quality-version bump would quietly swap 30 authored, judged, sourced
  cards back for extracted sentences while the topic was serving.

The app's own sourcing path keeps its behaviour for every topic the pipeline has not published;
the lock only applies to cards the bridge wrote.

## What is refused, and by whom

Two gates, in this order:

1. **the document itself** (`parseDeckDocument`) — `validation.passed !== true`, no attribution,
   non-English, an empty deck, a card count that contradicts its own `tracking.cards_final`.
2. **the app's floor** (`deckImportProblems`) — fewer than 6 cards (the app ignores a deck under
   `MIN_FACT_CARDS = 5` and serves the fact list instead, so a short deck would not be the deck
   anyone reviewed), a hook under 50 characters (the pool's `isValidCard` would drop the card at
   the next load), an unrecognised license.

Then the app's own safety gate runs, strictly:

```ts
await assessTopicSafety({ title, text: teaser, … }, { strict: true })
```

That is the same fail-closed call `expandVerbatimItem` makes: complete category list, Wikidata
vitality for a person-shaped title, unknown is not allowed to publish. The pipeline's stage-2
prefilter and the app's gate ask different questions — the pipeline drops a page with
`Category:Living people` while planning, the app refuses to *serve* an unverified biography — and
the app's answer governs serving. Its signals are stamped onto the card
(`categories`, `birthYear`, `deathYear`, `personEntity`, `vitalityVerified`, `safetyVerified`,
`safetySignalsVersion`) so the serving-time re-check needs no network round trip.

`--force` gets past 1's *verdict* and past 2, for a local look: a review-queue deck can be read in
the browser, and the import prints the reason it is not publishable so nobody mistakes that deck
for a published one. It buys nothing else — a file with no attribution, or whose card count
contradicts its own tracking, is refused with or without the flag, because it is not a published
document at all. And the timer pass has no force: only a person at a keyboard asks for this.

## Reading it

```bash
cd riffle-pipeline && uv run riffle golden --config config/golden.yaml
cd .. && npm run deck:import -- riffle-pipeline/out/golden/<utc>
npm run dev        # http://localhost:3000/?t=<cardId>
```

`?t=<cardId>` is the app's deep link (`parseDeepLink` in `src/App.tsx` → `sharedTopicId` on the
feed request), which pins the topic at slot 0 instead of hoping the ranker surfaces it. Import into
a scratch pool with `DATA_DIR=/tmp/riffle-check npm run deck:import -- …`.

Or let the machine do all of it:

```bash
npm run deck:e2e
```

That drives the shipped CLI, the pool file, a real boot (archive hydration, the safety sweep, the
deck import loop) and `POST /api/feed` in a scratch `DATA_DIR`, and prints what it found. It needs
network — publishing runs the real safety gate — so it is not in CI; it is what you run after
touching the pipeline's output shape or anything in `server/deckPipeline/`.

## The timer pass costs nothing when nothing changed

`metadata.deckContentHash` is the deck's content — title, language, attribution, teaser, every
card's text and range — hashed. `importDeckDocuments` skips a document whose id *and* content
hash the pool already holds, before the safety gate runs, so a pass over an up-to-date directory
is one directory read and a few hashes; only a genuinely new or edited deck costs a Wikidata
round trip. The id alone would not do: it is keyed to the source revision (so serving knows which
revision a reader is looking at), and an in-place edit at the same revision is a different deck.

The hash alone is not enough, and the shipped pool was the counter-example: it carried a Chernobyl
card holding 10 of the deck's 30 slides whose hash matched its document exactly, because the hash
describes the *document* and not what the builder made from it. So the fast path also requires that
the card in the pool holds as many slides as `deckCardFromDocument()` would produce today; when it
does not, the deck is rebuilt and the run says so. A fingerprint a re-import cannot repair is a
fingerprint guarding a broken card.

The cap exists for the same reason as the background scheduling: `riffle golden` publishes twelve
decks in one go, and a boot that gated twelve living-person articles before serving a feed would
feel like a broken server. The newest documents go first, so a deck published while the app is
running is in the pool inside one interval.

## Nobody types anything: the loop, and the dev server that starts it

`riffle build` takes one URL. It was never meant to decide what to read, and it does not — stage 1
does. `riffle loop` is the part that remembers and budgets:

```bash
cd riffle-pipeline && .venv/bin/riffle loop --dry-run --pool-size 20   # what stage 1 would pick
.venv/bin/riffle loop --max-topics 2 --pool-size 20 --interval-minutes 60 --forever
```

Each pass scores a fresh pool through stage 1, builds the top candidates with the real
`riffle build` (stages 2–8, one run id and one captured log each, in its own run directory), and
publishes into `paths.published_dir` — the directory the import pass above reads. Two things make
it a loop rather than a shell script:

* **A ledger**, `out/loop/ledger.json`, keyed by the normalised article title. A topic that was
  published, or sent to the review queue, is never picked again — without that, "ongoing" would
  mean the same three articles every hour and a pool that never grows. A build that *died* is sorted
  into one that will clear on its own (503, a full meter, a timeout: retried by the next pass,
  because a saturated afternoon must not shelve a whole pool) and one that will not (retried only
  with `--retry-failed`). What stage 1 rejected is not in the ledger at all: those rows go to
  `assessments.jsonl` every pass, since a threshold is tuned by watching what it kept saying no to.
* **A budget.** `--pool-size` bounds what stage 1 fetches and scores, `--max-topics` bounds what a
  pass builds (a deck is roughly 140 model calls), and a pass *stops* when every build in it failed
  on the same quota message, because an exhausted meter answers identically until it refills and
  continuing would pay the backoff for the privilege.

`npm run dev` starts that loop as a child process (`startDeckBuildLoop` in
`server/deckPipeline/buildLoop.ts`), so booting the app is the whole job: curate → build → publish
→ import → serve. Its lines land in the same log, and together they read

```
[DeckLoop] riffle loop --forever --max-topics 2 --pool-size 20 --interval-minutes 60 (in .../riffle-pipeline)
pass 1: 1 published, 0 to review, 0 failed - $0.3100
  + chernobyl-disaster
[DeckImport] published 1 deck(s) into the pool
```

Off in production unless `RIFFLE_LOOP=1`, and off when there is no `GEMINI_API_KEY` or no pipeline
checkout (the log says which, and how to fix it). A pass that fails is *not* relaunched — the child
exits, prints its reason once, and leaves the app running. Knobs: `RIFFLE_LOOP_MAX_TOPICS`,
`_POOL_SIZE`, `_INTERVAL_MINUTES`, `_SOURCES`, `RIFFLE_BIN`, `RIFFLE_PIPELINE_DIR`; run it on its
own with `npm run deck:loop` (or one pass with `npm run deck:once`).

What stays a human action: a deck stage 8 refused goes to that run's `review-queue.json` and the
loop marks it final, because the loop's opinion of a topic is stage 1's score plus stages 4–7's
veto, not a licence to publish.

## What `localhost:3000` is allowed to ask for

A published deck arrives over HTTP the same way anything else does, so the request budget matters:
`server/rateLimit.ts` decides what the limiters count, and they count `/` and `/api/*` only.

That distinction exists because of a bug. In dev, Vite's middleware serves every source module,
dependency chunk and source map through the same Express app the global limiter is mounted on, so
**one page load is roughly a hundred counted requests**. Opening the app twice spent the entire
global budget and the third load returned the limiter's sentence *as the document* — a browser
showing "Too many requests, please try again later." with nothing unusual going on, and a message
that named no limit among the ones that could have produced it. A refusal now says which
(`(feed: 30 per 1 min)`), and `/api/*` is the only thing counted.

The second bug was in the buckets rather than the skip rule, and it is the one a reader feels.
Four endpoints of very different cost shared `feedLimiter`'s 30 per minute: `/api/feed` (one
ranking pass), `/api/topics/:id/chapters` (one call per page a reader turns), `/api/media/resolve`
(one per card with an empty slot) and `/api/wikimedia` (dozens per live-discovery pass). So reading
two decks, or letting the client discover topics once, spent the feed's budget and the next
`/api/feed` was refused — **the app 429s itself into showing no topics**. The other half of the
same bug: several unrelated endpoints refusing at once (`telemetry/batch`, `eligibility`,
`wikimedia`) is the shared global bucket, not three separate problems.

Budgets now live in `LIMIT_POLICIES` (`server/rateLimit.ts`), one per kind of cost, on the
principle that **a legitimate minute has to fit inside it**:

| scope | / min | what it bounds |
| --- | --- | --- |
| `global` | 400 | flood guard over every `/api/*`; above the loudest real session (~100), far below a script |
| `feed` | 30 | one ranking pass per refresh |
| `eligibility` | 30 | the living-person gate, in batches of ≤25 titles |
| `proxy` | 60 | proxied media bytes |
| `media` | 90 | one resolution per card with an empty slot |
| `wikimedia` | 120 | the discovery pass's fan-out to Wikimedia |
| `read` | 180 | paging chapters, resolving a shared link: reading is not flooding |
| `write` | 10 | bookmarks, reports, the device handshake |
| `admin` | 5 | typed admin actions |

`npm run deck:e2e` replays a pass's worth of requests against a real boot and fails if the feed
refuses during it: the numbers are unit-testable, but *which endpoint sits in which bucket* only
shows up over HTTP. Two client behaviours changed with it — a refusal from our own proxy is no
longer retried straight against Wikipedia (that is how an IP gets throttled for real), and a
throttled eligibility batch waits out one `Retry-After` before failing closed.

The eligibility endpoint itself was dropping topics in a third way. `POST /api/topics/eligibility`
is the gate the browser calls before serving live-discovered topics, and it was admin-gated. A
browser holds no admin key, so it answered **503 to every request ever made**, and
`checkTopicsEligibility` — correctly — read a silent gate as "not eligible" and blocked the batch.
Client-side discovery has therefore never returned a topic, in dev or in production. It is a
read-only classifier over public Wikipedia data, so it now has its own budget instead of a wall.

## Gaps, deliberately left open

* **The archive round trip loses the marker.** `server/archiveDeck.ts` rebuilds card metadata from
  slide columns (`source_origin`, `source_key`), so carrying `deckProvenance` into the permanent
  archive needs a new column or a new `topic_type` value. Until then an *archived* deck-pipeline
  topic comes back through the app's §C filtering and can lose cards. The pool path — where a spot
  check happens — is unaffected. The TODO sits where someone would hit it.
* **`sourceSentences` on the archived deck** is the card's own text when `article.json` is not
  beside the document (a copied-out `published/` directory, a `published_dir` outside the run). The
  pipeline's `decks/<slug>/article.json` is read when present, so ranges stay traceable in a run.
* **The loop never publishes over a gate.** It runs the same `riffle build`, so a deck stage 8
  refuses is recorded in the ledger and left out of the published directory. Nothing in the loop
  path can put a card in the pool that `safetyGateEnabled` would not have approved.
* **`RIFFLE_PUBLISHED_DIR` and `RIFFLE_DECK_DIR` have to agree.** The loop publishes where the
  pipeline is configured; the app reads `riffle-pipeline/out/published` unless told otherwise. Point
  both at the same directory, or the loop builds decks the app never sees.
