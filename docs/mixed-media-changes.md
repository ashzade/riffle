# Change Plan: Mixed-Media Fact Cards (implements docs/mixed-media.md)

> **Status: IMPLEMENTED** (all 10 items done; verification results at the bottom).

Ordered by dependency. Each item lists the file(s) and the concrete change.

## 1. Data model — per-fact media fields ✅

### `server/types.ts`
Extend `SmartScrollFact` (currently only `id/title/text/focusTag`):

```ts
export interface SmartScrollFact {
  id: string;
  title: string;
  text: string;
  focusTag?: string;
  mediaUrl?: string;
  mediaType?: SmartScrollMediaType;   // 'video' | 'image' | 'text_dominant'
  mediaTier?: SmartScrollMediaTier;
  mediaSource?: string;
  videoUrl?: string;
  videoThumbnailUrl?: string;
  youtubeVideoId?: string;
  aspectRatio?: string;
  mediaAttribution?: string;
  mediaCaption?: string;
}
```

### `src/services/feedService.ts`
Mirror the same fields on the client-side `SmartScrollFact` interface (it duplicates the server type today).

### `src/types/index.ts`
No change — `FeedCard` already has every media field needed.

## 2. Media cadence helper (new, shared) ✅

*Implemented as `src/utils/mediaCadence.ts`; the server imports it directly from `src/` (tsx resolves it, matching the existing `seedTopics.js` import pattern) rather than a twin file. `applyMediaCadence` keeps the pacing card's `mediaUrl` set (rendered as a 40% background wash) and only flips `mediaType` to `text_dominant`.*

### New `src/utils/mediaCadence.ts` + twin in `server/` (or import from a shared path)
Deterministic ~75/25 rhythm, not pure random, so pacing cards appear periodically (verification item §4.2 depends on this):

