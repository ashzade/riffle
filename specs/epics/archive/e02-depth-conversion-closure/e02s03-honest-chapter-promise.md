# Story e02.3 — The footer promise matches the chapters that exist

**type:** fix
**risk:** P2
**context:** domain
**bcps:** 1
**spec:** `e02s03-honest-chapter-promise.md`
**tasks:** `e02s03-tasks.yaml`

## 1. Business narrative

Scope requires end-of-deck messaging that is honest about remaining chapters
(`SCOPE_LATEST.yaml`, e02: *"end-of-deck messaging is honest about remaining
chapters"*). The deck can currently tell the reader two things that are not true,
and both are reachable.

**Premise correction.** Slice-tasks recorded the defect as *"when the server never
supplied chaptersRemaining the expression collapses to a constant 1"*. That branch
is **unreachable**, so the story as originally written described dead code:

- `src/services/feedService.ts:514` does read the server value
  (`card.metadata?.chaptersRemaining`), and `server/servingIndex.ts:314` and
  `:330` populate it from `store.getTopicChapterCount(card.id)`.
- The footer control is gated on that same number: `FeedContainer.tsx:855`
  requires `(topic.chaptersRemaining ?? 0) > 0`, and `SummaryCard.tsx:109`
  requires it to render **Dive deeper** at all.
- A tap is therefore impossible while `chaptersRemaining` is undefined, which is
  the only condition under which the `?? fetched.length + 1` fallback at
  `App.tsx:1018` would evaluate.

The defects that *are* reachable are stated below and are what this story fixes.

**Anchors in this file are pre-fix line numbers**, kept so the diagnosis can be
re-read against `7e0823c`. Two of them stopped being true when the fix landed:
the CTA gate is now `footer.hasMoreChapters` (from `chapterFooterState`), which
after the first dive follows `keepReading.hasMore` rather than
`topic.chaptersRemaining` — the safety property still holds, because
`remainingChaptersAfterBatch(undefined, …)` is 0 and the promise goes
qualitative — but the old premise no longer protects itself.

## 5. Solution and main flow

Two independent corrections, one of them to a document rather than the code.

**A. The silent zero-chapter path.** When the fetch returns no chapters
(`App.tsx:984-990`), the handler marks the topic seen and completed, `hasMore`
becomes false, and `FeedContainer.tsx:869-872` turns that into
`fullArticleCovered`. `SummaryCard.tsx:417-422` then renders:

> That's the full story — every chapter covered.

The reader was promised *N more chapters* a moment earlier, received none, and is
now told every chapter was covered. Nothing on that path distinguishes "the
supply ran out" from "the chapter never arrived". The server response carries only
`{ chapters, hasMore }` (`server.ts:1227`), so the client cannot tell the
difference either — it asserts coverage it did not verify.

Fix: the completion copy must be earned. Assert it only when the deck actually
consumed chapters; otherwise state that no further chapter was available.

**B. Source-open events (Decision 2B).** Scope line 33 says dive-deeper **and
source-open** events reach DCR. The server rejects that on purpose:
`server/telemetryQueue.ts:334-337` comments *"External source clicks are explicitly
EXCLUDED: they must never count toward DCR, engagement velocity, or quality"*, and
`recordCitationClick` has zero call sites. The scope document moves; the server
policy stays.

## 6. Constraints and alternative flows

- The numeric countdown at `App.tsx:1018` is the client's own arithmetic; the
  server sends no remaining count on this route, so the client must not invent one
  either. Removing the dead `?? fetched.length + 1` and the `Math.max(1, …)` floor
  leaves the count as server-supplied minus consumed, clamped at zero.
- `SummaryCard.tsx:138` already renders the numeric promise only when
  `chaptersRemaining` is truthy, so the qualitative form needs an explicit branch
  rather than a fallback-to-null.
- Deleting the fallback is a Boy Scout change inside the touched expression, not a
  drive-by rewrite.
- Alternative flow considered and rejected: adding `chaptersRemaining` to the
  chapters response. That widens an API contract for a copy fix.

## Requirements

#### MODIFIED: End-of-deck copy asserts only coverage the reader actually received
**Before:** A dive deeper fetch that returns zero chapters silently marks the deck
covered, and the summary card states "That's the full story — every chapter
covered." even though the promised chapter never arrived.
**After:** Full-coverage copy is shown only when chapters were actually appended.
A dive deeper that finds no further chapter says so plainly, and the reader is not
told the article was fully covered.

#### MODIFIED: The client stops synthesising a remaining-chapter count
**Before:** `App.tsx:1018` computes
`Math.max(1, (t.chaptersRemaining ?? fetched.length + 1) - fetched.length)`, so the
displayed number is floored to at least one and carries an unreachable fallback.
**After:** The number is the server-supplied count minus chapters consumed, floored
at zero. When it is zero and chapters may still exist, the copy is qualitative
("The story continues from the same source.") rather than a specific count.

#### MODIFIED: Source opens are tracked but never credited to DCR
**Before:** `SCOPE_LATEST.yaml` states that dive-deeper and source-open events
reach DCR telemetry, while the server deliberately excludes citation clicks and the
client never fires one.
**After:** `SCOPE_LATEST.yaml` states that source opens are tracked for engagement
and are never credited to DCR, matching the server policy. No client call site for
`recordCitationClick` is added.

## 17. Acceptance Criteria

```gherkin
Scenario: A promised chapter that does not arrive is reported honestly
  Given a topic whose footer promises more chapters
  When the reader taps Dive deeper
  And the fetch returns zero chapters
  Then the summary card does not claim every chapter was covered
  And the reader is told no further chapter is available

Scenario: Genuine completion still reads as completion
  Given a reader who consumed every remaining chapter through dive deeper
  When the final batch has no further chapters
  Then the card states the full story is covered

Scenario: No invented count
  Given the client recomputes chaptersRemaining after a batch
  Then the value is never raised above what the server reported minus what was consumed
  And the expression contains no synthesised fallback

Scenario: Scope and code agree on citation clicks
  Given a reader taps a citation
  Then no DCR conversion is credited for it
  And SCOPE_LATEST.yaml records that source opens are never credited to DCR
```

## Verification Script

1. Start the app and open a deck whose dive deeper is known to return nothing.
   The reliable way is a topic whose `topic_chapters` row is empty while the
   serving metadata still reports a count; clearing `chaptersByTopic` in a dev
   server reproduces it.
2. Tap **Dive deeper**.
3. Observation: the card says no further chapter is available; it does not say
   every chapter was covered.
4. Repeat on a topic with real chapters and read to the end.
5. Observation: only then does the full-coverage line appear.
6. `grep -n 'chaptersRemaining' src/App.tsx` — the surviving expression has no
   `fetched.length + 1` and no floor that can raise the count.
7. `grep -n 'never credited' specs/product/SCOPE_LATEST.yaml` — the scope now
   matches the server.
8. Automated gate: `npm test -- endOfDeckHonesty`

### Results (2026-02-24)

Steps 1-5 were run against the real app in headless Chromium, not by hand. A
throwaway harness (`/tmp/e02s03-browser.mjs`, not committed) started the dev
server over a copy of `data/`, then intercepted two responses with CDP `Fetch`:
`POST /api/feed` had `metadata.chaptersRemaining` rewritten to 2 so the CTA
gated on it, and `GET /api/topics/:id/chapters` was stubbed per scenario. No
application code was modified to produce these states.

| Scenario | Before the tap | After |
|---|---|---|
| supply empty on first dive | `The story continues — 2 more chapters from the same source.` + CTA | `No further chapter was available from this source.`; no covered line; CTA gone |
| chapters land, then supply runs dry | numeric promise + CTA | first tap appended chapters; second tap → `That's the full story — every chapter covered.` |

Steps 6-8: `npm test -- endOfDeckHonesty` 19/19; full suite 441 pass / 0 fail /
4 skip (baseline was 422); `npm run typecheck` clean; `npm run lint` 0 errors,
50 warnings (all pre-existing, none in the files this story touched); the epic
gate `npm run measure:dcr` still PASSes.

### Deviation from task 1, with evidence

Task 1 asked for the footer number to be `Math.min`-clamped against the
server-reported count. Implemented literally as `remaining - deckLength`, the
promise disappeared from every real deck: the browser run above showed a deck of
8 cards with 30 chapters left rendering no promise at all. The reason is that
`topic.chaptersRemaining` is already *chapters left after this deck*
(`getTopicChapterCount(topicId, afterIndex)`, server/servingIndex.ts:314), so
subtracting the deck length counts the same chapters twice. The clamp therefore
lives where chapters are consumed — `remainingChaptersAfterBatch` in
`handleKeepReading` — and the serve-time promise is the server's own number. The
anti-inflation property the task asked for still holds: no path can raise the
count above what the server reported, and `fetched.length + 1` is gone.

`endOfDeckCopy` also distinguishes two endings the task text merged. An empty
response *after* the reader consumed chapters is the supply running dry, so the
earned coverage line is correct there; an empty response that delivered nothing
never borrows it.

### Independent review (r4) — two further holes, both closed

The reviewer found that the invariant this story exists to protect still had a
hole, and I confirmed each claim in the code before changing anything.

- **HIGH-1 — coverage earned with no slide appended.** `setChaptersSeenTopics`
  fired whenever `fetched.length > 0`, but `chaptersToFeedCards` skips blank
  passages (`chapterCards.ts:32`) and the append path bails on `unique.length === 0`
  (`App.tsx`), so a batch of empty rows marked the deck consumed *and* emitted
  `GO_DEEPER_OPEN`. Fixed: a batch that produced no readable card returns before
  both, with the cursor still advanced so the next dive cannot refetch it forever.
  This also protected e02s01's boundary, not just this story's copy.
- **MEDIUM-3 — the source of truth was a session Set nothing cleared.**
  `chaptersSeenTopics` outlived a feed refresh, so a deck with no chapter slides
  could still claim full coverage. Fixed by deleting it: consumption is now read
  off the deck itself, `topic.cards.some(isChapterExtensionCard)`, which already
  existed (`topicDeck.ts:32`). The dead `chaptersSeenTopicsRef` went with it.
- **MEDIUM-4 — a closing sentence next to a live CTA.** `endNote` was gated on
  `!hasDiveDeeper`, but the empty-takeaways fallback branch rendered the same
  `endOfDeckCopy` result ungated, so a deck offering more chapters could print
  "That's the full story for this topic." directly above the button. Fixed in
  `SummaryCard.tsx`; tested in both directions.
- **LOW-6/7 — stale anchors and dead code** in the specs commit, corrected here:
  the CTA gate is now `footer.hasMoreChapters`, not `topic.chaptersRemaining > 0`
  (the safety property survives via `remainingChaptersAfterBatch`, but the old
  premise no longer protects itself), and the chapters route returns at
  `server.ts:1227`, not `:1225`.

Post-review gates: 22/22 in this story's file, 448 run / 444 pass / 0 fail /
4 skip overall, typecheck clean, lint 0 errors, `measure:dcr` PASS, and both
browser scenarios above re-run against the changed state model (`earned` still
ends on the coverage line, `empty-first` still ends on the exhausted one).

### Two claims the reviewer says are still too strong (open)

Not changed here, because both are copy decisions rather than arithmetic:

- **Coverage is supply-scoped, not article-scoped.** Chapter extraction is lossy
  by construction — `maxChapters: 40`, `minPassagesPerChapter: 2` with thin
  sections dropped, Lead skipped (`chapterExtraction.ts:38-42,111-113`) — so
  "every chapter covered" is true of the stored subset, never of the article.
  Candidate wording: *"That's every chapter this source gave us."*
- **The generic ending claims a full story for decks that never had supply.**
  `END_NOTE_GENERIC` is pre-existing copy, but it is now the module's official
  third ending, and it renders for every deck where extraction failed or the
  source is not Wikipedia. Candidate wording: *"You've reached the end of this
  deck."*

### Resolved on 2026-11-26 — the candidate wording shipped, both lines

Landed after this capsule was archived, as `fix(feed): the deck's last line claims
only what it covered`. `END_NOTE_COVERED` is now *"That's every chapter this source
gave us."* and `END_NOTE_GENERIC` is *"You've reached the end of this deck."*, so
neither ending claims coverage of an article the deck only ever sampled. Both were
verified in headless Chromium against the app's own stylesheet — the earned path
(`/tmp/e02s03-earned.png`) and a deck served with no chapter supply at all
(`/tmp/e02s03-generic.png`).

## Out of scope

- Adding a remaining-count field to the chapters API.
- Crediting citation clicks to DCR (explicitly declined by Decision 2B).
- Deck-completion telemetry beyond the copy on the summary card.

## Risks

- **Copy regressions on the common path:** the honest-completion scenario must stay
  green, or every finished deck starts apologising. Task 2 covers both directions.
- **Doc drift:** the scope amendment is invisible to CI; the verify greps the file
  so the disagreement cannot silently return.
- **A transient first-dive failure retires the deck for the session.** An empty
  chapter response is indistinguishable from "extraction found nothing" because
  the route sends no such signal (`server.ts:1227`); the wording is honest
  either way, but the reader gets no second attempt at that deck until refresh.
  Widening the API is explicitly out of scope.
- **Unreproducible browser evidence:** the CDP harness lived in `/tmp` and was
  not committed, so the two scenario tables above cannot be re-run from the repo
  alone. The render-level assertions in `tests/endOfDeckHonesty.test.ts` are the
  durable guard; committing the harness is a separate call.
