# BUG-2026-12-03T04-55-38Z — the media-fallback surface the gate was told to grade never mounts

**Date:** 2026-12-03
**Severity:** medium
**Priority:** P2
**Status:** open
**Scope:** `src/components/media/RiffleMediaViewer.tsx` (image-mode fallback), graded by `scripts/a11y-audit.sh`
**Story:** e06s01
**anchors:** `src/components/media/RiffleMediaViewer.tsx:673` (`handlePosterError`), `:1247` (`!isActive`), `:1257` (`!imageFailed && effectivePosterSrc ? <img> : panel`), `:1306-1315` (the panel and its copy), `scripts/lib/a11y-instrument.mjs` (`openPage` interception), `scripts/a11y-audit.sh` (`A11Y_DEFAULT_TARGETS`, `fail_image_urls_for`)

## Symptom

`e06s01-legible-grounds.md` acceptance 1 names a third ground the gate must grade: the ink a reader meets when
media fails. Registering it —

```
media-fallback@390x844+noimg=text:Media Unavailable
```

— and killing every image request makes the gate fail, and it fails for the right reason:

```
a11y: 390x844 — image interception: 37 aborted for 1 pattern(s): *
a11y: 390x844 — required surface not graded: media-fallback — no text on this page carried this copy;
             the words the reader is shown have changed (anchor text: "Media Unavailable")
a11y: 390x844 — mobile-summary on screen
a11y: 1280x800 — flagship-hint on screen
exit=1
```

The requests die. The panel does not appear.

## What was ruled out

**Not the interception mechanism.** With `resourceType: "Image"` the harness aborts real traffic — 37 at
390x844, 123 during a wide run driven with `NEXT`, 146 across a swipe traversal — and the counter is the
run's total, read after the lazy cards mount. The same mechanism reaches the fallback in the fixture in
`tests/fixtures/a11yGate.imageFallback.html`, where the state is graded from pixels and the run exits 0
(`tests/a11yGate.test.ts`, "image interception is what puts the media fallback on screen").

**Not a narrow pattern.** `proxy-image` alone aborts the proxied poster and nothing else. The viewer answers
the first failure with one retry at the raw URL (`RiffleMediaViewer.tsx:673-681`: if `currentPosterSrc !==
rawPoster`, it sets `setCurrentPosterSrc(rawPoster)`), so the media re-paints and the fallback unmounts.
Switching the pattern to `*` was the response, and it is why the switch's own comment now says a narrow
pattern cannot produce this state.

**Not a gesture shortfall.** At 390x844 and at 1280x800, with every image aborted, the media card the run
reaches is a video card: its first line is `0:00 / 0:00`, its controls are `Play | Unmute | Fullscreen`, and
`document.images` is `0` — the image-mode branch that owns the panel is never mounted. Advancing with `NEXT`
through ten cards at 1280x800 leaves the same state (`/tmp/spike-next.mjs`):

```
2 clicked aborted=103 hit=no card="MYTH"
3 clicked aborted=108 hit=no card="MYTH"
…
9 clicked aborted=123 hit=no card="MYTH"
```

No card in `data/contentPool.json` lacks an `imageUrl`, so no poster fails on its own; and where an image
does fail, the card is swapped to its text-only form by `handleMediaFailed` (`NarrativeHookCard.tsx:225-242`)
before the panel in `RiffleMediaViewer.tsx:1306` gets a chance to be the state the reader sees.

## Root cause (as far as the evidence reaches)

Two candidate mechanisms, both app-side, and the gate cannot tell them apart from outside:

1. The media cards in the shipped content are video cards, so the image-mode fallback is unreachable
   content-wise at either viewport.
2. A card whose image fails is replaced by the text variant rather than showing "Media Unavailable", which
   makes the panel dead markup on the phone path.

Distinguishing them needs a deck with an image-only media card — which is a content decision, not a gate
decision.

## What this blocks

Acceptance 1 of `specs/epics/e06-legible-text-and-targets/e06s01-legible-grounds.md` for the third ground. The
gate's registration has been reverted to the two surfaces it can actually grade, with this bug named in the
comment beside `A11Y_DEFAULT_TARGETS`, so the gate stays green for the right reason and blind in a named way
rather than green by omission.

## What is already in place when it unblocks

The mechanism this story needed is landed and tested independently of the content question:

- `A11Y_AUDIT_FAIL_IMAGE_URLS` — per-viewport switch, off unless asked for, scoped to `resourceType: "Image"`
  so a bare `*` cannot kill the document, the fonts, or the JS chunk.
- `label@viewport+noimg=…` — the pass token (`scripts/lib/a11y-surface.mjs`), so a surface is demanded only of
  the pass that can produce it. An unknown token is dropped rather than guessed.
- The degraded pass (`gradeDegradedPass` in `scripts/lib/a11y-audit-run.mjs`) runs first, reports the abort
  count as the run's total, grades the surface from pixels, then reloads with `Fetch.disable` so the ordinary
  pass grades the page the reader meets. Promising a `+noimg` surface without turning the switch on is a
  reported failure, not a silent one.

## Repro

```
npm run dev                     # answers on :3000
A11Y_AUDIT_CONTENT_FIXTURES=1 A11Y_AUDIT_TARGETS='media-fallback@390x844+noimg=text:Media Unavailable' \
  bash scripts/a11y-audit.sh --fail-on any
# → "37 aborted", "required surface not graded: media-fallback", exit 1
```
