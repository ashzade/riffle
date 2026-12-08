# BUG-2026-12-08T12-52-07Z — the tap-to-unmute pill won its position-class conflict and starved the video

**Date:** 2026-12-08
**Severity:** high
**Priority:** P2
**Status:** fixed — the stray `relative` is removed from both pills; `tests/positionClassAudit.test.ts` pins the class, `tests/a11yHitTargets.test.ts` 5/5 green after the fix
**Scope:** `src/components/media/RiffleMediaViewer.tsx:1075` (direct-video pill), `:1244` (YouTube-embed pill); introduced by 9b31f09
**Story:** fix (dogfood bug fix, one story); surfaced by a user-reported layout defect on the deployed dev build
**anchors:** `src/components/media/RiffleMediaViewer.tsx:1072` (`isActive && videoStarted && isMuted` mount gate), `:1075` / `:1244` (the two pill classNames), `src/index.css:152-175` (`.riffle-hit-44-wide::after` needs a positioned ancestor — `absolute` already provides one), `tests/positionClassAudit.test.ts` (the new audit)

## Symptom

On a video card the `<video>` does not fill its rounded media container, measured on
https://smartscroll-1rej.onrender.com:

- **1280x800:** video rect `left 4.9, width 642.1` inside container `left 48.0, width 642.1` — the
  video is shifted **43px left** (`offsetLeft: -43`), a 43px strip of container background
  (`#10231A`) is exposed on the right, and the pane's `scrollWidth` is **963 vs `clientWidth` 642**.
- **~756x413 (short viewport):** video `width 565.7` inside container `width 672` — the video is
  exactly **106px narrower**, the mute pill's own width; `scrollWidth 955` vs `clientWidth 672`.
- **390x844 with the video never started:** no gap — the pill only mounts once playback begins
  (`isActive && videoStarted && isMuted`), which is why a cold Render backend (video never loads)
  masked the bug during an early mobile pass.

Screenshot: `dogfood-output/screenshots/video-gap-desktop-1280.png` (vision-confirmed strip).

## Root cause

The pill's className carried **both `absolute` and `relative`**. In the compiled Tailwind CSS
`.relative` wins (verified via computed style on the deployed build: `position: relative`), so the
pill became an **in-flow flex item** of the media pane (`flex items-center justify-center
overflow-hidden`) instead of an overlay:

1. It stole width from the `w-full` video — the narrow/short-viewport case, where the video
   shrinks by exactly the pill's width.
2. At wide viewports flex-shrink distribution shifted the centered video **−43px** left.
3. `left-1/2` on a *relative* element is a visual offset, not a layout position — the pill also
   rendered outside the pane (measured `left 890.5`) and inflated `scrollWidth` to 963, clipped by
   `overflow-hidden` but proof of content overflow.

`9b31f09` (2026-12-03, `fix(a11y): grade the degraded state without editing the deck`) appended
`relative riffle-hit-44-wide` to extend the tap target. The `relative` was unnecessary:
`.riffle-hit-44-wide::after` (`src/index.css:152-175`) is `position: absolute` and anchors to the
nearest *positioned* ancestor — `absolute` on the button already provides that containing block.

## Fix

Removed the stray `relative` from both occurrences (`:1075`, `:1244`), keeping `absolute`. The
pill returns to overlay status, the video regains the full container, and the 44px hit-target
`::after` keeps working — verified by `tests/a11yHitTargets.test.ts` (5/5 green after the fix), so
the a11y intent of `9b31f09` survives.

## Prevention

`tests/positionClassAudit.test.ts` — a grep-style source audit (same shape as `noPillAudit.test.ts`)
that fails when any className in `src/` mixes two position utilities
(`static`/`relative`/`absolute`/`fixed`/`sticky`). It strips `${...}` interpolations with
nested-brace tracking, so legitimate conditional positioning like
``absolute ${wideLayout ? 'top-5 right-5' : 'top-3'}`` is judged on literal text only and does not
false-positive. RED verified before the fix: the audit named exactly the two offending lines and
nothing else in `src/`.

## What went wrong

The a11y hit-target fix added `relative` believing it was needed for the `::after` containing
block — it already had one via `absolute`. No test pinned "one position utility per className", so
the conflict shipped silently and only presented as a layout defect once a video actually started
playing muted.