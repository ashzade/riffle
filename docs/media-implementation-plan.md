# Media Spec: Implementation Plan

**Source of truth:** `docs/media.md` — "Media Architecture: Tiered Resolution Pipeline".
**Goal:** close the documented gaps in `media.md` §6 (items 1–4, 7, 8), keep the
documented by-design behaviors untouched, and update `docs/media.md` so every claim
stays traceable to code.

This plan is self-contained. Work items are ordered; execute them in order. After
each item: `npm run lint` (`tsc --noEmit`), start the server (`npm run dev`,
Express on port **3001**), and run that item's acceptance checks before moving on.

> The older `docs/implementation-plan.md` is a product/visual plan from an earlier
> phase — do **not** treat it as scope here.

---

## 0. Scope

### In scope (gaps to close)

| Item | Gap (`media.md` §6) | Where |
| :--- | :--- | :--- |
| W1 | 8 — no pool rotation | `server/contentPool.ts`, `server/server.ts` |
| W2 | 3 — blanket Commons attribution | `server/mediaResolver.ts` |
| W3 | 4 — YouTube tier practicality | `server/mediaResolver.ts` |
| W4 | 7 — no YouTube error handling | `src/components/media/SmartScrollMediaViewer.tsx` |
| W5 | 1, 2 — verified-video relevance + unverified licenses | `server/mediaResolver.ts` (data table) |

### Already correct — do NOT re-implement (verified against code)

- 4-tier resolution pipeline + Tier 4 image fallback: **every card ends with a
  visual or video payload** (gap-free; `resolveMediaForCard` never returns
  all-null media).
- Direct `.mp4`/`.webm` tiers run before the YouTube iframe tier; YouTube is only
  reached when no direct-file tier produced a result **and** an API key is
  configured (`YOUTUBE_API_KEY` server / `VITE_YOUTUBE_API_KEY` client env).
- 10-second timeout on every external fetch (`fetchWithTimeout`); failures cascade
  to the next tier.
- 15% pacing cards skip Tier 2 video search (`isPacingCard`).
- Feed engine: engagement/time-fatigue scoring, slotting (slot 1 top-5% trending,
  slot 4 10–20% band, slots 3/5 control infusions), `seenIds` + `sectionHash`
  dedup. **Slotting intentionally ignores media tier/type.**
- Pool persisted to `data/contentPool.json`; metrics to `data/metrics.json`.

### Explicitly out of scope — do NOT implement

- Per-chunk media ratios, cadence rules (no back-to-back video limits, no
  max-consecutive, no slot 1–2 restrictions). `media.md` §1/§2: out of scope by design.
- Per-topic video guarantees.
- 60-second YouTube loop requirement (see W3 decision below).
- Seed-card behavior (hand-written text, Tier 4 until superseded) — documented
  deviation §6.5, accepted.
- Audio tier (`.ogg`) — documented deviation §6.6, **deferred**. `server/types.ts`
  already permits `mediaType: 'audio'`; if the owner later requests it: Tier 2b
  Commons search restricted to `.ogg` + `<audio loop>` branch in the viewer.

### Ground rules for the implementing agent

1. **No new npm dependencies.** ISO-8601 duration parsing and license matching are
   small hand-rolled helpers.
2. There is **no test framework**. Verify via `npm run lint` + running the server
   + `curl` against `localhost:3001` + inspecting `data/contentPool.json`.
3. **Update `docs/media.md` as part of each work item** — the doc promises every
   claim is traceable to code. When a gap is closed, remove/retire its §6 entry
   (strike-through with a "closed" note, keep numbering stable) and update the
   affected §1/§3/§4 rows.
4. Keep the existing code style: no semicolons-mandatory, single quotes, 2-space
   indent (match surrounding files).

---

## W1 — Pool rotation + scheduled refresh (gap §6.8)

**Problem.** `refreshContentPool()` is a no-op once the pool reaches
`POOL_SIZE_MAX = 120` (headroom = 0), and there is no removal path — the pool is a
one-time build. `media.md` §3 "Important" note and §6.8.

**Files.** `server/contentPool.ts`, `server/server.ts`.

**Changes.**

1. `server/contentPool.ts`:
   - Add `evictOldest(targetSize: number)`: while `contentPool.length >
     targetSize`, remove the card with the earliest `addedAt` (scan for the min
     index, splice). O(n·k) is fine at ≤120 cards.
   - At the top of `refreshContentPool()`, **before** computing headroom, call
     `evictOldest(POOL_SIZE_MIN)` (80). Harvest logic below it stays unchanged
     (adds up to 24, capped by headroom to 120). After rotation the steady state
     is: refresh → evict to 80 → add up to 24 → ~104 cards.
   - Fix `trimPool()` so it removes **oldest** cards (earliest `addedAt`), not
     `pool[length - 1]`. Currently it splices from the tail, which is where
     *newest* cards are pushed — it is dead code today but wrong by construction.
     Keep it as the post-harvest safety net at `POOL_SIZE_MAX`.
   - Log evictions: `console.log(\`[Pool] evicted ${n} oldest cards to make headroom\`)`.

