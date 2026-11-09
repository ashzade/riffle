# SmartScroll v2 — Implementation Plan

**Status: ✅ Implemented & verified** — `tsc --noEmit` clean, production build passes, fresh
harvest shows `arcStage` (background→event→outcome), `takeaways[]`, `estimatedReadSeconds`,
keyword-bound media; client smoke tests confirm 160–220 bounds, category gradients, and
progress persistence. (Note: the persisted `data/contentPool.json` pool predates this change;
new fields populate as cards are re-harvested or the pool refreshes.)

Implements `docs/smartscroll-v2.md` (4 tasks). Each work item lists the gap found in
the current code, the concrete change, target files, and acceptance criteria.

**Hard constraint (from `docs/prd.md` §1.2):** No LLM/`@google/genai` text generation.
All "extraction" and "summarization" below is deterministic (regex / heuristics /
sentence selection). Never call a model to produce card text.

---

## Current-state audit (what already exists)

| v2 requirement | Existing | Gap |
| :--- | :--- | :--- |
| 1.1 Temporal extraction | None | Full build |
| 1.1 Arc ordering (Background → Event → Outcome) | Loose: `contentPool.ts` Stage 1 (summary) → Stage 2 (section) → Stage 3 (summary backfill) | No temporal classification/sort |
| 1.1 Char guardrails | `sentenceChunk.ts` `modularizeTopicCards`: 120–180 target, 200 hard cap, sentence-boundary splits, font brackets | Bounds are 120–180/200, spec says 160–220 |
| 2.1 Summary card (N+1) | None | Full build (backend + frontend) |
| 2.2 Share engine | None (no `html2canvas`/QR deps) | Full build |
| 3.1 Keyword→media mapping | `assignFactMedia(facts, gallery)` pairs facts to article gallery | Not keyword-mapped (positional) |
| 3.1 800×600 quality filter | `iiurlwidth=960` request only; no dimension validation | Add `size` to `imageinfo` + reject |
| 3.2 Abstract gradient fallback | Dark mesh gradient in `SmartScrollMediaViewer.tsx` (~L386) | Must be light, category-tied |
| 4.1 Persistent top header | Footer dock only (`TopicCardFooter.tsx`) | Full build |
| 4.2 Progress persistence | `savedCards` only (localStorage + `/api/bookmarks`) | No `last_index`/`completed` resume |
| 4.2 Up-next teaser | Terminal loading slide exists | No next-topic teaser card |

---

## Phase 1 — Task 1: Chronology & Logic Engine (backend, no UI deps)

### W1.1 — Temporal entity extraction (`server/chronology.ts` — new)
- `extractTemporalMarkers(sentence: string): { years: number[]; relative: 'before'|'after'|'during'|'subsequently'|'later'|'finally'|... }`
  - Regex: 4-digit years, "in 1901", ordinal/century words; relative-keyword list.
- `classifyArcStage(sentence: string): 'background' | 'event' | 'outcome'`
  - Heuristics: genesis/background keywords (built, founded, discovered in, origin,
    early, first) → `background`; action/peak keywords (announced, launched,
    subsequently, then, in 19xx + verb, broke, won) → `event`; impact keywords
    (led to, resulted, enabled, today, legacy, remains, influenced) → `outcome`.
  - Default: `background` if index < 40% of facts, `event` if < 75%, else `outcome`
    (positional prior when heuristics are inconclusive — Wikipedia prose is
    already roughly chronological, so this is a *re-rank*, not a scramble).

### W1.2 — Sequential ordering integration (`server/contentPool.ts`)
- After Stage 1/2/3 fact collection (currently ~L615–650), run
  `orderFactsChronologically(facts)`: stable sort by (arcStage rank, first year
  ascending, original index). Facts with no temporal signal keep original order
  (stable sort guarantees determinism).
- Tag each `SmartScrollFact` with `arcStage` (new optional field in `server/types.ts`
  and `src/types/index.ts` `FeedCard`) so the UI can render a subtle stage label
  (e.g., `ORIGIN` / `TURNING POINT` / `LEGACY`) on the statement card — optional,
  keep the light editorial look.

### W1.3 — Card char guardrails (`src/utils/sentenceChunk.ts`)
- Change target bounds from 120–180 to **160–220** per v2 §1.1; hard cap 220.
- Keep existing rules: split only on terminal punctuation, never mid-clause,
  never append ellipses. Update the font-size brackets to match:
  short <120 → 1.5rem, 120–200 → 1.25rem, >200 → 1.0rem.
- Add a unit-testable guard: `assertCardBounds(text)` used in `modularizeTopicCards`
  (throws/warns in dev if a card exceeds 220).

