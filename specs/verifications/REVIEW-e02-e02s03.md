# Independent review — e02s03 honest chapter promise

Reviewer: `package:reviewer` (claude-haiku-4-5) via `agent_team` run `r4`, clean
context, read-only authority over the branch diff between `main`...`HEAD` at the
time it started. Persisted from the run's retained artifact so the verdict
outlives the temp directory.

**Note on its citations:** the severity claims (HIGH-1, MEDIUM-3, MEDIUM-4,
LOW-6, LOW-7) were each re-verified against the source before being acted on,
and all five held. Its line-number citations for `CONVENTIONS.md` (§9/§11/§14)
did **not** — that file is 76 lines and has no numbered sections. Everything
below is the reviewer's raw report, kept as written; do not trust its citations,
only the code.

---

# agent_team step final

runId: r4
objective: Independent review of the uncommitted e02s03 change (honest end-of-deck chapter promise) in the Riffle repo before it is committed.
stepId: review
status: succeeded
stopReason: succeeded
agentRef: package:reviewer
agentSource: package
model: ollama/Qwen3.8-Flash-Next-Sushi-STQ-2.75bpw
thinking: high
effectiveTools: read, grep, find, ls
extensionTools: none

cwd: /Users/ashzade/Projects/smartscroll
needs: none
after: none
startedAt: 2026-11-26T02:20:03.820Z
endedAt: 2026-11-26T03:28:40.595Z

## Child session
sessionId: 01a215a7-2084-748d-977a-114bbff14549
sessionName: agent_team r4/review package:reviewer
sessionFile: /Users/ashzade/.pi/agent/sessions/--Users-ashzade-Projects-smartscroll--/2026-11-26T02-20-04-101Z_01a215a7-2084-748d-977a-114bbff14549.jsonl
sessionDir: /Users/ashzade/.pi/agent/sessions/--Users-ashzade-Projects-smartscroll--
launchSessionDir: default
source: rpc_get_state

## Retry history
none

## Upstream artifacts
none

## Task

Review the UNCOMMITTED working-tree changes on branch fix/dcr-depth-conversion-closure in the current repo (/Users/ashzade/Projects/smartscroll). Start with `git diff` plus the two new files src/utils/chapterPromise.ts and tests/endOfDeckHonesty.test.ts, and read the story specs/epics/e02-depth-conversion-closure/e02s03-honest-chapter-promise.md (its 'Deviation from task 1' section matters).

The change's purpose: the summary card must never claim a chapter count it does not have, and must never claim 'every chapter covered' when a dive deeper returned zero chapters.

Judge specifically:
1. Can any reachable code path still render 'That\'s the full story — every chapter covered.' when the client did not observe chapters being appended? Trace src/App.tsx handleKeepReading, src/components/FeedContainer.tsx (chapterFooterState call), src/components/cards/SummaryCard.tsx.
2. Is the documented deviation from the story's literal 'Math.min clamp' instruction correct, or does the serve-time promise now over-report supply in any case (feedService.ts:514, server/servingIndex.ts:314, server.ts chapters route)?
3. Does the new 'chaptersUnavailable' precedence (consumption outranks an empty dive) mislabel any state, including the error/retry path?
4. Test quality: do tests/endOfDeckHonesty.test.ts assertions verify behaviour through public interfaces, and are the source-text 'tripwire' tests worth keeping?
5. Anything that can regress silently: React memo/useCallback dependency arrays on the new props.

Report findings ordered by severity with file:line evidence and a concrete fix for each. Do not edit files. Do not run npm test (the parent already did: 441 pass, 0 fail, typecheck clean, lint 0 errors).

## Review: e02s03 — honest end-of-deck chapter promise

**Artifacts:** `0cbe680` `fix(feed): end a deck only with the chapters the reader actually saw` (source) and `2171f11` `chore(specs): record e02s03 evidence…` (specs). HEAD = `2171f11` (verified in `.git/refs/heads/fix/dcr-depth-conversion-closure` and `.git/logs/HEAD`).

