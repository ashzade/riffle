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
| `revision_id` + `source_url` | `id` (sha256) | a re-cut at a new revision is a new card; `--replace` is how it takes the old one's slot |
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

`--force` publishes past 1 and 2 for a local look. It is not a publishing path.

## Reading it

```bash
cd riffle-pipeline && uv run riffle golden --config config/golden.yaml
cd .. && npm run deck:import -- riffle-pipeline/out/golden/<utc>
npm run dev        # http://localhost:3000/?t=<cardId>
```

`?t=<cardId>` is the app's deep link (`parseDeepLink` in `src/App.tsx` → `sharedTopicId` on the
feed request), which pins the topic at slot 0 instead of hoping the ranker surfaces it. Import into
a scratch pool with `DATA_DIR=/tmp/riffle-check npm run deck:import -- …`.

## The timer pass costs nothing when nothing changed

`metadata.deckContentHash` is the deck's content — title, language, attribution, teaser, every
card's text and range — hashed. `importDeckDocuments` skips a document whose id *and* content
hash the pool already holds, before the safety gate runs, so a pass over an up-to-date directory
is one directory read and a few hashes; only a genuinely new or edited deck costs a Wikidata
round trip. The id alone would not do: it is keyed to the source revision (so serving knows which
revision a reader is looking at), and an in-place edit at the same revision is a different deck.

The cap exists for the same reason as the background scheduling: `riffle golden` publishes twelve
decks in one go, and a boot that gated twelve living-person articles before serving a feed would
feel like a broken server. The newest documents go first, so a deck published while the app is
running is in the pool inside one interval.

## Gaps, deliberately left open

* **The archive round trip loses the marker.** `server/archiveDeck.ts` rebuilds card metadata from
  slide columns (`source_origin`, `source_key`), so carrying `deckProvenance` into the permanent
  archive needs a new column or a new `topic_type` value. Until then an *archived* deck-pipeline
  topic comes back through the app's §C filtering and can lose cards. The pool path — where a spot
  check happens — is unaffected. The TODO sits where someone would hit it.
* **`sourceSentences` on the archived deck** is the card's own text when `article.json` is not
  beside the document (a copied-out `published/` directory, a `published_dir` outside the run). The
  pipeline's `decks/<slug>/article.json` is read when present, so ranges stay traceable in a run.
* **Nothing runs this automatically.** An accepted deck is content; publishing content stays a human
  action. `riffle golden` measures decks, and `deck:import` is where a person decides to look at one.
