# Implementation Plan — Pre-Narrated Media Sources (PRD-004, `docs/more-media.md`)

**Status: IMPLEMENTED** (2026-11) — as-built deviations below; the body of this
document is the original proposal and is kept for traceability.

**As-built deviations:**
1. **APOD migrated to science.nasa.gov (WordPress).** The planetary API
   (`api.nasa.gov/planetary/apod`) still serves real explanation text, but its
   image fields return the NASA logo for every date. `fetchApod` therefore
   harvests the `/apod/` section page (recent APOD links, newest 5) + each APOD
   page's NewsArticle JSON-LD (headline, date, DAM image) and the
   "Explanation:" paragraph. No API key required; `NASA_API_KEY` is reserved in
   `.env` for future use. Dead-media re-resolution re-locates the page the same
   way (degrades if the APOD is no longer listed).
2. **Wikipedia DYK** uses the main page `#mp-dyk` section instead of the PRD's
   `featuredfeed` Atom endpoint (not served by the public Action API).
3. **LoC** uses three verified live `free-to-use` categories (the PRD's slugs 404).
4. **DPLA** remains key-gated — no `DPLA_API_KEY` is configured, so the source
   yields 0 cards until one is added.

**Goal:** ingest NASA APOD, DPLA / Library of Congress, and Wikimedia "Did You Know"
as **additional topic sources** for the existing SmartScroll pool. Each source item
becomes a standard `SmartScrollCard` (hook card + fact cards + media) and flows
through the *same* pipeline, rules, and UI as Wikipedia-harvested cards. No new
card types, no new UI components, no feed-engine changes.

The one architectural decision this plan makes on the PRD's behalf: the PRD describes
"pre-narrated media cards" as a special card kind with a 1-in-3 injection ratio. We
deliberately **do not** do that. The app's existing rules (media.md §2: no cadence/ratio
enforcement in the feed engine; `cleanCard`/`transformCardToTopic` normalization;
80–120 pool with evict-oldest) are the source of truth. Pre-narrated items are just
cards in the pool; their ~30–40 card share of a 120-card pool naturally yields the
"1 in 3" presence the PRD wants, and the feed engine's 4-group multiplexing mixes them
with Wikipedia cards.

---

## 1. Source → Card Mapping

All four sources map onto the existing `SmartScrollCard` shape (`server/types.ts`).
`metadata.narrativeGroup` must be one of the 4 existing groups or the feed engine's
multiplexing/fallback will bucket it into `HISTORICAL_MYSTERY` — so each source declares
a group explicitly.

| Source | `id` scheme | `narrativeGroup` | `hookSection` | `facts` | Media (hook card) | `leadAttribution` / `mediaSource` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| NASA APOD | `apod-{date}` | `SCIENTIFIC_PHENOMENON` | first sentence of `explanation`, ≤ 15 words | remaining `explanation` sentences (≤ 6, ≥ 35 chars each) | `hdurl \|\| url`, **images only** (skip `media_type: video/mpeg`) | `NASA APOD` |
| DPLA | `dpla-{uuid}` | `HISTORICAL_MYSTERY` | first sentence of `description` | remaining `description` sentences | first `related[]` IIIF image | `DPLA / {dataProvider}` |
| Library of Congress | `loc-{id}` | `HISTORICAL_MYSTERY` (photographs/maps) / `CULTURAL_LORE` (posters/prints) | first sentence of `description` | remaining `description` sentences | item image URL from `free-to-use` JSON | `Library of Congress` |
| Wikimedia DYK | `wiki-dyk-{sha256(lead sentence)}` | dynamic (heuristic below) | the "Did you know…" statement, verbatim (HTML stripped) | first 2–3 sentences of the linked article's REST summary | article lead image (`originalimage` via REST summary) | `Wikipedia` |

DYK group heuristic (applied to the linked article title + summary): space/planet/star/
galaxy/telescope → `SCIENTIFIC_PHENOMENON`; person names / biographical patterns →
`BIOGRAPHICAL_INTRIGUE`; war/battle/ancient/medieval → `HISTORICAL_MYSTERY`;
default → `CULTURAL_LORE`.