**Acceptance:** `curl /api/feed` facts come back in Background→Event→Outcome order
for a known topic (e.g., Antikythera mechanism); no card >220 chars; deterministic
across two refreshes of the same pool.

---

## Phase 2 — Task 2: Engagement & Retention Loops

### W2.1 — Key Takeaway / Summary Card (card N+1)
**Backend (`server/types.ts`, `server/contentPool.ts`):**
- Add to `SmartScrollCard`:
  ```ts
  takeaways?: string[];        // exactly 3, each ≤ 160 chars, full sentences
  estimatedReadSeconds?: number;
  ```
- `buildTakeaways(card)`: pick 3 sentences — (a) the hook sentence, (b) the
  highest keyword-density fact sentence (count of proper nouns + years + numbers),
  (c) the final section sentence (outcome). Dedupe, clamp to 160 chars at
  sentence boundary, guarantee terminal punctuation.
- `estimatedReadSeconds = ceil(totalDeckChars / 220cps)` (≈200 wpm) over all facts + hook.

**Frontend:**
- New `src/components/cards/SummaryCard.tsx`: 3 bulleted takeaways, `⏱ {n} sec read`
  chip, `Next Topic →` capsule button wired to `onScrollNextTopic` (same pattern as
  `TopicCardFooter`). Light editorial styling (`#FAFAF9`, hairline borders).
- `TopicRow.tsx`: append the summary card as the final card of the deck (after the
  last fact card); include it in `totalCards` for dot progress; record dwell/impression
  telemetry like other cards (card id = `${topicId}::summary`).

### W2.2 — Shareable Story Card Engine
**Deps:** `bun add html2canvas qrcode` (or npm equivalent).
- New `src/utils/storyCardRenderer.ts`:
  - `generateStoryCardImage(card, topic, mediaUrl?): Promise<Blob>` — offscreen
    1080×1920 (9:16) canvas: card text block, background = card media (drawn with
    `html2canvas` on a hidden 9:16 DOM node, or `Image` + cover-crop for direct
    URLs) else the category gradient (W3.2), SmartScroll wordmark bottom-left,
    QR code (via `qrcode` → dataURL) bottom-right encoding `topic.sourceUrl`.
  - Cross-origin note: media URLs are proxied through `src/utils/imageProxy.ts` —
    draw via the proxy to avoid canvas tainting; if taint still occurs, fall back
    to the gradient background (never fail the share).
- New `shareStoryCard()` in `src/utils/share.ts` — the v2 snippet:
  `navigator.canShare({files})` check → `navigator.share`; fallback: trigger
  `<a download>` of the PNG.
- UI: `↗ Share` button in `TopicCardFooter.tsx` (right slot, next to save) and on
  the SummaryCard; renders a brief "Preparing…" state while the canvas bakes.

**Acceptance:** on desktop Chrome + mobile Safari, Share produces a 1080×1920 PNG
with legible text, watermark, and a scannable QR; no unhandled rejection when
media is a text-dominant pacing card.

---

## Phase 3 — Task 3: Media Relevance Binding & Quality Filtering

### W3.1 — Resolution & quality threshold (`server/mediaResolver.ts`)
- Add `size` to every `imageinfo` `iiprop` request (L250, L317, L333, and the
  gallery fetch in `wikipediaService.ts`): `iiprop=url|mime|extmetadata|size`.
- `meetsQualityThreshold(info)`: reject if `width < 800 || height < 600` (use
  original `size` dims, not the 960px thumb). On reject, advance to the next
  candidate in the tier before falling to the next tier.
- Contrast/legibility: skip pixel analysis server-side (cost). Instead: reject
  Commons files whose `extmetadata` flags indicate a placeholder/icon
  (`File:QuestionMark…`, `NoImage`), and on the client, `SmartScrollMediaViewer`
  already swaps to the fallback on `onError` — that is the legibility shield.
  Log rejections to the existing `mediaFailureLog.ts` with reason `low_resolution`.

### W3.2 — Sentence-level keyword binding (`server/contentPool.ts` `assignFactMedia`)
- Replace positional gallery pairing: extract visual keywords from each fact
  sentence (proper nouns, years, material/technology nouns; reuse the NASA
  stopword list as a reject set), score each gallery file by keyword overlap
  with its `File:` title + `extmetadata` description/keywords, and assign
  argmax (ties → original order). Facts with zero overlap keep positional
  assignment (current behavior) so nothing regresses.

### W3.3 — Light, category-tied abstract fallback
- New `src/utils/categoryGradients.ts`: map `parentCategory`/`narrativeGroup`
  → light mesh-gradient palettes (e.g., History → warm alabaster/bronze,
  Science → cool slate/ice, Pop Culture → soft rose/cream). All light-mode,
  matching the `#FBFBFB`/`#FAFAF9` posture.
