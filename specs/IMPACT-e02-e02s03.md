# Impact — e02s03 (The footer promise matches the chapters that exist)

**Mode:** `assess-impact --lightweight` (build-epic step 2)
**Verdict:** risk score **3/10** → no `grill-me` gate. Two copy sites, one
expression, one document. No route, store, or schema touched.

## What changes

| File | Site | Change |
|---|---|---|
| `src/utils/chapterPromise.ts` | new | pure module holding the remaining-count arithmetic and the three end-of-deck strings, so the copy is assertable without a DOM harness |
| `src/App.tsx` | `:1018` | `chaptersRemaining: Math.max(1, (t.chaptersRemaining ?? fetched.length + 1) - fetched.length)` → server count minus consumed, clamped at 0 |
| `src/App.tsx` | `:985-994` | zero-chapter branch stops marking the deck as chapters-seen, and records that no further chapter was available |
| `src/components/FeedContainer.tsx` | `:852-872` | passes the new state to the row; `fullArticleCovered` stays derived from `chaptersSeenTopicIds` — which now means *consumed*, not *attempted* |
| `src/components/TopicRow.tsx` | `:64-107`, `:688-692` | one prop threaded through |
| `src/components/cards/SummaryCard.tsx` | `:138-142`, `:416-423` | promise and end-note become three-state |
| `specs/product/SCOPE_LATEST.yaml` | e02 outcome | records that source opens are tracked and never credited to DCR |

## Blast radius

**Readers of `topic.chaptersRemaining`** — exactly two: the dive-deeper gate
(`FeedContainer.tsx:855`, `(topic.chaptersRemaining ?? 0) > 0`) and the promise
line (`SummaryCard.tsx:138`). Lowering the number can only *hide* the CTA or make
the copy qualitative; it cannot invent a tap path. The gate is still open on the
common path because the server value (`server/servingIndex.ts:314`, `:330`) is
what remains minus consumed, never floored up.

**Readers of `chaptersSeenTopicIds`** — exactly one: `fullArticleCovered`
(`FeedContainer.tsx:870`). Removing the zero-chapter add therefore changes nothing
else in the app.

**Readers of `completedFactTopicIds`** — `App.tsx:348,412,601,1033` and
`FeedContainer` via `App.tsx:1351`; the legacy resurfacing reservation. Deliberately
**kept** on the zero-chapter path: there is nothing further to serve, so the deck
should still retire. Only the *claim about coverage* changes.

**Existing test coverage of the changed behaviour:** none on these identifiers.
`git grep -c "chaptersRemaining\|fullArticleCovered" 7e0823c -- tests/` returned
nothing, which is why the story's premise survived slicing. Chapter *supply* was
covered — pagination and `hasMore` in `tests/phase4.test.ts:150-161`, and the HTTP
chapters route in `tests/phase6.test.ts:160-175` — but nothing asserted what the
client is allowed to *say* about it. Task 2 adds `tests/endOfDeckHonesty.test.ts`,
which renders the real `SummaryCard` through `react-dom/server` (already a
dependency, no new harness, no jsdom) and asserts the strings.

## Stories and specs affected

- `SCOPE_LATEST.yaml` e02 outcome (task 3) — the only document that currently
  contradicts `server/telemetryQueue.ts:335-336`.
- `e02s01` / `e02s02` behaviour is untouched: `GO_DEEPER_OPEN` is still recorded
  after chapters land (`src/App.tsx:1046`), and the zero-chapter path still emits
  nothing. The honesty fix must not move that call.
- `scripts/dcr-inflation-measure.mjs` gates stay green; the zero-chapter path is
  not the harness's conversion case.

## Regression risks

1. **Apologising decks.** If earned completion loses its string, every finished
   deck starts reporting a supply problem. Covered by the *genuine completion*
   assertion in the new test.
2. **CTA disappears on the common path.** If the clamp floors too aggressively
   (e.g. subtracting a stale `chaptersRemaining`), the reader loses dive deeper
   while chapters exist. Covered by asserting the count is never *raised* and the
   qualitative form keeps the CTA.
3. **Silent copy drift.** With strings in a module, a future edit to
   `SummaryCard` could reintroduce a hardcoded claim. Covered by asserting the
   component renders through the module rather than literal coverage copy.