2. `server/server.ts` (near the pool bootstrap at the bottom):
   ```ts
   const POOL_REFRESH_HOURS = Math.max(0.01, Number(process.env.POOL_REFRESH_INTERVAL_HOURS ?? 24));
   const rotationTimer = setInterval(() => {
     refreshContentPool().catch((err) => console.error('[Pool] scheduled refresh failed:', err.message));
   }, POOL_REFRESH_HOURS * 60 * 60 * 1000);
   rotationTimer.unref();
   ```

**Acceptance.**

- [ ] With a full (120-card) persisted pool: `curl -X POST localhost:3001/api/feed/refresh`
      returns `cardsRefreshed > 0`; after, `data/contentPool.json` has ≤120 cards and
      the oldest `addedAt` is strictly newer than before.
- [ ] With `POOL_REFRESH_INTERVAL_HOURS=0.01 npm run dev`: a scheduled refresh log line
      appears within ~40 seconds with no manual POST.
- [ ] `GET /api/pool/stats` reflects the new pool; `GET /api/feed` still returns 25
      unique cards with fresh `seenIds`.
- [ ] `npm run lint` clean.

**Doc updates.** §3 "Important" note → rotation now exists (describe evict-to-80 +
24h timer + `POOL_REFRESH_INTERVAL_HOURS`); retire §6.8.

---

## W2 — Per-file Commons license verification + accurate attribution (gap §6.3)

**Problem.** Tier 2 (Commons video) and Tier 4 (Commons image) cards are attributed
`Wikimedia Commons (CC BY-SA)` without checking each file's actual license. §1 lists
permissive licensing as "Assumed, not verified".

**Files.** `server/mediaResolver.ts` only.

**Changes.**

1. New helper:
   ```ts
   const PERMISSIVE_LICENSE = /public domain|cc0|cc by(-sa)?/i;

   function commonsLicense(searchResult: any): {license?: string; artist?: string; permissive?: boolean} {
     const meta = searchResult.extmetadata || {};
     const license = meta.LicenseShortName?.value;
     const artist = meta.Artist?.value
       ?.replace(/\s*{{.*?}}.*?}}/g, '')   // strip wiki templates
       .replace(/<[^>]+>/g, '')            // strip wiki HTML
       .trim();
     return {
       license,
       artist: artist || undefined,
       permissive: license ? PERMISSIVE_LICENSE.test(license) : undefined,
     };
   }
   ```
2. Tier 2 (`commonsVideoSearch`) and Tier 4 (`commonsImageSearch`): change the
   imageinfo props to `iiprop=url|size|extmetadata` so each `search` result carries
   license metadata (no extra API call — same request).
3. Candidate filtering in both tiers: for each candidate file,
   - `permissive === true` → keep; attribution =
     `artist ? `${artist}, ${license}, via Wikimedia Commons` : `${license}, via Wikimedia Commons``.
   - `permissive === false` (license present but not permissive, e.g. "Copyrighted")
     → **skip the candidate** (do not use the file).
   - `permissive === undefined` (no license metadata) → keep with the existing
     fallback string (`'Wikimedia Commons (CC BY-SA)'` for images,
     `'Wikimedia Commons'` for videos). This keeps resolution robust when metadata
     is missing.
   - If all candidates are filtered out, the tier yields no result and resolution
     cascades to the next tier (existing behavior).

**Acceptance.**

- [ ] Resolve several fresh cards (refresh + feed) and confirm Tier 2/4 attributions
      name the actual license (e.g. "Public Domain, via Wikimedia Commons",
      "Jane Doe, CC BY 4.0, via Wikimedia Commons") instead of the blanket string.
- [ ] Unit-check the filter logic by calling the search functions directly with a
      query whose results include a "Copyrighted" file (e.g. a famous photographer's
      name) — that file never appears as `videoUrl`/`image`.
- [ ] Missing-metadata path still resolves (no regressions in fallback strings).
- [ ] `npm run lint` clean.

**Doc updates.** §1 licensing row → "Verified per-file for Commons-sourced media
(license lookup at ingest; non-permissive files are skipped)"; §4 table rows 2 & 4
mention the permissive filter; retire §6.3.

---

## W3 — YouTube tier practicality: duration cap (gap §6.4)

**Problem.** `videoDuration=short` means "under 4 minutes", not a short loop. The
tier is also inert without an API key (documented; keep the key-gating, it is by design).

**Files.** `server/mediaResolver.ts` only. (Do after W2 — same file.)

**Changes.**