**Facts are text-dominant by design for all four sources.** The mixed-media rule
(`docs/mixed-media.md` §3.1, `TopicRow` media-key dedupe) forbids a fact card from
repeating the topic card's media, and these sources supply exactly one image per item.
So: the hook card carries the source image; facts carry no `mediaUrl` and render as
text-dominant pacing cards (same as any fact without its own media). The 75/25 cadence
and the client's media viewer handle rendering — no client changes.

**Attribution chip (PRD §6):** already covered. `SmartScrollMediaViewer` renders
`card.mediaAttribution || card.leadAttribution || card.mediaSource`. Setting
`leadAttribution`/`mediaSource` per the table above produces the "Source: NASA APOD"
chip with zero client work.

**Fields every built card must populate** (so `cleanCard` and `transformCardToTopic`
treat it identically to a harvested card):

- `id`, `title`, `sourceUrl` (APOD: `https://apod.nasa.gov/apod/ap{YYYYMMDD}.html`;
  DPLA/LoC: item page URL; DYK: the linked article URL)
- `hookSection: { title, rawText }` — `rawText` = full sanitized narrative (≥ 50 chars,
  else the item is rejected by `isValidCard`)
- `facts[]` — each `{ id: {cardId}_fact_{n}`, title, text, focusTag }`
- `mediaType: 'image'`, `mediaTier: 4`, `mediaSource`, `imageUrl`, `leadAttribution`
- `takeaways` (`buildTakeaways`), `estimatedReadSeconds` (`estimateReadSeconds`) —
  reuse `server/chronology.ts` exactly as `fetchWikipediaCard` does
- `focusTag: narrativeGroup.replace('_', ' ')`, `addedAt: new Date().toISOString()`,
  `metadata: { curationType: 'automatic', slotIndex: 0, narrativeGroup, parentCategory:
  '<Source Name>' }` plus one new optional metadata field: `sourceOrigin:
  'pre_narrated'` and `sourceName` (see §4 re-resolution)

---

## 2. New Module: `server/preNarrated.ts`

One new file, no new dependencies (the DYK Atom feed is parsed with a small regex
extractor over `<entry>` blocks — `fast-xml-parser` is not in `package.json` and the
feed shape is fixed).

### 2.1 Shared normalizer (reuses existing helpers from `server/contentPool.ts`)

```
buildPreNarratedCard({ id, title, sourceUrl, narrative, group, mediaUrl, attribution, mediaSource, focusTag })
```

1. `sanitizeText(narrative)` — strips HTML (covers the DYK Atom HTML content),
   collapses whitespace, decodes entities.
2. `splitProtectedSentences()` → sentence list; drop < 35-char and citation/stub
   sentences (same filters as `fetchWikipediaCard`).
3. Hook = first sentence (APOD: truncated to 15 words per PRD).
4. Facts = remaining sentences, up to 6, each run through
   `resolveLeadingPronouns(sentence, title)`; dedupe with the existing
   `normalizeContentFingerprint` / `hasOverviewOverlap` checks (export these two from
   `contentPool.ts` or move both to a shared `server/textUtils.ts` — prefer the move;
   `contentPool.ts` currently owns them privately).
5. Reject the item if: no `mediaUrl`; sanitized narrative < 50 chars; fewer than 2
   total sentences (PRD §5.3 body boundary of 2–4 sentences → we allow 2–6, matching
   the app's existing fact counts); or known dimensions < 800×600 (use the existing
   `meetsQualityThreshold` from `mediaResolver.ts` — **not** the PRD's 600px; the app's
   rule wins). Unknown dimensions pass through (client error shield is the backstop,
   same as today).

### 2.2 Fetchers (each returns `SmartScrollCard[]`, all failures degrade to `[]`)

All fetches: 4 s `AbortController` timeout, `WIKIMEDIA_USER_AGENT` for Wikimedia
hosts, per-source error logging, never throw.

- **`fetchApod()`** — `GET https://api.nasa.gov/planetary/apod?api_key={NASA_API_KEY || DEMO_KEY}&count=10`.
  Filter `media_type === 'image'`; media = `hdurl || url` (APOD returns `width`/`height`
  — run the quality threshold). `explanation` (newline-joined) is the narrative.
  DEMO_KEY allows 30 req/hr; one 10-item call per 6 h is well within budget.
