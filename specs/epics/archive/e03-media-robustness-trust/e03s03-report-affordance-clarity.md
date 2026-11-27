# Story e03.3 — The report affordance says what a tap actually does

**type:** fix
**risk:** P2
**context:** trust
**bcps:** 2
**spec:** `e03s03-report-affordance-clarity.md`
**tasks:** `e03s03-tasks.yaml`
**epic:** e03 · **delta:** MODIFIED · **depends_on:** e03s02

## 1. Business narrative

PRODUCT.md §Positioning names the trust guarantee outright — *"license-verified
public-domain/CC media only, license badge + visible attribution sheet per asset"* — and
§Product Principles makes it principle 3: *"Authenticity is the product. Sourcing, attribution,
and license visibility are trust surfaces to design, not fine print to hide."* A trust
surface that misstates what it does is the defect class this epic exists to close. e03s01
proved the plate paints; e03s02 made the licence claim follow the asset on screen. This
story makes the third trust affordance — **Report** — say what it costs.

Reporting is fully built, so the epic's remaining scope bullet, *"report/irrelevant
affordance clarity"* (`specs/product/SCOPE_LATEST.yaml`, e03 `about`), is not a missing
feature. It is the words on the control. Measured on main at `3fa5e6b`, there are two
affordances and three inaccuracies.

**One tap, global and permanent effect; the copy says "your feed".** `POST /api/report`
(`server.ts:832`) writes every canonical key to the permanent reported-media store
(`server/reportedMediaStore.ts`, disk + Firestore), then calls `stripReportedMediaFromPool()`
which rewrites the live pool so the asset is gone for everyone, and the resolver refuses to
re-issue reported assets (`isMediaDeadOrReported`, `server/mediaResolver.ts:118-127`). Every
client hydrates the same global list at boot and keeps it live through a Firestore listener
(`src/App.tsx:186` → `initGlobalMediaSuppression` → `mergeGlobalSuppressedMedia`). The suite
already asserts that reach: `tests/mediaReporting.test.ts:146`, *"stripReportedMediaFromPool
and generateFeed never serve reported media to any user"*. The sheet's control nonetheless
reads:

```
RiffleMediaViewer.tsx:947
title={mediaReported ? 'Reported — hidden from your feed' : 'Report this media — it will be hidden from your feed'}
```

A reader who taps it to dismiss a picture that has nothing to do with the article believes
they have tidied their own feed. They have removed the asset from every reader's deck,
permanently.

**The second affordance promises a different consequence.** The "Media Unavailable" panel's
button (`:1318`) reads `title={mediaReported ? 'Reported — the source will be replaced' :
'Report this media as broken'}`. Same action, same server effect, different words — and one
of them asserts a reason. The reader chose no reason: `docs/media-reporting.md` §2 lists
"Collecting report categories/reasons (`Irrelevant` vs. `Inappropriate`)" as an explicit
**non-goal**, and §2 and §7 require the tap to execute with "no confirmation dialog or
reason picker". The affordance therefore carries a single judgement ("this asset should not be
here") and one of its two labels rebrands that judgement as a dead file.

**One of the two controls has no accessible name.** The sheet button carries
`aria-label="Report this media"` (`:948`); the panel button carries none, so its accessible
name is the visible text "Report" with no disclosure of consequence at all — a screen-reader
user activates a permanent global blocklist write with less information than a sighted user
gets from a hover.

## 5. Solution and main flow

Put the consequence in one place, render it from both affordances, and stop asserting a
reason.