1. New constant near the top: `const YOUTUBE_MAX_DURATION_SEC = 180;`
2. New small ISO-8601 duration parser (no dependency):
   ```ts
   function parseIso8601Duration(iso: string): number {
     const m = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
     if (!m) return Infinity;
     return (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
   }
   ```
3. In the YouTube tier, after collecting the search results (≤4), make **one
   additional** call:
   `https://www.googleapis.com/youtube/v3/videos?part=duration&key=${key}&ids=${ids.join(',')}`
   (wrap in `fetchWithTimeout`). Build an `id → seconds` map.
4. Select the first result that is (a) embeddable (existing check), (b) CC-licensed
   (guaranteed by `videoLicense=creativeCommon`), and (c)
   `parseIso8601Duration(duration) <= YOUTUBE_MAX_DURATION_SEC`. If none qualify,
   the tier yields no result and resolution cascades to Tier 4.
5. Log when a candidate is dropped for duration so the behavior is observable.

**Acceptance.**

- [ ] With an API key configured (`.env` or `VITE_YOUTUBE_API_KEY` in the server
      process env), a card resolving via Tier 3b carries a video whose `durationSec`
      from the API is ≤ 180.
- [ ] Force the path with a topic whose CC search results are all >3 min → card
      resolves to a Tier 4 image, not a YouTube embed (log line shows the drop).
- [ ] Without an API key, behavior is unchanged (tier skipped, as today).
- [ ] `npm run lint` clean.

**Doc updates.** §4 Tier 3b row: add "duration ≤ 180s (verified via
`videos?part=duration`), falls through to Tier 4 if none qualify"; retire §6.4
(reword the gap as closed; keep the note that the tier is key-gated).

---

## W4 — Client YouTube error handling + fallback (gap §6.7)

**Problem.** Embeds that fail (YouTube error codes 100 = unavailable, 101/150 =
embedding disabled) stay broken in `SmartScrollMediaViewer.tsx`. `media.md` §4.2.

**Files.** `src/components/media/SmartScrollMediaViewer.tsx` only.

**Changes.**

1. Module-level blacklist (persists across remounts for the session; no storage
   API needed):
   ```ts
   const brokenEmbeds = new Set<string>();
   ```
2. In `SmartScrollMedia`, detect the YouTube case by
   `isYouTube = mediaType === 'video' && /youtube\.com\/embed\//.test(videoUrl)`.
3. Add state `const [broken, setBroken] = useState(() => isYouTube && brokenEmbeds.has(videoUrl));`
4. `useEffect` active only when `isYouTube && !broken`:
   - Listen for `window` `message` events. The YouTube IFrame Player posts
     `JSON.stringify({event: 'onError', data: <code>})` via `postMessage` to the
     embedder's window — this works cross-origin without loading the IFrame API
     script.
   - Handler: accept only `e.origin === 'https://www.youtube.com'` or
     `'https://www.youtube-nocookie.com'`; safely parse `e.data` (string or object);
     if `payload.event === 'onError'` and `[100, 101, 150].includes(payload.data)`:
     `brokenEmbeds.add(videoUrl)`; `setBroken(true)`.
   - Cleanup removes the listener.