- `applyMediaCadence(cards: FactMedia[]): void` — mark every 4th fact card (indices 3, 7, 11, …) as `mediaType: 'text_dominant'` with media fields cleared. Deterministic per position ⇒ stable rhythm across reloads.
- Apply at the **fact level** in exactly three places: `transformCardToTopic` (server cards), `buildLiveTopic` / `fetchRandomHistoricalTopics` (client live topics), and `fetchWikipediaCard` (server harvester) — pick the transform layer for server cards so seed + dynamic cards pace identically.
- Keep the existing 15% *card-0* pacing roll in `contentPool.ts` untouched (that's the topic-level hook card, a different layer).

## 3. Server harvester — `server/contentPool.ts` ✅

*Implemented. Deviations: (a) license gate is `public domain|cc0|cc by` on `LicenseShortName` (fair-use files like the Antikythera 3D render are dropped); (b) pool backfill is handled client-side in `transformCardToTopic` (legacy facts without media → cadence) rather than in `initContentPool`, which is simpler and covers both pool and DB-sourced cards.*

### New `fetchPageGallery(pageTitle): Promise<GalleryImage[]>`
- MediaWiki Action API: `action=query&titles=<page>&prop=images&imlimit=10&format=json&formatversion=2`, then a second call `prop=imageinfo&iiprop=url|mime|extmetadata&iiurlwidth=960` for the returned titles.
- Filters:
  - Drop UI artifacts by filename: `ambox`, `disambig`, `edit-clear`, `crystal_clear`, `icon`, `logo`, `flag of`, `map of` (per doc §3.1).
  - Drop non-images (`mime` must be `image/*`).
  - License gate via `extmetadata`: keep only `License`/`LicenseShortName` matching public domain / CC0 / CC-BY(-SA) (reuse the `PERMISSIVE_LICENSE` regex pattern from `mediaResolver.ts`); capture `Artist` for attribution.
- Return up to ~10 distinct images, excluding the page's lead/thumbnail image (that belongs to card 0).

### `fetchWikipediaCard`
- After facts are built, call `fetchPageGallery` once per page and assign each fact a **distinct** image (round-robin over the gallery; if fewer images than facts, the surplus facts get `mediaType: 'text_dominant'`).
- Set `fact.mediaType = 'image'`, `fact.mediaTier = 4`, `fact.mediaSource = 'Wikimedia Commons'`, `fact.mediaAttribution` from `extmetadata.Artist`, `fact.mediaCaption` from `extmetadata.ImageDescription` (sanitized, truncated).
- Do **not** run the full `resolveMediaForCard` cascade (Wikimedia video / NASA / YouTube) per fact — that's too expensive at 12 facts × 24 cards/refresh. Facts get gallery images only; card 0 keeps the existing tiered cascade.
- Apply `applyMediaCadence` to the fact list.

### `buildSeedCards`
- Seed facts come from `seedTopics.ts`; pass through any per-fact media the seed data now carries (item 6), falling back to `text_dominant`.

### `cleanCard`
- Pass fact media fields through the sanitize pipeline; dedupe fact `mediaUrl`s within a card so two facts can't ship the identical URL.

### Pool persistence / backfill
- `data/contentPool.json` is currently empty (fresh checkout), so no migration is needed today. But the pool persists across restarts: in `initContentPool`, when loading a card whose facts lack media fields, mark those facts `text_dominant` (graceful degradation) — optionally trigger a one-time lazy re-harvest of gallery images in the background.

## 4. Client live paths — `src/services/wikipediaService.ts` ✅

*Implemented. Deviation: `fetchRandomHistoricalTopics` was NOT refactored into `buildLiveTopic` (its id scheme, stats, and category differ); instead both call the shared `assignFactMedia()` helper, so the gallery-assignment + cadence logic lives in exactly one place.*

### New `fetchPageImages(title): Promise<GalleryImage[]>`
- Same `prop=images` + `imageinfo` harvest as the server, routed through the existing `wikimediaFetch()` proxy (so the policy UA / CORS handling applies). Degrades to `[]` on failure.

### `buildLiveTopic` (used by search + discovery)
- Fetch the gallery once; assign distinct images to fact cards; apply cadence. Facts without a gallery image get `mediaType: 'text_dominant'` (never inherit card 0's image — that's the original defect).

### `fetchRandomHistoricalTopics`
- Same treatment as `buildLiveTopic` (it builds cards inline rather than via the shared helper — either refactor it to call `buildLiveTopic` or duplicate the assignment; refactoring is preferable, it's ~90% identical code).

### `fetchAdditionalFacts`
- Fetch the page's gallery; collect media URLs already used by `topic.cards`; assign each new fact a distinct unused image (cadence applied to the appended batch so rhythm continues across the horizontal row); facts left without an image → `text_dominant`.

## 5. Client transform — `src/services/feedService.ts` ✅

### `transformCardToTopic` (the core defect fix)
- In the fact-card map, replace `mediaUrl: card.imageUrl` with the fact's own media: `mediaUrl: fact.mediaUrl`, plus `mediaType/mediaTier/mediaSource/videoUrl/videoThumbnailUrl/youtubeVideoId/mediaAttribution/mediaCaption` from the fact.
- **Never** fall back to `card.imageUrl` for a fact. When a fact has no media, set `mediaType: 'text_dominant'` so `StatementTwistCard` renders the text-dominant pacing layout instead of a duplicate image.
- Apply `applyMediaCadence` for any server card whose facts arrived without media (older pool entries).

## 6. Seed topics — `src/data/seedTopics.ts` ✅

*Implemented for all 9 seed topics (45 fact cards). The doc's asset table was aspirational — several listed files don't exist on Commons — so each fact carries the closest **verified** archival image (URLs confirmed to resolve through `/api/proxy-image`, licenses PD/CC only). Notable substitutions: Antikythera's fair-use 3D render was replaced with the Freeth et al. gear schematic (CC BY-SA 3.0); the Kola derrick photo became the 1987 Soviet commemorative stamp (PD); Didius Julianus has only 3 usable images on its page, so 2 of its 5 facts are text-dominant.*

Populate per-fact media for the 45 statement cards across the 6 seed topics, per doc §3.2. For each: `mediaUrl` (thumb.wikimedia.org 960px variant), `mediaType: 'image'`, `mediaTier: 4`, `mediaSource`, `mediaAttribution`, `mediaCaption`. Doc-specified assets:

| Topic | Fact media |
|---|---|
| Antikythera Mechanism | 3D X-ray tomography reconstruction; Fragment B inscription scan; epicyclic gear train schematic; shipwreck bronze statue |
| Voynich Manuscript | Folio 20r botanical; Folio 67v zodiac medallion; Folio 78r balneological nymphs |
| Didius Julianus | Imperial sestertius coin; Castra Praetoria relief; Circus Maximus excavation diagram |
| Tunguska Event | 1927 Kulik expedition fallen forest; silicate spherule scan; Irkutsk barograph trace |
| Kola Superdeep Borehole | Uralmash-15000 derrick photo; 12 km basalt core micrograph |
| Mary Celeste | Brigantine deck blueprint; Admiralty inquiry record; Gibraltar harbor photo |

Prerequisites before committing URLs:
- Verify each URL resolves and passes the image proxy (`getProxiedImageUrl` / `/api/proxy-image`) — several doc-specified assets (e.g. "Irkutsk seismic barograph trace") may not exist on Commons; substitute the closest verified archival image and note the substitution.
- Confirm licenses are PD/CC to match the app's public-domain framing.
- Apply the same 75/25 cadence: where a topic has 4 facts, mark 1 `text_dominant` (no mediaUrl) so seed topics demonstrate the pacing rhythm.

## 7. Suppression refactor — `src/components/TopicRow.tsx` ✅

*Implemented. The check also requires the preceding card to be a narrative/statement card, preserving the original intent (only fact-row neighbors suppress).*

- Change `suppressMedia` from "media key seen in **any** earlier card" (`cards.slice(0, idx)`) to "media key identical to the **immediately preceding** card only" (doc §3.4):

```ts
const prev = cards[idx - 1];
const suppressMedia =
  Boolean(cardMediaKey) &&
  prev !== undefined &&
  getMediaKey(prev) === cardMediaKey;
```

- Cards carrying their own distinct media (items 3–6) will never match the previous card, so they render; only literal URL duplicates stay suppressed. `getMediaKey` already returns `''` for media-less cards, so `text_dominant` facts are unaffected.

## 8. Card rendering — `src/components/cards/StatementTwistCard.tsx` ✅

*Implemented the viewer cap as `maxWidth: min(100%, calc(42dvh * 16 / 9))` on the wrapper (preserves 16:9 while capping height at 42dvh). No `isTextOnly` logic change was needed.*

- No logic change required: `isTextOnly = mediaType === 'text_dominant' || suppressMedia || !hasOwnMedia` already does the right thing once facts carry distinct media.
- One layout guard worth adding: when the 16:9 `SmartScrollMediaViewer` is shown, it consumes ~56% of a phone viewport's height, leaving little for the statement text. Cap the viewer (e.g. `max-h-[42dvh]` on the wrapper in `StatementTwistCard`) or shrink it for fact cards so the fit-text binary search (22–86 px) doesn't bottom out at the minimum on short screens. The 16:9 aspect + native/YouTube controls (verification §4.3) remain intact.
- `text_dominant` pacing cards: the existing background-wash path (`currentBgSrc`) already renders a subtle backdrop; confirm the cadence-marked cards show the atmospheric wash (they will, since they keep `mediaUrl` as a low-opacity bg only if we choose — decision: keep `mediaUrl` set but `mediaType: 'text_dominant'` so the wash uses the fact's own image at 40% opacity; the viewer is omitted by `isTextOnly`).

## 9. No changes needed ✅

*Confirmed: `SmartScrollMediaViewer.tsx`, `server/mediaResolver.ts`, `src/App.tsx`, and the `server.ts` routes all work unchanged. The `/api/wikimedia` proxy allowlist covers `en.wikipedia.org`, so `prop=images|imageinfo` routes through it without changes.*

- `src/components/media/SmartScrollMediaViewer.tsx` — already handles direct video, YouTube embed, image, proxy fallback, and 16:9 clearance.
- `server/mediaResolver.ts` — card-0 tiered cascade stays as-is.
- `src/App.tsx` — `handleLoadMoreTopics` / `handleLoadMoreFactsForTopic` plumbing is already correct; new fact cards flow through the existing dedupe in `setTopics`.
- `server.ts` routes — `/api/feed` passes `SmartScrollCard` through; the extended fact fields serialize automatically. (Confirm the `/api/wikimedia` proxy allowlist covers `action=query&prop=images|imageinfo` — it proxies the whole Action API, so it should.)

## 10. Verification (maps to doc §4) — RESULTS

1. **Server** ✅ — fresh pool, `POST /api/feed` (10 cards): seed facts carry 5 distinct media with 1-in-4 pacing (`iiitii`); live cards e.g. `Hermitage (religious retreat)` = `viiitiiittt` (9/10 media), `Look-alike` = `iiiitiittt` (7/10). Pages whose only image is the lead (e.g. *Black-eyed children*) correctly degrade to all-text facts.
2. **Seed swiping** ✅ — Voynich `iiitii`, Antikythera `viiiti`, Mansa Musa `iiitii` (pacing card keeps the Atlas as a 40% wash, non-adjacent to the hook so it is not suppressed); all seed URLs return 200 through `/api/proxy-image`.
3. **Infinite scroll** ✅ — `fetchRandomHistoricalTopics` returns per-fact gallery images + pacing (`Pinta (disease)` = `nit`); `fetchAdditionalFacts` appends media-bearing facts skipping URLs already used by the topic.
4. **Player integrity** ✅ — viewer wrapper capped at 42dvh×16/9; `tsc --noEmit` and `vite build` both clean.
5. **Degradation** ✅ — `wikimediaFetch` falls back to direct fetch when the middleware is absent; `fetchPageImages` returns `[]` on any failure, leaving facts `text_dominant` (never a duplicated card-0 image).