- **`fetchDpla()`** — `GET https://api.dp.la/v2/items?q=*&rows=15&api_key={DPLA_API_KEY}`.
  **Skip entirely (log once) if `DPLA_API_KEY` is unset** — the API requires it.
  Media = first `related[]` entry with an image `url` (IIIF full image; the existing
  `/api/proxy-image` route streams arbitrary hosts, so IIIF works unchanged).
  *Verify the exact `related`/`objects` JSON shape against a live response during
  implementation before wiring the field paths.*
- **`fetchLoc()`** — `GET https://loc.gov/free-to-use/photographs/?fo=json` and
  `.../maps/?fo=json` (no key required). Items carry `id`, `title`, `description`,
  `related[]` images, and a page `url`. *Verify JSON shape live first, same as DPLA.*
- **`fetchDyk()`** — `GET https://en.wikipedia.org/w/api.php?action=featuredfeed&feed=dyk&feedformat=atom`.
  Regex-extract up to 8 `<entry>` blocks: `<title>`, `<content type="html">`, and the
  lead article link inside the content. Then per entry: REST summary
  (`/api/rest_v1/page/summary/{title}`) for the 2–3 sentence body + `originalimage`
  (reuse the exact fetch pattern from `fetchWikipediaCard`; it already handles
  stubs/disambiguation rejection). DYK content is HTML-entity-encoded inside the Atom
  — decode before `sanitizeText`.

### 2.3 Harvest entry point

```
harvestPreNarrated(existingIds: Set<string>, cap = PRE_NARRATED_CAP): Promise<SmartScrollCard[]>
```

Runs the four fetchers with `Promise.allSettled`, concatenates, dedupes against
`existingIds` (by `id` — the PRD's `apod-{date}` / `dpla-{uuid}` / `loc-{id}` /
`wiki-dyk-{hash}` schemes are stable across days, which is the dedupe the PRD §5.4
asks for), and returns up to `cap` new cards. `PRE_NARRATED_CAP` env, default **40**.

---

## 3. Pool Integration (`server/contentPool.ts`)

- **`refreshContentPool()`**: after the Wikipedia category harvest, if
  `newCards.length < 24`, top up with `harvestPreNarrated(existingIds)`. The existing
  `trimPool()`/`evictOldest()` then keep the pool at ≤ 120 — no pool-size changes.
- **`initContentPool()`**: the existing "< 40 cards → background refresh" trigger
  already calls `refreshContentPool()`, so pre-narrated sources come online
  automatically on a cold start. No separate init path needed.
- **Persistence**: unchanged — cards land in `data/contentPool.json` via the existing
  `writeFile` in `refreshContentPool` and load through `cleanCard` on restart.
  `cleanCard` needs no change: pre-narrated cards already pass its media/fact
  normalization (facts have no `mediaUrl` → `text_dominant`, which is the intended
  state).

**KR1 tension (documented decision):** the PRD's "100+ cards in 48 h" conflicts with
`POOL_SIZE_MAX = 120` (it would evict Wikipedia cards). We cap pre-narrated at 40
(~30% of pool) and keep 80–120 sizing. If the 100+ KR is kept, it must come with
raising `POOL_SIZE_MAX` — a separate, explicit decision.

---

## 4. Dead-Media Re-Resolution (`reresolveFailedMedia` in `contentPool.ts`)

Today, a dead media URL triggers `resolveMediaForCard(title, ...)` — the
Commons/NASA/YouTube cascade. For pre-narrated cards that cascade searches for a
*different* asset than the source intended. Branch on `metadata.sourceOrigin`:

- `apod` → re-fetch APOD for the card's date (id encodes it); if the new image is the
  same dead URL or missing, degrade the hook card to `text_dominant`.
- `dpla` / `loc` → re-fetch the item by its id; same degrade path; final fallback is
  the existing `searchWikimediaImage(title)` (Tier 4) before `text_dominant`.
- `wiki-dyk` → the daily feed can't be re-queried for a past entry; go straight to
  `searchWikimediaImage(title)`, then `text_dominant`.

This keeps the existing failure-log → replacement flow working for the new sources
without burning YouTube quota on them (the re-resolution pass only calls
`resolveMediaForCard` for non-pre-narrated cards).

---

## 5. Scheduling & Env