1. Declare a module-level disclosure constant in `RiffleMediaViewer.tsx` that states the true
   scope in one sentence, plus a short action label for the accessible name. Recommendation:
   `reportDisclosure = 'Report this media — it is hidden for every reader while we look for a replacement'`
   and `reportActionLabel = 'Report this media'`. The sentence names the audience ("every
   reader"), the durability ("hidden"), and what happens next ("a replacement"); it names no
   reason.
2. Use it for **both** report buttons — the Licensing Details sheet (`:947`) and the Media
   Unavailable panel (`:1318`) — pre-tap in `title`, and derive the post-tap confirmation from
   the same string so the two states cannot disagree the way the current pair does.
3. Delete the three inaccurate promises: `it will be hidden from your feed`, `the source will
   be replaced`, `Report this media as broken`.
4. Bind `aria-label={reportActionLabel}` on both buttons, so one is not left unnamed.
5. Pin the disclosure in the existing report/suppression test surface.

The visible label stays `Report` / `Reported`, and the tap stays one tap: `docs/media-reporting.md`
§2, §4.2 and §7 forbid a confirmation step. Clarity here is disclosure, not friction.

## 6. Constraints and alternative flows

- **No reason picker, no confirmation dialog.** Both are documented non-goals
  (`docs/media-reporting.md` §2, §4.2, §7). This story cannot "fix" the conflation of broken and
  irrelevant by adding a modal; it fixes it by refusing to claim a reason.
- **The panel keeps its own diagnosis.** The "Media Unavailable" heading and
  "Reading the text instead." line (`:1294`, `:1297`) already tell the reader the asset failed.
  Removing `as broken` from the *button* does not remove that context — the panel states it,
  the button states the consequence.
- **`handleReportMedia` and `handleSheetReport` differ in one behaviour worth knowing:** the
  panel path also calls `reportMediaFailure` (→ `/api/media/failure`), the sheet path does not
  (`:720` vs `:750-790`). Both then hit `/api/report`, so both are global. The copy change is
  behaviour-neutral; nothing here alters which endpoints fire.
- **Assertions must not be a second copy of the string.** The test compares the two rendered
  affordances against each other and against the exported constant; a hand-typed duplicate in
  the test would pass even if the constant drifted, which is the same trap `endNotePattern()`
  was created to avoid in `tests/endOfDeckHonesty.test.ts`.
- Alternative considered: keep "hidden from your feed" and add a second sentence about other
  readers. Rejected — the first sentence is the false claim; leaving it in place keeps a
  confident understatement next to a correction.

## Requirements

#### MODIFIED: The report affordance discloses the scope of the action
**Before:** the sheet promises "it will be hidden from your feed" and the unavailable panel
promises "the source will be replaced"; the action actually writes a permanent global blocklist
(`POST /api/report` → `stripReportedMediaFromPool`) that removes the asset for every reader.
**After:** both affordances render one shared disclosure string naming the global scope and the
replacement, and the post-tap confirmation restates that same consequence.

#### MODIFIED: A report labels no reason the reader did not give
**Before:** the unavailable-panel button reads "Report this media as broken", asserting a
diagnosis on the one path where the reader may mean "irrelevant".
**After:** neither affordance's label or title claims a reason; the panel's own
"Media Unavailable" text remains the only place a failure is stated.

#### MODIFIED: Both report controls expose an accessible name
**Before:** `aria-label` exists on the sheet button (`:948`) only; the panel button has none.
**After:** both bind the same action-label constant, so the control is announced identically on
either path.

#### ADDED: The disclosure is pinned by a test
The sheet and the panel render the identical consequence string, that string names the global
scope, and no report copy claims a reason.

## 17. Acceptance Criteria

```gherkin
Scenario: The sheet discloses what a tap costs  [FAILS — the copy claims a device-local hide]
  Given a card with media whose Licensing Details sheet is open
  When the REPORT button renders
  Then its description states the asset is hidden for every reader
  And it does not claim the effect is limited to this browser

Scenario: Both affordances promise the same thing  [FAILS — two different strings exist today]
  Given the same card reached with media failed, showing the Media Unavailable panel
  When both report affordances are rendered
  Then their descriptions are the identical string

Scenario: The label asserts no reason  [FAILS — "Report this media as broken"]
  Given either report affordance
  When its label and description render
  Then neither claims the media is broken, irrelevant, or inappropriate

Scenario: Both controls are announced  [FAILS — the panel button has no aria-label]
  Given either report affordance
  Then the button exposes an accessible name

Scenario: One tap stays one tap  [PASSES today — pins the documented contract]
  Given a reader activates Report
  Then no confirmation step or reason picker appears
  And the visible label remains "Report", becoming "Reported" after the tap
```

## Implementation Steps

1. **Task 1 — declare one disclosure constant** (`reportDisclosure`) in
   `src/components/media/RiffleMediaViewer.tsx` and reference it from both affordances; the
   sentence must name every reader. Verify:
   `test "$(grep -c 'reportDisclosure' src/components/media/RiffleMediaViewer.tsx)" -ge 3 && grep -q 'every reader' src/components/media/RiffleMediaViewer.tsx`
2. **Task 2 — remove the three inaccurate promises** from the file. Verify:
   `! grep -q 'hidden from your feed' src/components/media/RiffleMediaViewer.tsx && ! grep -q 'the source will be replaced' src/components/media/RiffleMediaViewer.tsx && ! grep -q 'Report this media as broken' src/components/media/RiffleMediaViewer.tsx`
3. **Task 3 — name both controls** with `aria-label={reportActionLabel}` on the sheet button and
   the panel button. There is no `aria-description` attribute; do not invent one. Verify:
   `test "$(grep -c 'aria-label={reportActionLabel}' src/components/media/RiffleMediaViewer.tsx)" -eq 2`
4. **Task 4 — pin the disclosure in tests**: same string on both affordances, global scope
   named, no reason claimed, derived from the constant rather than re-typed. Verify:
   `grep -rq 'reportDisclosure' tests/ && grep -rqi 'every reader' tests/`
5. **Task 5 — record the copy in the PRD, and correct its scope claim.**
   `docs/media-reporting.md` §4.1 specified placement and colour but never what the label
   promises, and §2/§5.1/§6/§7 scoped the suppression to "the user's browser/device" while
   the code makes it global and permanent: `src/services/mediaSuppression.ts:327`
   (`reportMediaToServer`, whose header already says "NEVER reappears … for the reporting
   user or anyone else") posts `/api/report` at `server.ts:832`, which calls
   `stripReportedMediaFromPool()` at `:871`. That stale sentence is where the device-local
   copy came from. The user confirmed global-permanent suppression is intended, so the PRD
   was corrected rather than the code, and the disclosure strings are named in §4.1. Verify:
   `grep -qi 'every reader' docs/media-reporting.md`

## Verification Script

```bash
test "$(grep -c 'reportDisclosure' src/components/media/RiffleMediaViewer.tsx)" -ge 3
grep -q 'every reader' src/components/media/RiffleMediaViewer.tsx
! grep -q 'hidden from your feed' src/components/media/RiffleMediaViewer.tsx
! grep -q 'the source will be replaced' src/components/media/RiffleMediaViewer.tsx
! grep -q 'Report this media as broken' src/components/media/RiffleMediaViewer.tsx
test "$(grep -c 'aria-label={reportActionLabel}' src/components/media/RiffleMediaViewer.tsx)" -eq 2
grep -rq 'reportDisclosure' tests/ && grep -rqi 'every reader' tests/
npm test 2>&1 | grep -E '^ℹ (tests|pass|fail)'
npm run typecheck && npm run lint
```

Manual pass (CONVENTIONS.md §Testing — UI changes need a headless screenshot pass before
review): open the Licensing Details sheet and the Media Unavailable panel on a card with
`mediaUrl` pointed at an unreachable host, screenshot both, and confirm the two descriptions
are word-identical and that neither names a reason. The existing harness in
`tests/fixtures/renderContractPage.ts` + `scripts/lib/headless-browser.mjs` can drive this.

Story-level gate: `test "$(grep -c 'reportDisclosure' src/components/media/RiffleMediaViewer.tsx)" -ge 3 && ! grep -q 'hidden from your feed' src/components/media/RiffleMediaViewer.tsx && grep -q 'every reader' src/components/media/RiffleMediaViewer.tsx`

## Measurements

From runs of the code on main at `3fa5e6b` (branch `plan/e03s03-report-affordance-clarity`):

```
report affordances in the viewer      2   (RiffleMediaViewer.tsx:947 sheet, :1318 panel)
distinct consequence strings          2   ("hidden from your feed" / "the source will be replaced")
strings naming a reason               1   ("Report this media as broken")
report buttons with an aria-label     1   of 2
client emissions of media_report      0   (grep -rn "type: 'media_report'" src/ → no call sites)
npm test baseline                     460 run / 456 pass / 0 fail / 4 skip (56.8s)
tests asserting the copy strings      0   (grep for the three literals in tests/ → only src/ hits)
```

`tests_before: 460`; the story is expected to add one contract test file's scenarios without
changing counts elsewhere. Task 4's assertions are the first that pin what the affordance
*claims*, as opposed to what it does — `tests/mediaReporting.test.ts` already proves the
global effect, which is exactly what makes the copy verifiable against reality.

## Out of scope

- **Reason capture.** `Irrelevant` vs `Broken` vs `Inappropriate` is a documented non-goal
  (`docs/media-reporting.md` §2). If the product later wants it, that is a new epic, not a
  copy tweak here.
- **Confirmation and undo.** §2, §4.2 and §7 require one tap. Not touched.
- **The dead `media_report` signal.** No client emits it, so `server/mediaIndex.ts:197`'s
  reports-based eviction and the `reports === 0` promotion guard at `:192` are unreachable.
  Logged as `specs/bugs/BUG-2026-11-27T13-18-08Z__media-report-signal-never-sent.md` rather
  than folded in here — it is a ranking-loop defect, not affordance clarity, and the
  user-visible suppression is already enforced by the blocklist.
- **Report-driven re-sourcing quality** (`fetchReplacementMedia`) and the admin surface for
  `logs/reported_media.log`.

## Risks

- **The disclosure sounds severe** ("hidden for every reader") and readers may report
  frivolously to avoid an asset they simply dislike. Mitigation: the sentence also names the
  remedy ("while we look for a replacement"), which frames the tap as editorial feedback
  rather than a complaint; the tap is already one-tap and reversible only by admin, so the
  copy is the whole safeguard, and it should tell the truth.
- **Grep-shaped verifies are brittle** — a future rename of `reportDisclosure` would turn
  Tasks 1 and 4 red without any product regression. Mitigation: Task 4's test asserts rendered
  text equality between the two affordances, so the behavioural contract survives a rename.
- **Removing "as broken" from the panel button could read as losing information** on the path
  where the media genuinely failed. Mitigation: the panel's own heading already says
  "Media Unavailable", and acceptance pins that no copy claims a reason the reader gave.
- **A shared constant invites over-generalisation** — one string for a sheet tooltip and a
  large call-to-action button may look wrong in one of the two slots. Mitigation: the manual
  screenshot pass above is part of the verification script, not an afterthought.