**Evidence provenance:** this step grants no shell, so I could not run `git show`. I reviewed the identical content as the uncommitted working tree before the commit, and every line citation below was re-verified against the files on disk at HEAD. Validation numbers (441 pass / typecheck / lint) are **claimed by the parent and the story doc, not observed by me**.

**Verdict: NOT READY as a "honesty" fix — the claim can still be earned without any chapter reaching the deck.** The arithmetic deviation is correct and well-evidenced; the honesty invariant has a hole in the append path.

---

### HIGH-1 — `chaptersSeenTopics` is marked even when zero cards land, re-earning the coverage claim

**Path:** `src/App.tsx:1000`→`:1014`→`:1032`→`:1050`; `src/utils/chapterCards.ts:29-31`; `src/components/FeedContainer.tsx:821`; `src/utils/chapterPromise.ts:137`; `src/components/cards/SummaryCard.tsx:432`.

`setChaptersSeenTopics` (App.tsx:1032) runs whenever `fetched.length > 0` — **not** whenever cards were actually appended. Two reachable ways to append nothing:

1. `chaptersToFeedCards` skips blank passages (`if (!passage) continue;` at chapterCards.ts:29-31), and `ch.passages` is passed through from stored rows unfiltered (server.ts:1150-1157). A response of `{ chapters: [{ chapterIndex: 0, passages: [] }], hasMore: false }` yields `newCards.length === 0`; `hasMore` is false because `getTopicChapterCount(topicId, 0) === 0` (server.ts:1159, archiveStore.ts:849-854).
2. `if (unique.length === 0) return t;` (App.tsx:1014) — all ids already in the deck. Reachable on a double tap: the guard at App.tsx:958 reads `keepReadingRef.current`, which is only refreshed in a `useEffect` (App.tsx:328-330), so two taps can both fetch the same window; the second dedupes to zero.

In both cases `chaptersConsumed` becomes true, so `chapterFooterState` returns `fullArticleCovered: true` (chapterPromise.ts:137) and the card renders `"That's the full story — every chapter covered."` (chapterPromise.ts:41 → SummaryCard.tsx:432) with **no chapter slide appended**. The same path also fires `recordGoDeeperOpen` (App.tsx:1050), crediting DCR for a dive that delivered nothing — which contradicts e02s01's boundary this story was told to preserve.