- **`server.ts`**: add a second `setInterval` (`.unref()`'d) calling
  `harvestPreNarrated` + pool persist every `PRE_NARRATED_REFRESH_HOURS` (default **6**,
  per PRD §5.1), guarded by the same re-entrancy pattern as `refreshContentPool`.
  The 24 h rotation timer stays as-is.
- **`.env.example`** additions:
  - `NASA_API_KEY=` (optional; `DEMO_KEY` fallback works)
  - `DPLA_API_KEY=` (optional; source is skipped without it)
  - `PRE_NARRATED_REFRESH_HOURS=6`
  - `PRE_NARRATED_CAP=40`

---

## 6. Explicit Non-Changes

- `server/feedEngine.ts` — untouched. Trending/control split, slotting, and 4-group
  multiplexing are media- and source-agnostic; pre-narrated cards participate as any
  other pool card. No 1-in-3 ratio enforcement (consistent with media.md §2).
- `src/**` — untouched. `transformCardToTopic` is generic over `SmartScrollCard`;
  `SmartScrollMediaViewer` renders the attribution chip from `leadAttribution`;
  `TopicRow`'s media-key dedupe is a no-op for text-dominant facts; the image proxy
  already streams NASA/DPLA/LoC/Wikimedia hosts.
- `resolveMediaForCard` cascade — untouched (pre-narrated cards carry their own
  source media and never enter the cascade at build time).
- 15% random pacing-card rule — **not applied** to pre-narrated hook cards: their
  whole value is the visual, so the hook always keeps its source image. (Facts remain
  text-dominant, which preserves the pacing rhythm.)

---

## 7. Execution Order

1. **Text-helper extraction** — move `sanitizeText`, `splitProtectedSentences`,
   `resolveLeadingPronouns`, `normalizeContentFingerprint`, `hasOverviewOverlap` from
   `contentPool.ts` into a new `server/textUtils.ts`; re-export so existing call sites
   are untouched. (Pure refactor; `npm run lint` must stay green.)
2. **`server/preNarrated.ts`** — normalizer + 4 fetchers + `harvestPreNarrated`.
   Validate DPLA/LoC JSON shapes against live responses first; adjust field paths.
3. **`contentPool.ts`** — top-up call in `refreshContentPool`; `sourceOrigin` branch
   in `reresolveFailedMedia`.
4. **`server.ts` + `.env.example`** — 6 h timer, env vars.
5. **Docs** — mark `docs/more-media.md` sections with implementation status; add the
   4 sources to the `docs/media.md` pipeline table.

## 8. Verification

1. `rm data/contentPool.json && npm run dev` (cold start triggers the < 40 refresh).
2. `curl -s -X POST localhost:3000/api/feed -H 'content-type: application/json' -d '{"limit":20}'`
   — confirm cards with `mediaSource` ∈ {`NASA APOD`, `DPLA / …`, `Library of Congress`,
   `Wikipedia`}; ids prefixed `apod-`/`dpla-`/`loc-`/`wiki-dyk-`; non-blank
   `leadAttribution`; 2–6 facts each; `hookSection.rawText` ≥ 50 chars.
3. `POST /api/feed/refresh` twice — pool stays ≤ 120, pre-narrated share ≤ 40, no
   duplicate ids, oldest (Wikipedia) cards evicted first.
4. In the browser: a pre-narrated topic renders the source image with the attribution
   chip; fact swipes are text-dominant; no media repeats the hook image.
5. Break a card's image URL (or wait for a 404 upstream) → client reports
   `/api/media/failure` → next re-resolution pass re-fetches from the source (APOD/DPLA/
   LoC) or degrades gracefully; no YouTube quota burned.
6. Restart the server — pre-narrated cards reload from `contentPool.json` and survive
   `cleanCard` unchanged.

## 9. Risks

| Risk | Mitigation |
| :--- | :--- |
| DPLA requires an API key; `q=*` response shape may differ from PRD assumption | Source is skipped (logged) without a key; verify shape live in step 2 before wiring |
| LoC `free-to-use` JSON shape unverified | Same: verify live; source degrades to `[]` on any parse failure |
| NASA `DEMO_KEY` 30 req/hr | One 10-item call per 6 h; real key via `NASA_API_KEY` removes the cap |
| DYK Atom HTML is entity-encoded and occasionally malformed | Regex parser is defensive per-`<entry>`; a bad entry is skipped, never fatal |
| DYK lead images are often small thumbnails | 800×600 threshold on known dims; unknown dims pass to the client error shield (existing rule) |
| KR1 (100+ cards) vs 120 pool max | Documented: cap 40; raising the pool max is a separate decision |