- `SmartScrollMediaViewer.tsx` (~L386): replace the dark
  `from-neutral-900 via-stone-900` gradient with `categoryGradients[category]`
  (neutral light palette as default).

**Acceptance:** a topic whose gallery is all icons/placeholders serves the light
category gradient, not a broken image or dark block; a fact mentioning a specific
year/entity gets the matching gallery image when one exists.

---

## Phase 4 — Task 4: Topic Discovery & Navigation State

### W4.1 — Persistent top header (`src/components/TopicHeader.tsx` — new)
- Docked to the top of the feed column in `FeedContainer.tsx` (above the snap
  container, `z-40`, `bg-white/95 backdrop-blur`, hairline bottom border):
  - Category pill from `topic.category` (e.g., `[ History ]`) — capsule,
    `border border-neutral-300 uppercase tracking-widest text-xs`.
  - Topic title (single line, ellipsized).
  - Bookmark toggle (★/☆) reusing `App.handleSaveToggle` — pass through
    `FeedContainer` props; instant visual confirmation.
  - Thin progress bar: `(activeFactIndex + 1) / totalCards` for the active topic.
- Header content cross-fades on topic change (motion, 150ms) — no layout shift.

### W4.2 — Progress state manager + resume (`src/services/topicProgress.ts` — new)
- Shape (per v2 §4.2):
  ```ts
  interface TopicProgress { lastIndex: number; completed: boolean; updatedAt: string; }
  type ProgressMap = Record<string, TopicProgress>; // key = topic id
  ```
  Persisted to `localStorage['smartscroll:topic_history']` (cap at 100 entries,
  evict oldest `updatedAt`).
- `TopicRow` reports `activeFactIndex` changes (debounced 500ms) and
  `completed = true` when the SummaryCard is reached; `FeedContainer` reports
  `activeTopicIndex`.
- On load (`App.tsx`): if the first feed topic has saved progress,
  `scrollToTopic(savedTopicIndex)` then `scrollToCard(lastIndex)` in `TopicRow`
  (both already exist as callbacks — expose `initialFactIndex` prop on
  `TopicRow` instead of a second scroll to avoid a visible jump).
- Optional (Phase 4 stretch): mirror to server via a `/api/progress` endpoint
  next to `/api/bookmarks` for cross-device resume.

### W4.3 — Up-next teaser at end of deck
- On the SummaryCard (W2.1), when the next topic is already in the `topics`
  array, render a teaser strip: next topic's title + category pill + preview
  thumbnail; swipe up / `Next Topic →` advances (existing `scrollToTopic`).
  If the next topic isn't prefetched, keep the current terminal loading slide.

**Acceptance:** refresh the app mid-deck → lands on the same topic at the same
fact index; header pill/title/bookmark always reflect the active topic; completing
a deck and returning later shows the topic as completed (skip or resume-from-top).

---

## Sequencing & verification

| Phase | Deps | Est. touch surface |
| :--- | :--- | :--- |
| 1 — Chronology | none | `server/chronology.ts` (new), `server/contentPool.ts`, `server/types.ts`, `src/utils/sentenceChunk.ts` |
| 2 — Retention loops | Phase 1 (takeaways need ordered facts) | `server/contentPool.ts`, `server/types.ts`, `SummaryCard.tsx` (new), `TopicRow.tsx`, `TopicCardFooter.tsx`, `storyCardRenderer.ts` + `share.ts` (new), 2 new deps |
| 3 — Media quality | none (independent) | `server/mediaResolver.ts`, `server/contentPool.ts`, `wikipediaService.ts` (gallery), `SmartScrollMediaViewer.tsx`, `categoryGradients.ts` (new) |
| 4 — Header + state | Phase 2 (summary card hosts the teaser) | `TopicHeader.tsx` (new), `topicProgress.ts` (new), `FeedContainer.tsx`, `TopicRow.tsx`, `App.tsx` |

Run phases 1+3 in parallel (disjoint files except `contentPool.ts` — do 3.2's
keyword binding in the same PR as 1.2 to avoid merge conflicts), then 2, then 4.

**Verification protocol per phase:** `npm run lint` (tsc) → `npm run dev`
(Vite 5173 + Express 3000) → `curl http://localhost:3000/api/feed?limit=5` and
inspect new fields (`arcStage`, `takeaways`, `estimatedReadSeconds`, media dims)
→ manual pass in browser: share on desktop + mobile, refresh-resume, gradient
fallback on a media-broken topic.

**Non-goals (unchanged from prior plans):** feed engine slotting, card visual
design language, audio tier, LLM usage of any kind.