**Impact:** directly fails the story requirement *"Full-coverage copy is shown only when chapters were actually appended"* (spec §Requirements, MODIFIED #1) and the acceptance scenario "A promised chapter that does not arrive is reported honestly".

**Fix:** dedupe before the state update, and treat "nothing landed" as the empty path:

```ts
// App.tsx ~1000-1014
const existingIds = new Set(targetTopic.cards.map((c) => c.id));
const unique = newCards.filter((c) => !existingIds.has(c.id));
if (unique.length === 0) {
  setKeepReading((prev) => ({ ...prev, [topicId]:
    { lastIndex, hasMore: false, loading: false, error: undefined, unavailable: true } }));
  setCompletedFactTopicIds((prev) => new Set(prev).add(topicId));
  return;                       // no seen-marking, no GO_DEEPER_OPEN
}
// then append `unique` in setTopics, and keep setChaptersSeenTopics after it
```

Better, and it also closes MEDIUM-3: derive consumption from the deck instead of a session set (see below).

**Test gap that let this through:** the tripwire only slices the `if (fetched.length === 0)` branch (tests/endOfDeckHonesty.test.ts:298-309) — the `unique.length === 0` branch is unguarded and untested.

---

### HIGH-2 — `END_NOTE_COVERED` still over-claims the article, not just the supply

**Path:** `src/utils/chapterPromise.ts:41` + `:137`; `server/chapterExtraction.ts:38-42`, `:111-113`, `:166-167`; `server.ts:1227`.

The chapter supply is lossy by construction: `maxChapters: 40`, `minPassagesPerChapter: 2` with thin sections dropped (`if (passages.length < minPassages) continue;`), and the Lead section skipped. The route returns only `{ chapters, hasMore }` — there is no total-sections signal. So `chaptersConsumed && !hasMore` means "the stored subset ran dry", never "every chapter of the article was covered", yet the copy asserts exactly that.

**Impact:** same class of unverified claim the story exists to remove, just on the earned path. The spec accepts this trade-off ("Genuine completion still reads as completion", §17) but does not state that completion is supply-scoped.

**Fix (cheap, no API change):** re-scope the string — `export const END_NOTE_COVERED = "That's every chapter this source gave us.";` — or, if the literal wording must stay, gate it on `fetched`-vs-`chaptersRemaining` exhaustion (count fully consumed) rather than on the boolean pair. Either way, record the choice in the story's Risks section, which currently only worries about the *opposite* failure ("Apologising decks").

---

### MEDIUM-3 — stale seen/completed state survives a deck rebuild → coverage claim about slides no longer present

**Path:** `src/App.tsx:326`, `:333` (never reset — no `setChaptersSeenTopics(new Set())` or `setKeepReading({})` anywhere), read at `src/components/FeedContainer.tsx:819-821`.

Dive topic X to exhaustion, then let the feed replace `topics` (refresh/resurface). The fresh deck carries no chapter slides, but `chaptersSeenTopics` still contains `X` and `keepReading[X].hasMore === false`, so `fullArticleCovered` is true and the card claims full coverage of chapters the reader is not shown.

**Fix:** drop the session set as the source of truth and derive from the deck — `isChapterExtensionCard` is already exported (`src/utils/topicDeck.ts:32-34`, ids shaped by `chapterCardId`, `src/utils/chapterCards.ts:12-14`):

```tsx
// FeedContainer.tsx:821
chaptersConsumed: topic.cards?.some(isChapterExtensionCard) ?? false,
```

This removes HIGH-1's marking bug, this staleness bug, and the dead `chaptersSeenTopicsRef` (App.tsx:334-337) in one move.

---

### MEDIUM-4 — empty-takeaways branch renders the end note without the CTA guard

**Path:** `src/components/cards/SummaryCard.tsx:456-459` vs `:429-430`.

`endNote` is gated `!hasDiveDeeper && takeaways.length > 0`; the `takeaways.length === 0` fallback in `takeawaysList` calls `endOfDeckCopy(...)` with **no** `hasDiveDeeper` guard. With empty takeaways (`getDeckTakeaways` returns `[]` when there is no usable content card — topicDeck.ts:180-184) and a live "Dive deeper" CTA, the card shows *"That's the full story for this topic."* directly under a button offering more chapters.

**Fix:** `takeaways.length > 0 ? <ul…> : hasDiveDeeper ? null : <p…>{endOfDeckCopy(...)}</p>`, and extend the existing empty-takeaways test (tests/endOfDeckHonesty.test.ts:260-275) with the `hasMoreChapters: true` case it does not cover.

---

### MEDIUM-5 — `END_NOTE_GENERIC` claims "the full story" for decks that never had supply

**Path:** `src/utils/chapterPromise.ts:47`, `:99`; `server.ts:159-161` (stamps `chaptersRemaining` only when `> 0`); `server/contentPool.ts:3199-3200` (`attemptedChapterHydrationIds` makes an extraction failure sticky for the process, `ensureChaptersForTopic` returns 0 forever after).

`endOfDeckCopy({})` returns "That's the full story **for this topic**." for every deck where extraction failed or the source is not Wikipedia. Q1's letter is satisfied — the *chapter* claim is gone — but the completeness claim is still unearned on the largest population of decks, and this change is what made that string the module's official third ending.

**Fix:** neutral copy, e.g. `export const END_NOTE_GENERIC = "You've reached the end of this deck.";`, with the covered/unavailable strings reserved for observed states. Update tests/endOfDeckHonesty.test.ts:256-257 accordingly.

---

### LOW-6 — documented invariant and file:line anchors in the specs commit are now false (Q2's evidence base)

- `specs/epics/e02-depth-conversion-closure/e02s03-honest-chapter-promise.md:24-28` and `e02s03-tasks.yaml:10-14` assert the CTA gate is `FeedContainer.tsx:855` requiring `(topic.chaptersRemaining ?? 0) > 0`, and conclude "a tap is therefore impossible while `chaptersRemaining` is undefined". After this change the gate is `footer.hasMoreChapters` (FeedContainer.tsx:861 → chapterPromise.ts:130), which **after the first dive follows `keepReading.hasMore` regardless of `topic.chaptersRemaining`**. The safety property still holds (App.tsx:1022 → `remainingChaptersAfterBatch(undefined, …) === 0` → qualitative line at SummaryCard.tsx:150), but the stated invariant is wrong and the premise no longer protects itself.
- Moved anchors: App.tsx `:984-990`→`:986-998`, `:1018`→`:1022`; SummaryCard `:109`→`:116`, `:138`→`:150`, `:417-422`→`:430-434`; FeedContainer `:852-872`→`:816-822`, `:874-875`.
- `server.ts:1225` (cited in the spec §5A, `e02s03-tasks.yaml:20`, tests/endOfDeckHonesty.test.ts:29, `specs/security/epics/e02/THREAT_MODEL.md:101`) is a blank line; the response is `server.ts:1226-1227`, route opens at `:1131`. Off by two even pre-change.
- `specs/IMPACT-e02-e02s03.md:39` claims no test touched `chaptersRemaining`/`fullArticleCovered` — `tests/phase4.test.ts:152-160` and `tests/phase6.test.ts:161-173` already exercise chapter pagination and `hasMore`.

**Fix:** in a specs-only follow-up, mark those as "(pre-fix anchor)", restate the gate as `hasMoreChapters`/`chapterFooterState`, and correct `server.ts:1225` → `:1227`.

---

### LOW-7 — dead code introduced alongside the fix

`src/App.tsx:334-337`: `chaptersSeenTopicsRef` is written by an effect and read nowhere (`chaptersSeenTopicsRef` appears only at 334 and 336). The audit claims "no dead exports"; this is a dead ref. Fix: delete it, or delete it as part of MEDIUM-3's derivation change.

---

## Answers to the five questions

**1. Can "every chapter covered" render without observed appends?** **Yes** — HIGH-1 (`fetched.length > 0` with `unique.length === 0` or zero generated cards). Not via the `fetched.length === 0` branch, which is correctly fixed (App.tsx:986-998 + tripwire at tests:301-305), and not via the serve-time path (`chaptersConsumed` requires a dive).

**2. Is the deviation from the literal `Math.min` clamp correct? Does the serve-time promise over-report supply?** **The deviation is correct and the proof holds.** `getTopicChapterCount(topicId)` uses `afterIndex = -1` (archiveStore.ts:849-854) over rows built by `buildArticleChapters(htmlCandidates, deckTextsFromFacts(card.facts), …)` (contentPool.ts:3208-3210), which *excludes every candidate already used in the deck* and skips the Lead (chapterExtraction.ts:111-113) — so the count is already "left after this deck", and subtracting deck length double-counts exactly as the headless run showed. No path can raise it: the only client writer is App.tsx:1022 and `remainingChaptersAfterBatch` (chapterPromise.ts:57-65) only decreases; server writers (server.ts:159-161, servingIndex.ts:314/:330, archiveStore.ts:1310) pass the store value through. Residual over-report is staleness (count stamped at serve time, supply can change before the tap) — that lands on the honest `chaptersUnavailable` copy, so it is acceptable.

**3. Does `chaptersUnavailable` precedence mislabel any state, including error/retry?** **The precedence itself is sound.** Retry path: App.tsx:974-983 sets `hasMore: true` and omits `unavailable` (whole-object replacement ⇒ `undefined`), so the failed dive yields `hasMoreChapters: true`, no coverage claim, qualitative-or-numeric promise, and the error line (SummaryCard.tsx:157-163) — correct, and tested at tests:196-203. Exhausted state is terminal (`if (st?.loading || (st && !st.hasMore)) return;`, App.tsx:958), so `unavailable` can never be shown next to a live CTA. The two things that *are* mislabeled are upstream of the precedence: HIGH-1 (`chaptersConsumed` lies) and MEDIUM-5 (an unknown supply reads as "full story"). One accepted caveat: a transient first-dive empty response permanently retires the deck for the session (App.tsx:996) with "no further chapter was available" — honest wording, but the client cannot distinguish "none" from "we failed to extract any" because the route sends no such signal (server.ts:1227); the story explicitly declined widening that API, so log it as residual risk.

**4. Test quality.** Good: `render()` drives the real `SummaryCard` through `renderToStaticMarkup` with public props and asserts the **reader-visible string** (tests:92-107, 213-258) — that is the right call in a repo with no DOM harness, and `chapterFooterState` tests (tests:164-211) cover each ending including the retry one. Weaknesses: (a) nothing tests the App→FeedContainer composition, which is where HIGH-1 lives — `chaptersConsumed: Boolean(chaptersSeenTopicIds?.has(topic.id))` (FeedContainer.tsx:821) is guarded only by `/if \(st\) return st\.hasMore;/` (tests:329-332), a whitespace-sensitive regex; (b) `emptyBranch.length > 0` (tests:302) is a tautology when the anchor is found and only accidentally fails when it is not (`indexOf` → −1 makes `slice(-1, 899)` a 1-char string — the *next* assertion is the real guard); (c) the ordering assertion at tests:311-316 duplicates `tests/diveDeeperDcr.test.ts:117-131` with **weaker anchoring** — bare `APP_SRC.indexOf('recordGoDeeperOpen')` (first match anywhere in the file) instead of `indexOf('recordGoDeeperOpen(', handler)`; it passes today only because App.tsx has exactly one occurrence (App.tsx:1050). **Keep** the two greps that mirror the story's own `verify:` commands (tests:295-296, 301-305); **replace** (b)/(c) with a behavioural test on the derived `chaptersConsumed`, and leave the DCR ordering to diveDeeperDcr.test.ts.

**5. Silent-regression risk in memo/callback deps.** No `React.memo` anywhere in `src/components`, and `footer` is computed inline in the row render (FeedContainer.tsx:816-822), so the new props cannot go stale through a memo comparator. `handleKeepReading` keeps `[]` deps and reads only refs (App.tsx:957, 959) — correct, but it is precisely why HIGH-1's marking is invisible to React's dependency checking. Real risks are HIGH-1's ref-timing double tap, and MEDIUM-3's never-cleared sets.

---

### Validation: observed / claimed / missing

- **Observed by me:** all cited source, spec and test content at HEAD; HEAD ↔ SHA mapping via `.git/refs` and `.git/logs/HEAD`; every render path for `endOfDeckCopy` and `chapterPromiseCopy`; absence of `React.memo`; `fetched.length + 1` and `Math.max(1, …)` really gone from App.tsx.
- **Claimed, not observed:** 441 pass / 0 fail / 4 skip, `npm run typecheck` clean, lint 0 errors + 50 warnings, `npm run measure:dcr` PASS, the headless Chromium scenario table in the story's Results, the throwaway `/tmp/e02s03-browser.mjs` harness (not committed, so the browser evidence is unreproducible from the repo).
- **Missing entirely:** any automated guard on the append path (HIGH-1), any test of the `unique.length === 0` branch, any test of `hasMoreChapters` + empty takeaways (MEDIUM-4), and a committed harness for the two browser scenarios the story relies on.

### Do not re-commit as-is. Minimum to ship
1. HIGH-1 fix (mark seen / credit DCR only when cards actually land) + a test for the `unique.length === 0` branch.
2. MEDIUM-3's stateless derivation (`topic.cards.some(isChapterExtensionCard)`), which subsumes 1's marking bug and deletes App.tsx:334-337.
3. MEDIUM-4 guard at SummaryCard.tsx:456-459.
4. Decide H2/H5 copy explicitly and record it in the story; fix the stale anchors in `2171f11`.