5. Render: when `broken` (or when `brokenEmbeds.has(videoUrl)`), render the
   `<img>` fallback instead of the iframe, in priority order:
   `card.videoThumbnail` (Tier 3b cards carry the YouTube thumbnail) →
   `card.image` → the existing gradient fallback (re-use that branch's markup).
   Attribution line stays as-is.
6. Do **not** add a `poster` to any `<video>` element — the spec is explicit: no
   poster (no pre-roll).

**Acceptance.**

- [ ] Manually set a card's `videoUrl` to a removed video
      (e.g. `https://www.youtube.com/embed/dQw4w9WgXcQ` replaced with a known-dead ID
      — or use a video with embedding disabled to trigger 101/150): the viewer swaps
      to the fallback image within a few seconds and shows the attribution.
- [ ] Unmount/remount the card (scroll away and back): the broken embed stays
      blacklisted for the session.
- [ ] A healthy YouTube embed renders exactly as before (no console noise from the
      message listener; listener removed on unmount — check in React DevTools or
      by not seeing duplicate listeners after many remounts).
- [ ] `npm run lint` clean.

**Doc updates.** §4.2: document error-code handling (100/101/150 → session
blacklist → image fallback from `videoThumbnail`/`image`); retire §6.7.

---

## W5 — Editorial pass: verified videos + license verification (gaps §6.1, §6.2)

**Problem.** 3 of 4 `VERIFIED_TOPIC_VIDEOS` entries are topically wrong (Antikythera
→ a Coventry clock; Tunguska → an aurora; Voynich → a CD-ROM review clip), and all
four licenses are unverified hand-written strings.

**Files.** `server/mediaResolver.ts` — `VERIFIED_TOPIC_VIDEOS` table only (data,
not logic).

**Process (per entry: Antikythera, Tunguska, Voynich, Moon).**

1. Search Wikimedia Commons for a video topically correct for the subject
   (`.webm`/`.mp4`, short loopable clip preferred, ≤ ~2 min).
2. **Verify the license** on the file description page: must be Public Domain, CC0,
   CC BY, or CC BY-SA. If no permissive clip exists for a topic, **delete the
   entry** rather than ship a wrong or unlicensed clip — the card then resolves
   through Tiers 2–4, which is acceptable by design.
3. Update the entry: `id` (`File:...`), `url` (direct `upload.wikimedia.org` file
   path), `thumbnail` (page thumb or 240p), `attribution` (the real license +
   artist/agency, e.g. `"NASA / DSCOVR, Public Domain"`), `keywords` (keep broad
   enough to still match the section header/title; keep the substring match
   behavior in `resolveVerifiedVideo`).
4. Verify each entry's keyword match still fires: the matching code tests
   `sectionHeader` or `title` substrings — for "Moon" note that "Moon" as a keyword
   substring-matches headers containing "Moon" anywhere; that is existing
   behavior, keep it.

**Acceptance.**

- [ ] Each surviving table entry: video subject matches the topic; file page license
      is permissive; `attribution` states the real license.
- [ ] Trigger the matches (feed a pool built from the matching categories/sections
      or unit-call `resolveVerifiedVideo`) and confirm each fires with the new URL.
- [ ] `npm run lint` clean.

**Doc updates.** §4.1 table → new entries + real attributions; retire §6.1 and §6.2.

---

## W6 — Audio tier (gap §6.6) — DEFERRED, no work

Documented as "never built". No implementation unless the owner explicitly
requests it. If later requested: add a Tier 2b Commons search restricted to `.ogg`
(`srsearch` + `filemime:audio/ogg`), output `mediaType: 'audio'` (already a valid
`server/types.ts` value) with the same attribution rules as W2, and add an
`<audio autoPlay loop>` branch to `SmartScrollMediaViewer.tsx`. Update `media.md`
§4 and retire §6.6 when done.

---

## Execution order & dependencies

```
W2 → W3   (both touch server/mediaResolver.ts; keep sequential, one commit each)
W1       (server/contentPool.ts + server/server.ts; independent of W2/W3)
W4       (client-only; independent)
W5       (editorial data; last — depends on W2's license-verification habit/process)
```

Suggested commit sequence (one per work item, W6 excluded):

1. `W2: per-file Commons license check + accurate attribution (media.md §6.3)`
2. `W3: cap YouTube tier at 180s via duration lookup (media.md §6.4)`
3. `W1: pool rotation — evict-oldest + 24h scheduled refresh (media.md §6.8)`
4. `W4: client YouTube error handling with image fallback (media.md §6.7)`
5. `W5: verified topic videos — topical relevance + license verification (media.md §6.1, §6.2)`

---

## Verification protocol (apply after every work item)

1. `npm run lint` — must be clean.
2. `npm run dev` — Express server on `localhost:3001` (Vite serves the client).
3. Smoke test the API:
   ```bash
   curl -s localhost:3001/api/pool/stats | head -c 400
   curl -s -X POST localhost:3001/api/feed/refresh
   curl -s "localhost:3001/api/feed?seenIds=" | node -e "
     let d=''; process.stdin.on('data',c=>d+=c).on('end',()=>{
       const f=JSON.parse(d).feed;
       console.log('cards:', f.length,
         'unique:', new Set(f.map(c=>c.id)).size,
         'with media:', f.filter(c=>c.mediaType).length,
         'tiers:', JSON.stringify(f.reduce((a,c)=>(a[c.mediaTier]++,a),{})));
     });"
   ```
   Expect: 25 cards, 25 unique, all with media (the core guarantee of `media.md` §1).
4. Client check in the browser: swipe through a feed; video tiers autoplay muted
   with no poster; images render; no broken YouTube iframes (W4).
5. Inspect `data/contentPool.json` for rotation/attribution changes as required by
   the item's acceptance list.

---

## Definition of done

- W1–W5 acceptance criteria all pass; W6 remains documented-as-deferred.
- `docs/media.md` updated: §6 entries 1, 2, 3, 4, 7, 8 retired (kept, struck, with
  "closed" notes); §1/§3/§4 rows consistent with the new code; §6.5 and §6.6 remain
  as documented deviations.
- `npm run lint` clean; no new dependencies; no changes to feed slotting, pacing,
  dedup, or ratio behavior (all by design, out of scope).
- The §1 core guarantees still hold: every card delivers a visual or video
  payload; direct files beat iframes; YouTube only with a key; 10s timeouts.
